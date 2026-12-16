//! ライブラリの中のファイルの読み書き。秘匿ライブラリの中は暗号化して置き、それ以外は std::fs と同じように扱う。
//!
//! 関数の形は std::fs にそろえてある。パスは暗号化する前のもので受け取り、秘匿ライブラリの中なら置き場所に読み替える。

pub mod db;
pub mod seal;
pub mod vault;

use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::SystemTime;

use vault::Vault;

/// path が秘匿ライブラリの中にあるか。閉じた秘匿ライブラリの中も含む。
pub fn sealed(path: &Path) -> bool {
    vault::check(path).map_or(true, |v| v.is_some())
}

fn place(path: &Path) -> io::Result<Option<(Arc<Vault>, PathBuf)>> {
    let Some(v) = vault::check(path)? else {
        return Ok(None);
    };
    let p = v.physical(path)?;
    Ok(Some((v, p)))
}

#[cfg(windows)]
fn hidden_meta(m: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const HIDDEN: u32 = 0x2;
    const SYSTEM: u32 = 0x4;
    m.file_attributes() & (HIDDEN | SYSTEM) != 0
}

#[cfg(target_os = "macos")]
fn hidden_meta(m: &fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    const UF_HIDDEN: u32 = 0x8000;
    m.st_flags() & UF_HIDDEN != 0
}

/// Linux などには隠す属性がなく、名前が「.」で始まるものだけが隠しファイル。
#[cfg(not(any(windows, target_os = "macos")))]
fn hidden_meta(_: &fs::Metadata) -> bool {
    false
}

#[derive(Debug, Clone)]
enum Len {
    Known(u64),
    /// 暗号化したファイル。大きさは聞かれたときに求める。
    Sealed(PathBuf),
}

/// ファイルの属性。秘匿ライブラリの中では、大きさは復号したあとのもの。
#[derive(Debug, Clone)]
pub struct Meta {
    dir: bool,
    file: bool,
    symlink: bool,
    hidden: bool,
    modified: Option<SystemTime>,
    len: Len,
}

#[allow(clippy::len_without_is_empty)]
impl Meta {
    fn plain(m: &fs::Metadata) -> Meta {
        let t = m.file_type();
        Meta {
            dir: t.is_dir(),
            file: t.is_file(),
            symlink: t.is_symlink(),
            hidden: hidden_meta(m),
            modified: m.modified().ok(),
            len: Len::Known(m.len()),
        }
    }

    fn sealed(m: &fs::Metadata, physical: PathBuf) -> Meta {
        let t = m.file_type();
        Meta {
            dir: t.is_dir(),
            file: t.is_file(),
            symlink: t.is_symlink(),
            hidden: false,
            modified: m.modified().ok(),
            len: if t.is_file() {
                Len::Sealed(physical)
            } else {
                Len::Known(0)
            },
        }
    }

    pub fn is_dir(&self) -> bool {
        self.dir
    }

    pub fn is_file(&self) -> bool {
        self.file
    }

    pub fn is_symlink(&self) -> bool {
        self.symlink
    }

    /// OS の隠す属性が付いているか。名前が「.」で始まるかは見ない。
    pub fn hidden(&self) -> bool {
        self.hidden
    }

    pub fn modified(&self) -> io::Result<SystemTime> {
        self.modified
            .ok_or_else(|| io::Error::other("更新日時を取得できません"))
    }

    pub fn len(&self) -> u64 {
        match &self.len {
            Len::Known(n) => *n,
            Len::Sealed(p) => vault::plain_len(p).unwrap_or(0),
        }
    }
}

/// リンクの先をたどった属性。
pub fn metadata(path: &Path) -> io::Result<Meta> {
    match place(path)? {
        Some((_, p)) => fs::metadata(&p).map(|m| Meta::sealed(&m, p)),
        None => fs::metadata(path).map(|m| Meta::plain(&m)),
    }
}

