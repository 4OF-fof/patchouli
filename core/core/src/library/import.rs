use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use serde::Serialize;
use serde_json::{Map, Value};

use crate::library::cache::Row;
use crate::library::{
    ID_KEY, Library, PRINT_KEY, Place, StoredFolder, StoredItem, check_name, dunce,
    folder as kinds, listed, meta_path, numbered, read_json, write_json,
};
use crate::store::{self, DirItem};
use crate::work::Task;

const TMP_END: &str = ".importing";

/// いまこのアプリが書いている仮のファイル。片付けで、取り込んでいる最中のものを残りとみなさないため。
static WRITING: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

fn writing() -> MutexGuard<'static, BTreeSet<PathBuf>> {
    WRITING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 仮の名前。落ちたあとに片付けられる形にする。
fn tmp_name(src: &Path) -> String {
    let name = src.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    format!(
        ".{}.c.{}{TMP_END}",
        uuid::Uuid::new_v4().simple(),
        fit(name)
    )
}

/// 仮の名前が長くなりすぎないよう、拡張子を残して縮める。
fn fit(name: &str) -> String {
    const MAX: usize = 200;
    if name.len() <= MAX {
        return name.to_owned();
    }
    let p = Path::new(name);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    let mut out = String::new();
    for c in p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .chars()
    {
        if out.len() + c.len_utf8() + ext.len() > MAX {
            break;
        }
        out.push(c);
    }
    out + &ext
}

