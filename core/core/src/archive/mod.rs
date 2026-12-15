//! アーカイブの中のファイル。目次と取り出したものは、アーカイブの版ごとの置き場に残す。

pub mod api;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::plugin::{ArchiveError, ArchiveOut, Runner};
use crate::{library, store, thumb};

const ENTRIES: &str = "entries.json";
const FILES: &str = "files";
const THUMBS: &str = "thumbs";
const WORK: &str = "work";
/// 書きかけのものと、パスワードを使って取り出したものの置き場。ライブラリを開くときと閉じるときに消す。
const UNLOCKED: &str = "unlocked";

/// 置き場全体で残しておく大きさ。超えたら、使っていないアーカイブのものから消す。
const CAPACITY: u64 = 4 << 30;
const ENTRY_MAX: u64 = 16 << 30;
/// 取り出したあとにも残しておく空き容量。
const MARGIN: u64 = 1 << 30;
/// 名前が長すぎると、置き場のパスが OS の上限を超える。
const NAME_MAX: usize = 100;

/// OS がそのまま実行するファイルの拡張子。アーカイブの中のものは既定のアプリで開かせない。
const EXECUTABLE: &[&str] = &[
    "app",
    "appimage",
    "appinstaller",
    "application",
    "appx",
    "appxbundle",
    "bash",
    "bat",
    "cmd",
    "com",
    "command",
    "cpl",
    "csh",
    "deb",
    "desktop",
    "dll",
    "dmg",
    "exe",
    "fish",
    "gadget",
    "hta",
    "inf",
    "ins",
    "jar",
    "js",
    "jse",
    "ksh",
    "lnk",
    "msc",
    "msh",
    "msi",
    "msix",
    "msixbundle",
    "msp",
    "mst",
    "pif",
    "pkg",
    "pl",
    "ps1",
    "ps1xml",
    "ps2",
    "ps2xml",
    "psc1",
    "psc2",
    "psm1",
    "py",
    "pyw",
    "rb",
    "reg",
    "rpm",
    "run",
    "scf",
    "scr",
    "sct",
    "settingcontent-ms",
    "sh",
    "shb",
    "shs",
    "vb",
    "vbe",
    "vbs",
    "workflow",
    "ws",
    "wsc",
    "wsf",
    "wsh",
    "zsh",
];

pub fn is_executable(ext: &str) -> bool {
    EXECUTABLE.contains(&ext)
}

pub fn dir_for(cache: &Path, root: &Path) -> PathBuf {
    cache
        .join("archives")
        .join(hex(&[root.as_os_str().as_encoded_bytes()]))
}

/// パスワードを使って取り出したものを消す。archives は dir_for の場所。
pub fn forget(archives: &Path) {
    let dir = archives.join(UNLOCKED);
    if store::exists(&dir)
        && let Err(e) = store::remove_dir_all(&dir)
    {
        log::warn!("取り出したファイルを消せない: {}: {e}", dir.display());
    }
}

/// アーカイブを読めなかった理由。
#[derive(Debug)]
pub enum Failed {
    /// パスワードが要る。wrong は、渡したパスワードが違っていたか
    Password {
        wrong: bool,
    },
    Other(String),
}

impl From<String> for Failed {
    fn from(message: String) -> Failed {
        Failed::Other(message)
    }
}

impl Failed {
    fn of(e: ArchiveError, password: Option<&str>) -> Failed {
        match e {
            ArchiveError::Password => Failed::Password {
                wrong: password.is_some(),
            },
            ArchiveError::Failed(message) => Failed::Other(message),
        }
    }
}

/// パスワードごとに置き場を分けるための名前。起動するたびに変わる。
fn unlocked_key(path: &str, password: &str) -> String {
    static SALT: OnceLock<[u8; 16]> = OnceLock::new();
    let salt = SALT.get_or_init(|| uuid::Uuid::new_v4().into_bytes());
    hex(&[salt, path.as_bytes(), password.as_bytes()])
}

fn hex(parts: &[&[u8]]) -> String {
    format!("{:016x}", thumb::fnv(parts))
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub size: u64,
    pub encrypted: bool,
    /// .gz のように中身に名前がない。path はアーカイブの名前から作ったもの。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unnamed: bool,
}

impl Entry {
    fn inner_path(&self) -> String {
        if self.unnamed {
            String::new()
        } else {
            self.path.clone()
        }
    }