/// リンクそのものの属性。
pub fn symlink_metadata(path: &Path) -> io::Result<Meta> {
    match place(path)? {
        Some((_, p)) => fs::symlink_metadata(&p).map(|m| Meta::sealed(&m, p)),
        None => fs::symlink_metadata(path).map(|m| Meta::plain(&m)),
    }
}

/// 更新日時を変える。秘匿ライブラリの中は、置き場所のファイルのものを変える。
pub fn set_modified(path: &Path, t: SystemTime) -> io::Result<()> {
    let p = place(path)?.map_or_else(|| path.to_owned(), |(_, p)| p);
    File::options().write(true).open(p)?.set_modified(t)
}

pub fn exists(path: &Path) -> bool {
    metadata(path).is_ok()
}

pub fn is_file(path: &Path) -> bool {
    metadata(path).is_ok_and(|m| m.is_file())
}

pub fn is_dir(path: &Path) -> bool {
    metadata(path).is_ok_and(|m| m.is_dir())
}

/// フォルダの中の 1 件と、その属性（リンクならリンクそのもの）。
pub struct DirItem {
    pub path: PathBuf,
    pub name: OsString,
    pub meta: Option<Meta>,
}

impl DirItem {
    /// リンクなら、たどった先で決める。
    pub fn is_dir(&self) -> bool {
        match &self.meta {
            Some(m) if !m.is_symlink() => m.is_dir(),
            _ => is_dir(&self.path),
        }
    }
}

/// フォルダを読み、属性も 1 件に 1 度だけ取る。Windows ではフォルダを読んだときに届いたものを使う。
pub fn read_dir(dir: &Path) -> io::Result<Vec<DirItem>> {
    let Some((v, physical)) = place(dir)? else {
        return Ok(fs::read_dir(dir)?
            .filter_map(Result::ok)
            .map(|e| DirItem {
                path: e.path(),
                name: e.file_name(),
                meta: e.metadata().ok().map(|m| Meta::plain(&m)),
            })
            .collect());
    };
    Ok(fs::read_dir(&physical)?
        .filter_map(Result::ok)
        .filter_map(|e| {
            let p = e.path();
            let name = v.logical_name(&p)?;
            Some(DirItem {
                path: dir.join(&name),
                name,
                meta: e.metadata().ok().map(|m| Meta::sealed(&m, p)),
            })
        })
        .collect())
}

pub fn read(path: &Path) -> io::Result<Vec<u8>> {
    let Some((v, p)) = place(path)? else {
        return fs::read(path);
    };
    let mut out = Vec::new();
    v.open(&p)?.read_to_end(&mut out)?;
    Ok(out)
}

pub fn read_to_string(path: &Path) -> io::Result<String> {
    String::from_utf8(read(path)?).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "stream did not contain valid UTF-8",
        )
    })
}

/// std::fs::write と同じく、その場で書き換える。秘匿ライブラリの中は、書き終えてから置き換える。
pub fn write(path: &Path, data: impl AsRef<[u8]>) -> io::Result<()> {
    match vault::check(path)? {
        Some(v) => v
            .write(&v.physical_for_write(path)?, data.as_ref())
            .map(drop),
        None => fs::write(path, data),
    }
}

/// 同じフォルダに一時ファイルを書いてから置き換える。同期ソフトに書きかけを拾わせない。
pub fn replace(path: &Path, data: impl AsRef<[u8]>) -> io::Result<()> {
    if sealed(path) {
        return write(path, data);
    }
    let tmp = vault::temp_beside(path);
    fs::write(&tmp, data)
        .and_then(|()| fs::rename(&tmp, path))
        .inspect_err(|_| {
            let _ = fs::remove_file(&tmp);
        })
}

/// 末尾に書き足す。なければ作る。秘匿ライブラリの中は、読み直して全体を書き直す。
pub fn append(path: &Path, data: &[u8]) -> io::Result<()> {
    if !sealed(path) {
        return File::options()
            .create(true)
            .append(true)
            .open(path)?
            .write_all(data);
    }
    let mut all = match read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e),
    };
    all.extend_from_slice(data);
    write(path, all)
}