/// tmp_name で付けた名前か。0.2 で移している途中だったもの（`.m.`）は元が残っていないので、含めない。
fn is_tmp(name: &str) -> bool {
    name.strip_prefix('.')
        .and_then(|n| n.strip_suffix(TMP_END))
        .and_then(|n| n.split_once(".c."))
        .is_some_and(|(id, _)| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// 前に落ちたときに残った仮のファイルを片付ける。元が残っているので消す。片付けたものがあれば true。
pub fn recover(entries: &[DirItem], problems: &mut Vec<String>) -> bool {
    let mut any = false;
    for e in entries {
        if !e.name.to_str().is_some_and(is_tmp) {
            continue;
        }
        let path = &e.path;
        let Some(meta) = e.meta.as_ref().filter(|m| m.is_file() || m.is_dir()) else {
            continue;
        };
        if writing().contains(path) {
            continue;
        }
        let done = if meta.is_dir() {
            store::remove_dir_all(path)
        } else {
            store::remove_file(path)
        };
        match done {
            Ok(()) => any = true,
            Err(err) => problems.push(format!("{}: {err}", path.display())),
        }
    }
    any
}

/// dir の中の、file_name か、番号を付けた空いている名前。
fn free_file(dir: &Path, file_name: &str) -> PathBuf {
    let src = Path::new(file_name);
    let stem = src.file_stem().and_then(|n| n.to_str()).unwrap_or_default();
    let stem = if stem.is_empty() {
        "取り込み途中"
    } else {
        stem
    };
    let ext = src.extension().and_then(|e| e.to_str());
    let file = |n: &str| match ext {
        Some(ext) => dir.join(format!("{n}.{ext}")),
        None => dir.join(n),
    };
    // 前のファイルの .meta だけが残っていると、それを引き継いでしまうので避ける
    file(&numbered(stem, |n| {
        store::exists(&file(n)) || store::exists(&meta_path(&file(n)))
    }))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropInfo {
    pub files: usize,
    pub folders: Vec<FolderInfo>,
    pub loose: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo {
    pub key: usize,
    pub name: String,
    pub files: usize,
    pub subfolders: usize,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub items: Vec<StoredItem>,
    pub folders: Vec<StoredFolder>,
    pub skipped: usize,
    pub failed: Vec<String>,
    /// 途中で中止し、取り込む前に戻した
    pub canceled: bool,
}

/// フォルダの中のものと、フォルダかどうか。リンク先がフォルダのシンボリックリンクは、輪になることがあるので入れない。
fn entries(dir: &Path) -> Vec<(PathBuf, bool)> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<(PathBuf, bool)> = rd
        .filter_map(Result::ok)
        .filter_map(|e| {
            let t = e.file_type().ok()?;
            let p = e.path();
            (listed(&p) && !(t.is_symlink() && p.is_dir())).then_some((p, t.is_dir()))
        })
        .collect();
    out.sort();
    out
}

/// 1 つの素材の形のフォルダなら、その .meta。
fn unit_meta(p: &Path) -> Option<Map<String, Value>> {
    read_json(&meta_path(p))
        .ok()?
        .filter(|m| kinds::kind_of(m).is_some())
}

fn files_in(dir: &Path, out: &mut Vec<PathBuf>) -> usize {
    let mut dirs = 0;
    for (p, is_dir) in entries(dir) {
        if is_dir && unit_meta(&p).is_none() {
            dirs += 1 + files_in(&p, out);
        } else {
            out.push(p);
        }
    }
    dirs
}

pub fn inspect(paths: &[PathBuf], root: Option<&Path>) -> DropInfo {
    let mut folders = Vec::new();
    let mut loose = 0;
    for (key, p) in paths.iter().enumerate() {
        let inside = fs::canonicalize(p)
            .map(dunce)
            .is_ok_and(|p| root.is_some_and(|r| p.starts_with(r)));
        if inside {
            continue;
        }
        if p.is_dir() && unit_meta(p).is_none() {
            let mut fs = Vec::new();
            let subfolders = files_in(p, &mut fs);
            folders.push(FolderInfo {
                key,
                name: p
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                files: fs.len(),
                subfolders,
            });
        } else if listed(p) {
            loose += 1;
        }
    }
    DropInfo {
        files: loose + folders.iter().map(|f| f.files).sum::<usize>(),
        folders,
        loose,
    }
}

fn touch(p: &Path) -> std::io::Result<()> {
    store::set_modified(p, SystemTime::now())
}

/// 取り込むものを、ライブラリを触らずに読んだもの。
pub struct Gathered {
    root: PathBuf,
    files: Vec<PathBuf>,
    folders: Vec<Folder>,
    out: Imported,
}

struct Folder {
    path: PathBuf,
    files: Vec<PathBuf>,
    folders: Vec<Folder>,
}

/// 置き場所とグループを決めたもの。
pub struct Planned {
    root: PathBuf,
    jobs: Vec<Job>,
    dirs: Vec<PathBuf>,
    out: Imported,
}

struct Job {
    src: PathBuf,
    dir: PathBuf,
    place: Place,
}

/// 置き場所の中へ、仮の名前で入れたもの。
pub struct Staged {
    src: PathBuf,
    tmp: PathBuf,
    dir: PathBuf,
    place: Place,
}

impl Drop for Staged {
    fn drop(&mut self) {
        writing().remove(&self.tmp);
    }
}

/// 取り込みは gather・plan_import・stage・finish_import の順に行う。
/// ファイルを読む・動かす gather と stage はライブラリのロックの外で呼べる。
pub fn gather(paths: &[PathBuf], root: &Path) -> Gathered {
    let mut g = Gathered {
        root: root.to_owned(),
        files: Vec::new(),
        folders: Vec::new(),
        out: Imported::default(),
    };
    for p in paths {
        let p = match fs::canonicalize(p) {
            Ok(p) => dunce(p),
            Err(e) => {
                g.out.failed.push(format!("{}: {e}", p.display()));
                continue;
            }
        };
        if p.starts_with(root) {
            g.out.skipped += 1;
        } else if p.is_dir() && unit_meta(&p).is_none() {
            g.folders.push(folder(p));
        } else if p.is_dir() || listed(&p) {
            g.files.push(p);
        } else {
            g.out.skipped += 1;
        }
    }
    g
}

fn folder(path: PathBuf) -> Folder {
    let mut f = Folder {
        files: Vec::new(),
        folders: Vec::new(),
        path,
    };
    for (p, is_dir) in entries(&f.path) {
        if is_dir && unit_meta(&p).is_none() {
            f.folders.push(folder(p));
        } else {
            f.files.push(p);
        }
    }
    f
}

/// フォルダは中身ごと写す。
fn copy_any(from: &Path, to: &Path, step: store::Step) -> std::io::Result<()> {
    if store::is_dir(from) {
        store::copy_dir_with(from, to, step)
    } else {
        store::copy_with(from, to, step).map(drop)
    }
}

fn remove_any(p: &Path) -> std::io::Result<()> {
    if store::is_dir(p) {
        store::remove_dir_all(p)
    } else {
        store::remove_file(p)
    }
}

/// うまくいかなかったものは out.failed に入れる。stop が立ったら、そこまでのものを返す。
pub fn stage(p: &mut Planned, task: &Task, stop: &AtomicBool) -> Vec<Staged> {
    let jobs: Vec<(Job, u64)> = std::mem::take(&mut p.jobs)
        .into_iter()
        .map(|job| {
            let size = store::size_of(&job.src);
            (job, size)
        })
        .collect();
    task.add_bytes(jobs.iter().map(|(_, size)| size).sum());
    let mut staged = Vec::new();
    for (job, mut left) in task.steps(jobs) {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let tmp = job.dir.join(tmp_name(&job.src));
        writing().insert(tmp.clone());
        // フォルダの更新日時は中のものから決まるので、触らない
        let put = copy_any(&job.src, &tmp, &mut |n| {
            let n = n.min(left);
            left -= n;
            task.advance_bytes(n);
            !stop.load(Ordering::Relaxed)
        })
        .and_then(|()| {
            if store::is_dir(&tmp) {
                Ok(())
            } else {
                touch(&tmp)
            }
        });
        match put {
            Ok(()) => staged.push(Staged {
                src: job.src,
                tmp,
                dir: job.dir,
                place: job.place,
            }),
            Err(e) => {
                let _ = remove_any(&tmp);
                writing().remove(&tmp);
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                p.out.failed.push(format!("{}: {e}", job.src.display()));
            }
        }
        task.advance_bytes(left);
    }
    staged
}

/// 取り込みきれなかったものを消す。
pub fn unstage(staged: Vec<Staged>) {
    for s in staged {
        let _ = remove_any(&s.tmp);
    }
}

impl Library {
    /// フォルダは、中のフォルダも含めてフォルダとして取り込む。
    pub fn plan_import(&mut self, g: Gathered, place: &Place) -> Result<Planned, String> {
        if g.root != self.root() {
            return Err("取り込み中にライブラリが切り替わりました".into());
        }
        let (dest, folder) = self.place_dir(place)?;
        // 削除済みと同じ名前があれば、どれも取り込む前に確かめる
        let tops = g.files.iter().chain(g.folders.iter().map(|f| &f.path));
        let blocked: Vec<String> = tops
            .filter_map(|src| self.clear_trashed(&dest.join(src.file_name()?)).err())
            .collect();
        if !blocked.is_empty() {
            return Err(blocked.join("\n"));
        }
        let at = Place { folder };
        let mut p = Planned {
            root: g.root,
            jobs: Vec::new(),
            dirs: vec![dest.clone()],
            out: g.out,
        };
        for src in g.files {
            p.jobs.push(Job {
                src,
                dir: dest.clone(),
                place: at.clone(),
            });
        }
        for f in g.folders {
            self.plan_folder(f, &at, &mut p);
        }
        Ok(p)
    }

    fn plan_folder(&mut self, f: Folder, place: &Place, p: &mut Planned) {
        let base = f
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("取り込んだフォルダ");
        let g = match self.create_folder(base, place) {
            Ok(g) => g,
            Err(e) => {
                p.out.failed.push(format!("{}: {e}", f.path.display()));
                return;
            }
        };
        let inner = Place {
            folder: Some(g.id.clone()),
        };
        p.dirs.push(g.dir.clone());
        for src in f.files {
            p.jobs.push(Job {
                src,
                dir: g.dir.clone(),
                place: inner.clone(),
            });
        }
        p.out.folders.push(g);
        for sub in f.folders {
            self.plan_folder(sub, &inner, p);
        }
    }

    /// 取り込めなかったときは staged を残すので、呼び出し元が unstage で消す。
    pub fn finish_import(
        &mut self,
        p: Planned,
        staged: &mut Vec<Staged>,
    ) -> Result<Imported, String> {
        if p.root != self.root() {
            return Err("取り込み中にライブラリが切り替わりました".into());
        }
        let mut out = p.out;
        let mut rows = Vec::with_capacity(staged.len());
        for s in std::mem::take(staged) {
            let name = s
                .src
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();
            let meta = unit_meta(&s.src);
            match self.put_in_row(name, &s.dir, &s.place, meta, |to| store::rename(&s.tmp, to)) {
                Ok((row, problems)) => {
                    if let Some(row) = row {
                        out.items.push(row.item.clone());
                        rows.push(row);
                    }
                    out.failed.extend(problems);
                }
                Err(e) => {
                    out.failed.push(format!("{}: {e}", s.src.display()));
                    unstage(vec![s]);
                }
            }
        }
        self.remember_all(&rows);
        self.reprint(p.dirs);
        Ok(out)
    }

    /// 中止した取り込みで作ったフォルダを消す。取り込む間にほかのものが入ったフォルダと、動かしたか削除したフォルダは残す。
    pub fn undo_import(&mut self, p: Planned) -> Result<Imported, String> {
        if p.root != self.root() {
            return Err("取り込み中にライブラリが切り替わりました".into());
        }
        let mut folders = self.cache.folders()?;
        for made in p.out.folders.iter().rev() {
            let Some(i) = folders
                .iter()
                .position(|f| f.id == made.id && f.dir == made.dir)
            else {
                continue;
            };
            if store::remove_dir(&made.dir).is_err() {
                continue;
            }
            let meta = meta_path(&made.dir);
            if let Err(e) = store::remove_file(&meta) {
                log::warn!("{}: {e}", meta.display());
            }
            self.mark(&made.dir);
            self.mark(&meta);
            folders.remove(i);
        }
        self.cache.replace_folders(&folders)?;
        self.reprint(p.dirs);
        Ok(Imported {
            canceled: true,
            ..Imported::default()
        })
    }

    fn put_in_row(
        &mut self,
        file_name: &str,
        dir: &Path,
        place: &Place,
        meta: Option<Map<String, Value>>,
        write: impl FnOnce(&Path) -> std::io::Result<()>,
    ) -> Result<(Option<Row>, Vec<String>), String> {
        self.clear_trashed(&dir.join(file_name))?;
        let to = free_file(dir, file_name);
        write(&to).map_err(|e| e.to_string())?;
        let kind = match meta {
            Some(mut m) => {
                m.remove(ID_KEY);
                m.remove(PRINT_KEY);
                m.remove(super::trash::DELETED_KEY);
                let at = meta_path(&to);
                write_json(&at, &m)?;
                self.mark(&at);
                kinds::kind_of(&m).map(str::to_owned)
            }
            None => None,
        };
        let mut problems = Vec::new();
        let row = self.read_item(
            &to,
            place.folder.as_deref(),
            None,
            None,
            kind.as_deref(),
            &mut problems,
        );
        Ok((row, problems))
    }

    /// file_name の名前で dir に書き、項目として読む。同じ名前があれば番号を付ける。
    /// meta は 1 つの素材の形のフォルダの元の .meta で、ID と照合用の値のほかを引き継ぐ。
    fn put_in(
        &mut self,
        file_name: &str,
        dir: &Path,
        place: &Place,
        meta: Option<Map<String, Value>>,
        write: impl FnOnce(&Path) -> std::io::Result<()>,
    ) -> Result<(Option<StoredItem>, Vec<String>), String> {
        let (row, problems) = self.put_in_row(file_name, dir, place, meta, write)?;
        if let Some(row) = &row {
            self.remember(row);
        }
        Ok((row.map(|r| r.item), problems))
    }

    /// 貼り付けたものなど、ファイルのないデータを取り込む。
    pub fn import_data(
        &mut self,
        file_name: &str,
        bytes: &[u8],
        place: &Place,
    ) -> Result<StoredItem, String> {
        self.import_with(file_name, place, |to| store::write(to, bytes))
    }

    /// file_name の名前で、置く場所を write で書いて取り込む。
    pub fn import_with(
        &mut self,
        file_name: &str,
        place: &Place,
        write: impl FnOnce(&Path) -> std::io::Result<()>,
    ) -> Result<StoredItem, String> {
        let file_name = Path::new(file_name)
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| check_name(n).is_ok() && listed(Path::new(n)))
            .ok_or_else(|| format!("「{file_name}」はファイル名として使用できません"))?;
        let (dir, folder) = self.place_dir(place)?;
        let at = Place { folder };
        let (item, problems) = self.put_in(file_name, &dir, &at, None, write)?;
        self.reprint([dir]);
        item.ok_or_else(|| {
            problems
                .into_iter()
                .next()
                .unwrap_or_else(|| format!("「{file_name}」の読み込みに失敗しました"))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspect_does_not_follow_a_link_to_a_parent_folder() {
        let root = std::env::temp_dir().join(format!(
            "patchouli-import-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let a = root.join("a");
        fs::create_dir_all(&a).unwrap();
        fs::write(a.join("x.png"), b"").unwrap();
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir("..", a.join("link"));
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink("..", a.join("link"));
        if let Err(e) = linked {
            let _ = fs::remove_dir_all(&root);
            eprintln!("シンボリックリンクを作れないので確かめない: {e}");
            return;
        }
        let info = inspect(std::slice::from_ref(&a), None);
        let _ = fs::remove_dir_all(&root);
        assert_eq!(info.files, 1);
        assert_eq!(info.folders[0].subfolders, 0);
    }
}