    pub fn name(&self) -> &str {
        self.path.rsplit('/').next().unwrap_or(&self.path)
    }

    pub fn ext(&self) -> String {
        ext_of(&self.path)
    }
}

fn ext_of(path: &str) -> String {
    Path::new(path.rsplit('/').next().unwrap_or(path))
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or_default()
        .to_lowercase()
}

/// ファイル名に使える形にする。使えない名前は、拡張子だけを残した名前にする。
fn safe_name(e: &Entry) -> String {
    let name = e.name();
    if name.chars().count() <= NAME_MAX && library::check_name(name).is_ok() {
        return name.to_owned();
    }
    let ext = e.ext();
    if !ext.is_empty() && ext.len() <= 16 && ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        format!("file.{ext}")
    } else {
        "file".into()
    }
}

fn io_error(path: &Path) -> impl Fn(std::io::Error) -> String + '_ {
    move |e| format!("{}: {e}", path.display())
}

fn size_of(dir: &Path) -> u64 {
    let Ok(rd) = store::read_dir(dir) else {
        return 0;
    };
    rd.into_iter()
        .map(|e| match &e.meta {
            Some(m) if m.is_dir() => size_of(&e.path),
            Some(m) => m.len(),
            None => 0,
        })
        .sum()
}

/// 使った順は目次の更新日時で見る。
fn last_used(dir: &Path) -> SystemTime {
    store::metadata(&dir.join(ENTRIES))
        .and_then(|m| m.modified())
        .unwrap_or(UNIX_EPOCH)
}

/// 置き場が大きくなりすぎたら、使っていないアーカイブのものから消す。keep は使っている最中なので残す。
fn trim(base: &Path, keep: &Path) {
    let Ok(rd) = store::read_dir(base) else {
        return;
    };
    let mut dirs: Vec<(PathBuf, SystemTime, u64)> = rd
        .into_iter()
        .filter(store::DirItem::is_dir)
        .map(|e| e.path)
        .map(|p| {
            let (used, size) = (last_used(&p), size_of(&p));
            (p, used, size)
        })
        .collect();
    let mut total: u64 = dirs.iter().map(|d| d.2).sum();
    dirs.sort_by_key(|d| d.1);
    for (dir, _, size) in dirs {
        if total <= CAPACITY {
            break;
        }
        if dir == keep || dir.ends_with(UNLOCKED) {
            continue;
        }
        match store::remove_dir_all(&dir) {
            Ok(()) => total -= size,
            Err(e) => log::warn!("取り出したファイルを消せない: {}: {e}", dir.display()),
        }
    }
}

/// 1 つのファイルのサムネイルと波形の置き場所。
#[derive(Clone)]
pub struct ThumbFiles {
    /// プラグインが作ったもの。音声ならジャケット
    pub png: PathBuf,
    /// プラグインが作らないと答えた印
    pub none: PathBuf,
    /// プラグインが返した出し方
    pub info: PathBuf,
    pub wave: PathBuf,
    /// 波形から描いたもの
    pub drawn: PathBuf,
}

pub struct Shown {
    pub file: PathBuf,
    pub size: (u32, u32),
    pub wave: bool,
    pub info: Option<thumb::Info>,
}

impl ThumbFiles {
    /// プラグインが返した出し方。まだ作っていなければ None。
    pub fn info(&self) -> Option<thumb::Info> {
        serde_json::from_slice(&store::read(&self.info).ok()?).ok()
    }

    /// 出すサムネイルの場所。shown と同じ順に、あるものを選ぶ。
    pub fn shown_file(&self) -> Option<&Path> {
        [&self.png, &self.drawn]
            .into_iter()
            .find(|p| store::exists(p))
            .map(PathBuf::as_path)
    }

    pub fn shown(&self) -> Option<Shown> {
        [(&self.png, false), (&self.drawn, true)]
            .into_iter()
            .find_map(|(file, wave)| {
                let f = std::io::BufReader::new(store::open(file).ok()?);
                let s = imagesize::reader_size(f).ok()?;
                Some(Shown {
                    file: file.clone(),
                    size: (s.width as u32, s.height as u32),
                    wave,
                    info: self.info(),
                })
            })
    }
}