/// path を置くドライブの空き容量。
pub fn available_space(path: &Path) -> io::Result<u64> {
    match vault::check(path)? {
        Some(v) => fs4::available_space(v.root()),
        None => fs4::available_space(path),
    }
}

/// 作業用のフォルダ。暗号化しないで書くので、起動時と終了時に消す一時フォルダに置く。
pub fn work_dir(name: &str) -> PathBuf {
    temp_base().join("work").join(name)
}

fn temp_base() -> PathBuf {
    TEMP.get()
        .cloned()
        .unwrap_or_else(|| std::env::temp_dir().join("patchouli-open"))
}

/// 読むためのファイル。途中から読める。
pub enum Reader {
    Plain(File),
    Sealed(Box<vault::Stream>),
}

impl Read for Reader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Reader::Plain(f) => f.read(buf),
            Reader::Sealed(s) => s.read(buf),
        }
    }
}

impl Seek for Reader {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        match self {
            Reader::Plain(f) => f.seek(pos),
            Reader::Sealed(s) => s.seek(pos),
        }
    }
}

pub fn open(path: &Path) -> io::Result<Reader> {
    match place(path)? {
        Some((v, p)) => Ok(Reader::Sealed(Box::new(v.open(&p)?))),
        None => File::open(path).map(Reader::Plain),
    }
}

type SealedWriter = age::stream::StreamWriter<BufWriter<File>>;

/// 書くためのファイル。書き終えたら finish を呼ぶ。秘匿ライブラリの中は、finish で置き換えるまで元のファイルは変わらない。
pub struct Writer(Option<Writing>);

enum Writing {
    Plain(BufWriter<File>),
    Sealed {
        out: Box<SealedWriter>,
        tmp: PathBuf,
        dest: PathBuf,
    },
}

impl Writer {
    pub fn finish(mut self) -> io::Result<()> {
        match self.0.take() {
            Some(Writing::Plain(mut f)) => f.flush(),
            Some(Writing::Sealed { out, tmp, dest }) => {
                let done = out
                    .finish()
                    .and_then(|mut f| f.flush())
                    .and_then(|()| fs::rename(&tmp, &dest));
                if done.is_err() {
                    let _ = fs::remove_file(&tmp);
                }
                done
            }
            None => Ok(()),
        }
    }
}

impl Write for Writer {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match &mut self.0 {
            Some(Writing::Plain(f)) => f.write(buf),
            Some(Writing::Sealed { out, .. }) => out.write(buf),
            None => Err(io::Error::other("書き終えたファイルです")),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match &mut self.0 {
            Some(Writing::Plain(f)) => f.flush(),
            Some(Writing::Sealed { out, .. }) => out.flush(),
            None => Ok(()),
        }
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        if let Some(Writing::Sealed { tmp, .. }) = self.0.take() {
            let _ = fs::remove_file(tmp);
        }
    }
}

pub fn create(path: &Path) -> io::Result<Writer> {
    let Some(v) = vault::check(path)? else {
        return Ok(Writer(Some(Writing::Plain(BufWriter::new(File::create(
            path,
        )?)))));
    };
    let dest = v.physical_for_write(path)?;
    let tmp = vault::temp_beside(&dest);
    let out = v.encrypt_to(BufWriter::new(File::create(&tmp)?));
    match out {
        Ok(out) => Ok(Writer(Some(Writing::Sealed {
            out: Box::new(out),
            tmp,
            dest,
        }))),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

pub fn create_dir(path: &Path) -> io::Result<()> {
    match vault::check(path)? {
        Some(v) => fs::create_dir(v.physical_for_write(path)?),
        None => fs::create_dir(path),
    }
}

pub fn create_dir_all(path: &Path) -> io::Result<()> {
    let Some(v) = vault::check(path)? else {
        return fs::create_dir_all(path);
    };
    if is_dir(path) {
        return Ok(());
    }
    if let Some(parent) = path
        .parent()
        .filter(|p| p.starts_with(v.root()) && *p != v.root())
    {
        create_dir_all(parent)?;
    }
    match fs::create_dir(v.physical_for_write(path)?) {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists && is_dir(path) => Ok(()),
        r => r,
    }
}

fn remove_companions(physical: &Path) {
    for c in Vault::companions(physical) {
        let _ = fs::remove_file(c);
    }
}

/// OS の隠す属性を付けるか外す。秘匿ライブラリの中と、属性のない OS では何もしない。
pub fn set_hidden(path: &Path, on: bool) -> io::Result<()> {
    if place(path)?.is_some() {
        return Ok(());
    }
    set_hidden_attr(path, on)
}

#[cfg(windows)]
fn set_hidden_attr(path: &Path, on: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, GetFileAttributesW, INVALID_FILE_ATTRIBUTES,
        SetFileAttributesW,
    };
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let now = unsafe { GetFileAttributesW(wide.as_ptr()) };
    if now == INVALID_FILE_ATTRIBUTES {
        return Err(io::Error::last_os_error());
    }
    let next = if on {
        now | FILE_ATTRIBUTE_HIDDEN
    } else {
        now & !FILE_ATTRIBUTE_HIDDEN
    };
    let next = if next == 0 {
        FILE_ATTRIBUTE_NORMAL
    } else {
        next
    };
    if next != now && unsafe { SetFileAttributesW(wide.as_ptr(), next) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn set_hidden_attr(_: &Path, _: bool) -> io::Result<()> {
    Ok(())
}

pub fn remove_file(path: &Path) -> io::Result<()> {
    let Some((_, p)) = place(path)? else {
        return fs::remove_file(path);
    };
    db::forget(path);
    fs::remove_file(&p)?;
    remove_companions(&p);
    Ok(())
}

/// 空のフォルダを消す。中に何かあれば失敗にする。
pub fn remove_dir(path: &Path) -> io::Result<()> {
    let Some((_, p)) = place(path)? else {
        return fs::remove_dir(path);
    };
    fs::remove_dir(&p)?;
    remove_companions(&p);
    Ok(())
}

pub fn remove_dir_all(path: &Path) -> io::Result<()> {
    let Some((_, p)) = place(path)? else {
        return fs::remove_dir_all(path);
    };
    db::forget_under(path);
    fs::remove_dir_all(&p)?;
    remove_companions(&p);
    Ok(())
}

/// 写している途中で、新しく写した大きさを渡して呼ぶもの。false を返すと、写すのをやめて失敗にする。
pub type Step<'a> = &'a mut dyn FnMut(u64) -> bool;

fn stopped() -> io::Error {
    io::Error::other("コピーを中止しました")
}

/// 読んだ大きさを、GAP ごとにまとめて step に渡す。
struct Stepped<'a, R> {
    inner: R,
    step: Step<'a>,
    held: u64,
}

impl<'a, R: Read> Stepped<'a, R> {
    const GAP: u64 = 1 << 20;

    fn new(inner: R, step: Step<'a>) -> Self {
        Stepped {
            inner,
            step,
            held: 0,
        }
    }
}

impl<R: Read> Read for Stepped<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.held += n as u64;
        if (n == 0 || self.held >= Self::GAP) && !(self.step)(std::mem::take(&mut self.held)) {
            return Err(stopped());
        }
        Ok(n)
    }
}