/// 1 つのアーカイブと、その置き場。
#[derive(Clone)]
pub struct Place {
    pub src: PathBuf,
    pub ext: String,
    base: PathBuf,
    dir: PathBuf,
    /// パスワードを使って取り出したものの置き場
    unlocked: PathBuf,
}

impl Place {
    pub fn new(base: &Path, id: &str, src: &Path, ext: &str) -> Result<Place, String> {
        let m = store::metadata(src).map_err(io_error(src))?;
        let stamp = m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis());
        let version = hex(&[&stamp.to_le_bytes(), &m.len().to_le_bytes()]);
        let name = format!("{}-{version}", hex(&[id.as_bytes()]));
        let hidden = base.join(UNLOCKED);
        let unlocked = hidden.join(&name);
        Ok(Place {
            src: src.to_owned(),
            ext: ext.to_owned(),
            base: base.to_owned(),
            // パスワードを使って取り出したアーカイブなら、その中のものも残さない
            dir: if src.starts_with(&hidden) {
                unlocked.clone()
            } else {
                base.join(name)
            },
            unlocked,
        })
    }

    fn dir_of(&self, encrypted: bool) -> &Path {
        if encrypted { &self.unlocked } else { &self.dir }
    }

    /// 目次の場所。password は、目次を読むのにも要ったときのもの。
    fn entries_path(&self, password: Option<&str>) -> PathBuf {
        match password {
            Some(p) => self
                .unlocked
                .join(format!("{}.{ENTRIES}", unlocked_key("", p))),
            None => self.dir.join(ENTRIES),
        }
    }

    fn cached_entries(&self, password: Option<&str>) -> Option<Vec<Entry>> {
        let path = self.entries_path(password);
        let list = serde_json::from_slice(&store::read(&path).ok()?).ok()?;
        if let Err(e) = store::set_modified(&path, SystemTime::now()) {
            log::warn!("使った時刻を残せない: {}: {e}", path.display());
        }
        Some(list)
    }

    /// 目次。一度読んだものは置き場から返す。
    pub fn entries(
        &self,
        runner: &mut Runner,
        password: Option<&str>,
    ) -> Result<Vec<Entry>, Failed> {
        if let Some(list) = self.cached_entries(None) {
            return Ok(list);
        }
        if password.is_some()
            && let Some(list) = self.cached_entries(password)
        {
            return Ok(list);
        }
        let list = runner
            .archive_entries(&self.ext, &self.src, password)
            .ok_or_else(|| format!("「.{}」の内容を読み取れるプラグインがありません", self.ext))?
            .map_err(|e| Failed::of(e, password))?;
        let stem = self
            .src
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("file")
            .to_owned();
        let list: Vec<Entry> = list
            .into_iter()
            .map(|e| Entry {
                unnamed: e.path.is_empty(),
                path: if e.path.is_empty() {
                    stem.clone()
                } else {
                    e.path
                },
                size: e.size,
                encrypted: e.encrypted,
            })
            .collect();
        let dir = self.dir_of(password.is_some());
        store::create_dir_all(dir).map_err(io_error(dir))?;
        let json = serde_json::to_vec(&list).map_err(|e| e.to_string())?;
        library::write_file(&self.entries_path(password), json)?;
        Ok(list)
    }

    fn check_room(&self, size: u64) -> Result<(), String> {
        if size > ENTRY_MAX {
            return Err(format!(
                "ファイルが大きすぎるため開けません（{} GB まで）",
                ENTRY_MAX >> 30
            ));
        }
        store::create_dir_all(&self.dir).map_err(io_error(&self.dir))?;
        let free = store::available_space(&self.dir).map_err(io_error(&self.dir))?;
        if free < size.saturating_add(MARGIN) {
            return Err("空き容量が足りないため開けません".into());
        }
        Ok(())
    }

    /// プラグインが少しずつ書き足すので、秘匿ライブラリでは暗号化しない一時フォルダに置く。
    fn work_dir(&self, job: u32) -> PathBuf {
        if store::sealed(&self.dir) {
            let key = hex(&[self.dir.as_os_str().as_encoded_bytes()]);
            return store::work_dir(&format!("{key}-{job}"));
        }
        self.unlocked.join(WORK).join(job.to_string())
    }

    /// 取り出した実ファイルの場所。なければ取り出す。
    pub fn extract(
        &self,
        runner: &mut Runner,
        e: &Entry,
        password: Option<&str>,
        job: u32,
    ) -> Result<PathBuf, Failed> {
        let key = match password {
            _ if !e.encrypted => hex(&[e.path.as_bytes()]),
            Some(p) => unlocked_key(&e.path, p),
            None => return Err(Failed::Password { wrong: false }),
        };
        let name = safe_name(e);
        let out = self.dir_of(e.encrypted).join(FILES).join(key).join(&name);
        if store::is_file(&out) {
            return Ok(out);
        }
        self.check_room(e.size)?;
        let work = self.work_dir(job);
        store::create_dir_all(&work).map_err(io_error(&work))?;
        let tmp = work.join(&name);
        let mut place = || -> Result<(), Failed> {
            fs::File::create(&tmp).map_err(io_error(&tmp))?;
            if e.size > 0 {
                let outputs = [ArchiveOut {
                    path: e.inner_path(),
                    file: tmp.clone(),
                    size: e.size,
                }];
                runner
                    .archive_extract(&self.ext, &self.src, &outputs, password, None)
                    .map_err(|err| Failed::of(err, password))?;
            }
            let parent = out
                .parent()
                .ok_or_else(|| "取り出し先が不正です".to_owned())?;
            store::create_dir_all(parent).map_err(io_error(parent))?;
            match store::rename(&tmp, &out) {
                Err(_) if store::is_file(&out) => Ok(()),
                r => Ok(r.map_err(io_error(&out))?),
            }
        };
        let placed = place();
        let _ = store::remove_dir_all(&work);
        placed?;
        trim(&self.base, &self.dir);
        Ok(out)
    }

    fn wave_path(&self, path: &str, encrypted: bool) -> PathBuf {
        self.dir_of(encrypted)
            .join(THUMBS)
            .join(format!("{}.wave", hex(&[path.as_bytes()])))
    }

    /// 取り出したものの波形。まだなければ None。
    pub fn wave(&self, path: &str) -> Option<Vec<u8>> {
        [false, true]
            .into_iter()
            .find_map(|encrypted| store::read(&self.wave_path(path, encrypted)).ok())
    }

    /// 中の path のサムネイルの場所。まだなければ None。
    pub fn shown_thumb(&self, path: &str, edge: u32, owner: &str) -> Option<PathBuf> {
        [false, true].into_iter().find_map(|encrypted| {
            self.files_of(path, encrypted, edge, owner)
                .shown_file()
                .map(Path::to_owned)
        })
    }

    /// owner はサムネイルを作るプラグインの ID とバージョン。更新されたら作り直す。
    pub fn thumb_files(&self, e: &Entry, edge: u32, owner: &str) -> ThumbFiles {
        self.files_of(&e.path, e.encrypted, edge, owner)
    }

    fn files_of(&self, path: &str, encrypted: bool, edge: u32, owner: &str) -> ThumbFiles {
        let dir = self.dir_of(encrypted).join(THUMBS);
        let made = format!("{}-{edge}", hex(&[path.as_bytes(), owner.as_bytes()]));
        ThumbFiles {
            png: dir.join(format!("{made}.png")),
            none: dir.join(format!("{made}.none")),
            info: dir.join(format!("{made}.json")),
            wave: self.wave_path(path, encrypted),
            drawn: dir.join(format!("{}-{edge}.wave.png", hex(&[path.as_bytes()]))),
        }
    }

    /// サムネイルのために取り出す作業用のファイルを、空で用意する。held は同時に置いておくファイルの数。
    pub fn thumb_outputs(
        &self,
        entries: &[&Entry],
        held: usize,
        job: u32,
    ) -> Result<Vec<ArchiveOut>, String> {
        let mut sizes: Vec<u64> = entries.iter().map(|e| e.size).collect();
        sizes.sort_unstable_by(|a, b| b.cmp(a));
        self.check_room(sizes.iter().take(held).sum())?;
        let work = self.work_dir(job);
        store::create_dir_all(&work).map_err(io_error(&work))?;
        entries
            .iter()
            .enumerate()
            .map(|(i, e)| {
                let file = work.join(format!("{i}.{}", e.ext()));
                fs::File::create(&file).map_err(io_error(&file))?;
                Ok(ArchiveOut {
                    path: e.inner_path(),
                    file,
                    size: e.size,
                })
            })
            .collect()
    }

    pub fn end_work(&self, job: u32) {
        let _ = store::remove_dir_all(&self.work_dir(job));
    }
}