/// 秘匿ライブラリの外どうしか、暗号化したままのものを写す。
#[cfg(windows)]
fn copy_plain(from: &Path, to: &Path, step: Step) -> io::Result<u64> {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{ERROR_REQUEST_ABORTED, HANDLE};
    use windows_sys::Win32::Storage::FileSystem::{CopyFileExW, PROGRESS_CANCEL};
    const PROGRESS_CONTINUE: u32 = 0;

    struct State<'a> {
        step: Step<'a>,
        done: u64,
    }
    unsafe extern "system" fn moved(
        _total: i64,
        done: i64,
        _stream_total: i64,
        _stream_done: i64,
        _stream: u32,
        _reason: u32,
        _from: HANDLE,
        _to: HANDLE,
        state: *const c_void,
    ) -> u32 {
        // copy_plain が終わるまで、ほかから触らない
        let s = unsafe { &mut *state.cast_mut().cast::<State>() };
        let done = done.cast_unsigned();
        let n = done.saturating_sub(s.done);
        s.done = done;
        if (s.step)(n) {
            PROGRESS_CONTINUE
        } else {
            PROGRESS_CANCEL
        }
    }

    let (src, dest) = (verbatim(from)?, verbatim(to)?);
    let mut state = State { step, done: 0 };
    let ok = unsafe {
        CopyFileExW(
            src.as_ptr(),
            dest.as_ptr(),
            Some(moved),
            (&raw mut state).cast(),
            std::ptr::null_mut(),
            0,
        )
    };
    if ok == 0 {
        let e = io::Error::last_os_error();
        return Err(
            if e.raw_os_error() == Some(ERROR_REQUEST_ABORTED.cast_signed()) {
                stopped()
            } else {
                e
            },
        );
    }
    Ok(state.done)
}

/// 260 文字を超えるパスも渡せる形。
#[cfg(windows)]
fn verbatim(path: &Path) -> io::Result<Vec<u16>> {
    use std::os::windows::ffi::OsStrExt;
    let path = std::path::absolute(path)?;
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    let starts = |s: &str| wide.iter().copied().take(s.len()).eq(s.encode_utf16());
    let (head, rest) = if starts(r"\\?\") || starts(r"\\.\") {
        ("", &wide[..])
    } else if starts(r"\\") {
        (r"\\?\UNC\", &wide[2..])
    } else {
        (r"\\?\", &wide[..])
    };
    Ok(head
        .encode_utf16()
        .chain(rest.iter().copied())
        .chain([0])
        .collect())
}

/// OS の速い写し方（ブロックの共有など）を使うため、写している途中では呼ばない。
#[cfg(not(windows))]
fn copy_plain(from: &Path, to: &Path, step: Step) -> io::Result<u64> {
    let n = fs::copy(from, to)?;
    if step(n) { Ok(n) } else { Err(stopped()) }
}

/// to が秘匿ライブラリの中なら、暗号化して写す。from が中なら、復号して写す。
pub fn copy(from: &Path, to: &Path) -> io::Result<u64> {
    copy_with(from, to, &mut |_| true)
}

/// copy と同じで、写している途中で step を呼ぶ。失敗したときに書きかけが残っていれば、呼ぶ側が消す。
pub fn copy_with(from: &Path, to: &Path, step: Step) -> io::Result<u64> {
    match (vault::check(from)?, vault::check(to)?) {
        (None, None) => copy_plain(from, to, step),
        (Some(a), Some(b)) if Arc::ptr_eq(&a, &b) => {
            let src = a.physical(from)?;
            let n = metadata(from)?.len();
            let dest = b.physical_for_write(to)?;
            let tmp = vault::temp_beside(&dest);
            copy_plain(&src, &tmp, step)
                .and_then(|_| fs::rename(&tmp, &dest))
                .inspect_err(|_| {
                    let _ = fs::remove_file(&tmp);
                })?;
            Ok(n)
        }
        (_, Some(b)) => {
            let src = Stepped::new(open(from)?, step);
            b.write(&b.physical_for_write(to)?, src)
        }
        (Some(_), None) => {
            let mut src = Stepped::new(open(from)?, step);
            let mut out = File::create(to)?;
            io::copy(&mut src, &mut out)
        }
    }
}

/// フォルダを中身ごと写す。
pub fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    copy_dir_with(from, to, &mut |_| true)
}

/// copy_dir と同じで、写している途中で step を呼ぶ。
pub fn copy_dir_with(from: &Path, to: &Path, step: Step) -> io::Result<()> {
    create_dir_all(to)?;
    for e in read_dir(from)? {
        let dest = to.join(&e.name);
        if e.is_dir() {
            copy_dir_with(&e.path, &dest, step)?;
        } else {
            copy_with(&e.path, &dest, step)?;
        }
    }
    Ok(())
}

/// ファイルか、フォルダの中身すべての大きさ。読めないものは数えない。
pub fn size_of(path: &Path) -> u64 {
    if is_dir(path) {
        read_dir(path)
            .unwrap_or_default()
            .iter()
            .map(|e| size_of(&e.path))
            .sum()
    } else {
        metadata(path).map_or(0, |m| m.len())
    }
}

/// 秘匿ライブラリの内と外のあいだでは、写してから元を消す。
pub fn rename(from: &Path, to: &Path) -> io::Result<()> {
    match (vault::check(from)?, vault::check(to)?) {
        (None, None) => fs::rename(from, to),
        (Some(a), Some(b)) if Arc::ptr_eq(&a, &b) => {
            let src = a.physical(from)?;
            let dest = b.physical_for_write(to)?;
            if src == dest {
                return Ok(());
            }
            // 開いている SQLite は前の名前で読み込んでいるので、書き戻して手放してから動かす
            db::close(from);
            fs::rename(&src, &dest)?;
            remove_companions(&src);
            Ok(())
        }
        _ => {
            if is_dir(from) {
                copy_dir(from, to)?;
                remove_dir_all(from)
            } else {
                copy(from, to)?;
                remove_file(from)
            }
        }
    }
}

/// ごみ箱に移す。秘匿ライブラリの中は、暗号化した名前が長く Windows のごみ箱に入らないことがあるので、直接消す。
/// 消せないものがあれば、ほかを消してから失敗にする。
pub fn trash(paths: &[PathBuf]) -> io::Result<()> {
    let (inside, plain): (Vec<&PathBuf>, Vec<&PathBuf>) = paths.iter().partition(|p| sealed(p));
    let mut result = Ok(());
    for p in inside {
        result = result.and(if is_dir(p) {
            remove_dir_all(p)
        } else {
            remove_file(p)
        });
    }
    if !plain.is_empty() {
        result = result.and(trash::delete_all(&plain).map_err(|e| io::Error::other(e.to_string())));
    }
    result
}

/// 秘匿ライブラリの中は、あるかを確かめて、そのまま返す。ライブラリのフォルダは開くときにたどってある。
pub fn canonicalize(path: &Path) -> io::Result<PathBuf> {
    if sealed(path) {
        metadata(path)?;
        return Ok(path.to_owned());
    }
    fs::canonicalize(path)
}

static TEMP: OnceLock<PathBuf> = OnceLock::new();

/// 復号したファイルを置くフォルダ。前に起動したときの残りを消す。
pub fn init_temp(dir: PathBuf) {
    let _ = fs::remove_dir_all(&dir);
    let _ = TEMP.set(dir);
}

/// アプリを閉じるとき。開いている SQLite を書き戻し、復号したファイルをすべて消す。
pub fn shutdown() {
    db::close_all();
    if let Some(d) = TEMP.get() {
        let _ = fs::remove_dir_all(d);
    }
}

/// ほかのアプリやコマンドに渡すためのファイル。秘匿ライブラリの中なら、一時フォルダに復号し、手放すと消す。
pub struct Local {
    path: PathBuf,
    temp: bool,
}

impl Local {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for Local {
    fn drop(&mut self) {
        if self.temp
            && let Some(dir) = self.path.parent()
        {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

pub fn local(path: &Path) -> io::Result<Local> {
    if !sealed(path) {
        return Ok(Local {
            path: path.to_owned(),
            temp: false,
        });
    }
    let dir = temp_base().join(uuid::Uuid::new_v4().simple().to_string());
    fs::create_dir_all(&dir)?;
    let local = Local {
        path: dir.join(path.file_name().unwrap_or_default()),
        temp: true,
    };
    if is_dir(path) {
        copy_dir(path, &local.path)?;
    } else {
        io::copy(&mut open(path)?, &mut File::create(&local.path)?)?;
    }
    Ok(local)
}
