//! 削除済み。削除した項目とフォルダは、その場所のまま .meta に削除の印（patchouli-deleted）と日時を書き、OS の隠す属性を付ける。
//! 印の付いたフォルダの中は読まない。完全に削除するときに OS のごみ箱へ移し、秘匿ライブラリでは直接消す（store::trash）。
//! 削除済みと同じ名前に置くときは、口の操作ごとに purgeTrashed で受けた扱い（asking）に従う。
//! サムネイルは完全に削除するまで片付けず、一覧と中身の読み口で出す（thumb::api::trashed_items）。

use std::cell::{Cell, RefCell};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::{
    ID_KEY, Library, NOTE_EXT, StoredItem, folder, logged, meta_path, name_of, new_id, read_file,
    read_json, write_json,
};
use crate::background::{Kind, Policy, Scene};
use crate::store;
use crate::thumb::custom;

/// 削除の印。値は削除した日時（RFC 3339）。
pub const DELETED_KEY: &str = "patchouli-deleted";
/// OS のごみ箱へ一度に移す数。アプリを終えるときは、この区切りで止める。
const PURGE_STEP: usize = 10;

/// 完全に削除する処理。
pub static WORK: Kind = Kind {
    stop: |_, _| QUIT.store(true, Ordering::Relaxed),
    policy: |s| match s {
        Scene::Plugins { .. } => Policy::Keep,
        Scene::Library => Policy::Wait,
        Scene::Exit => Policy::Stop,
    },
};
static QUIT: AtomicBool = AtomicBool::new(false);

/// 完全に削除している途中のもの。終わるまで、削除済みにないものとして扱う。
static PURGING: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

fn purging() -> MutexGuard<'static, BTreeSet<PathBuf>> {
    PURGING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 削除済みと同じ名前に置こうとしたときの扱い。
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum OnTrashed {
    /// 置かずに失敗にし、確かめが要った名前を返す
    Ask,
    /// 削除済みのほうを完全に削除して置く
    Purge,
    /// 削除済みのほうを残し、番号を付けた名前で置く
    Beside,
}

thread_local! {
    static ON_TRASHED: Cell<OnTrashed> = const { Cell::new(OnTrashed::Ask) };
    static ASKED: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

/// 口の 1 つの操作を f で行う。削除済みと同じ名前に置くときは on に従い、確かめが要った名前を返す。
pub fn asking<T>(on: OnTrashed, f: impl FnOnce() -> T) -> (T, Vec<String>) {
    ON_TRASHED.set(on);
    ASKED.take();
    let r = f();
    ON_TRASHED.set(OnTrashed::Ask);
    (r, ASKED.take())
}

/// 削除済みの 1 件。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trashed {
    pub id: String,
    /// 名前（拡張子を除く）
    pub name: String,
    /// 拡張子（小文字）。フォルダの素材は種類、ふつうのフォルダは空
    pub ext: String,
    pub note: bool,
    /// ふつうのフォルダ。中身ごと削除済みになっている
    pub folder: bool,
    /// 入っていたフォルダの ID。ライブラリの直下なら None
    pub parent: Option<String>,
    pub file: PathBuf,
    /// 削除した日時（RFC 3339）
    pub at: String,
}

/// 削除済みの項目が持つ、名前のほかに検索で探す値。
#[derive(Default)]
pub struct Words {
    pub aliases: Vec<String>,
    pub tags: Vec<String>,
    pub memo: String,
    /// ノートの本文
    pub body: Option<String>,
}

/// 削除済みの 1 件に添える、項目と同じ名前のサムネイルの欄。
const SHOWN_KEYS: [&str; 10] = [
    "thumb",
    "thumbPath",
    "standardThumb",
    "standardThumbPath",
    "waveThumb",
    "customThumb",
    "fit",
    "media",
    "width",
    "height",
];

impl Trashed {
    /// サムネイルを探すための項目。ふつうのフォルダは項目にならないので None。
    pub fn item(&self) -> Option<StoredItem> {
        (!self.folder).then(|| StoredItem {
            id: self.id.clone(),
            note: self.note,
            name: self.name.clone(),
            ext: self.ext.clone(),
            file: self.file.clone(),
            ..StoredItem::default()
        })
    }

    /// 口へ出す形。ディスクの場所は filePath に移し、shown があればそのサムネイルを項目と同じ欄で添える。
    pub fn outgoing(&self, shown: Option<&StoredItem>) -> Value {
        let mut v = serde_json::to_value(self).unwrap_or_default();
        if let Some(m) = v.as_object_mut() {
            m.remove("file");
            m.insert("filePath".into(), json!(self.file));
            if let Some(Value::Object(it)) = shown.map(StoredItem::outgoing) {
                for k in SHOWN_KEYS {
                    if let Some(x) = it.get(k) {
                        m.insert(k.into(), x.clone());
                    }
                }
            }
        }
        v
    }

    /// 検索で探す値をファイルから読む。読めなければ空にし、名前だけで探せるようにする。
    pub fn words(&self) -> Words {
        match read_file(&self.file, self.note) {
            Ok(r) => Words {
                aliases: r.aliases.unwrap_or_default(),
                tags: r.tags,
                memo: r.memo,
                body: r.body,
            },
            Err(e) => {
                log::warn!("{}: {e}", self.file.display());
                Words::default()
            }
        }
    }
}

pub fn deleted_at(m: &Map<String, Value>) -> Option<&str> {
    m.get(DELETED_KEY).and_then(Value::as_str)
}

fn trashed_meta(path: &Path) -> Option<Map<String, Value>> {
    read_json(&meta_path(path))
        .ok()
        .flatten()
        .filter(|m| deleted_at(m).is_some())
}

/// 読んだ .meta に削除の印があれば、削除済みの 1 件にする。ID がなければ書く。
pub fn entry(path: &Path, m: &Map<String, Value>, parent: Option<&str>) -> Option<Trashed> {
    let at = deleted_at(m)?.to_owned();
    let id = match m.get(ID_KEY).and_then(Value::as_str) {
        Some(id) => id.to_owned(),
        None => {
            let id = new_id();
            let mut m = m.clone();
            m.insert(ID_KEY.into(), json!(id));
            logged(write_json(&meta_path(path), &m));
            id
        }
    };
    let is_dir = store::is_dir(path);
    let kind = folder::kind_of(m);
    let (name, ext) = if is_dir {
        (name_of(path), kind.unwrap_or_default().to_owned())
    } else {
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let ext = path.extension().unwrap_or_default().to_string_lossy();
        (stem.into_owned(), ext.to_lowercase())
    };
    Some(Trashed {
        id,
        note: !is_dir && ext == NOTE_EXT,
        folder: is_dir && kind.is_none(),
        name,
        ext,
        parent: parent.map(str::to_owned),
        file: path.to_owned(),
        at,
    })
}

/// 削除の印を書き、隠す。書いた日時を返す。
fn mark(path: &Path) -> Result<String, String> {
    let meta = meta_path(path);
    let mut m = read_json(&meta)?.unwrap_or_default();
    let at = patchouli_proto::time::rfc3339(SystemTime::now());
    m.insert(DELETED_KEY.into(), json!(at));
    write_json(&meta, &m)?;
    if let Err(e) = store::set_hidden(path, true) {
        log::warn!("{}: {e}", path.display());
    }
    Ok(at)
}

fn unmark(path: &Path) -> Result<(), String> {
    let meta = meta_path(path);
    let mut m = read_json(&meta)?.unwrap_or_default();
    m.remove(DELETED_KEY);
    write_json(&meta, &m)?;
    if let Err(e) = store::set_hidden(path, false) {
        log::warn!("{}: {e}", path.display());
    }
    Ok(())
}

/// 完全に削除するときに移すもの。本体と .meta と、利用者が設定したサムネイル。
fn purged_paths(root: &Path, t: &Trashed) -> Vec<PathBuf> {
    let meta = meta_path(&t.file);
    let mut out = vec![t.file.clone()];
    if store::exists(&meta) {
        out.push(meta);
    }
    out.extend(custom::files_of(root, &t.id));
    out
}

/// 削除済みを、削除した日時の新しい順に返す。完全に削除している途中のものは除く。
pub fn list(cache: &super::cache::Cache) -> Result<Vec<Trashed>, String> {
    let gone = purging();
    let mut list: Vec<Trashed> = cache
        .trashed()?
        .into_iter()
        .filter(|t| !gone.contains(&t.file))
        .collect();
    list.sort_by(|a, b| b.at.cmp(&a.at));
    Ok(list)
}

impl Library {
    fn edit_trashed(&self, f: impl FnOnce(&mut Vec<Trashed>)) {
        match self.cache.trashed() {
            Ok(mut list) => {
                f(&mut list);
                logged(self.cache.put_trashed(&list));
            }
            Err(e) => log::warn!("{e}"),
        }
    }

    /// 項目を削除済みにし、ライブラリから外す。外した項目の ID と、外せなかった理由を返す。キャッシュはまとめて書く。
    pub fn delete_items(&mut self, ids: &[String]) -> (Vec<String>, Vec<String>) {
        let (mut found, mut problems) = (Vec::new(), Vec::new());
        for id in ids {
            match self.trash_item(id) {
                Ok(t) => found.push(t),
                Err(e) => problems.push(e),
            }
        }
        let removed = found.iter().map(|t| t.id.clone()).collect();
        let gone: Vec<PathBuf> = found.iter().map(|t| t.file.clone()).collect();
        self.reprint(gone.iter().filter_map(|p| p.parent().map(Path::to_owned)));
        logged(self.cache.trash(&gone));
        self.edit_trashed(|l| l.extend(found));
        (removed, problems)
    }

    /// 戻したときに同じ ID で読めるよう、ID をメタ情報に書いてから印を付ける。キャッシュは書かない。
    fn trash_item(&mut self, id: &str) -> Result<Trashed, String> {
        self.ensure_saved(id)?;
        let e = self.entry(id)?;
        let (path, note) = (e.path.clone(), e.note);
        let item = self.row_of(&path)?.item;
        let at = mark(&path)?;
        self.mark(&path);
        self.mark(&meta_path(&path));
        self.entries.remove(id);
        if self.owners.get(id) == Some(&path) {
            self.owners.remove(id);
        }
        Ok(Trashed {
            id: id.to_owned(),
            name: item.name,
            ext: item.ext,
            note,
            folder: false,
            parent: item.folder,
            file: path,
            at,
        })
    }

    /// フォルダに削除の印を付け、中身ごとライブラリから外す。外した項目の ID を返す。
    pub fn trash_folder(&mut self, id: &str) -> Result<Vec<String>, String> {
        let (f, dir) = self.folder(id)?;
        let at = mark(&dir)?;
        self.mark(&dir);
        self.mark(&meta_path(&dir));
        let inside = |p: &Path| p.starts_with(&dir);
        let rows = self.cache.rows()?;
        let gone: Vec<PathBuf> = rows.keys().filter(|p| inside(p)).cloned().collect();
        let removed: Vec<String> = gone
            .iter()
            .filter_map(|p| rows.get(p).map(|r| r.item.id.clone()))
            .collect();
        self.entries.retain(|_, e| !inside(&e.path));
        self.owners.retain(|_, p| !inside(p));
        logged(self.cache.update(&[], &gone));
        let folders: Vec<_> = self
            .cache
            .folders()?
            .into_iter()
            .filter(|x| !inside(&x.dir))
            .collect();
        logged(self.cache.replace_folders(&folders));
        self.edit_trashed(|l| {
            l.retain(|t| !inside(&t.file));
            l.push(Trashed {
                id: f.id.clone(),
                name: f.name.clone(),
                ext: String::new(),
                note: false,
                folder: true,
                parent: f.parent.clone(),
                file: dir.clone(),
                at,
            });
        });
        if let Some(parent) = dir.parent() {
            self.reprint([parent.to_owned()]);
        }
        Ok(removed)
    }

    /// 削除済みから戻す。項目なら読み直して返し、フォルダなら None を返す（中は突き合わせで読む）。
    pub fn restore(&mut self, id: &str) -> Result<Option<super::StoredItem>, String> {
        let t = self
            .cache
            .trashed()?
            .into_iter()
            .find(|t| t.id == id && !purging().contains(&t.file))
            .ok_or_else(|| format!("ID「{id}」の削除済みの項目が見つかりません"))?;
        if !store::exists(&t.file) {
            self.edit_trashed(|l| l.retain(|x| x.id != id));
            return Err(format!("{} が見つかりません", t.file.display()));
        }
        unmark(&t.file)?;
        self.mark(&t.file);
        self.mark(&meta_path(&t.file));
        self.edit_trashed(|l| l.retain(|x| x.id != id));
        let parent = t.file.parent().map(Path::to_owned);
        if t.folder {
            return Ok(None);
        }
        let kind = store::is_dir(&t.file)
            .then(|| read_json(&meta_path(&t.file)).ok().flatten())
            .flatten()
            .and_then(|m| folder::kind_of(&m).map(str::to_owned));
        let mut problems = Vec::new();
        let row = self
            .read_item(
                &t.file,
                t.parent.as_deref(),
                None,
                None,
                kind.as_deref(),
                &mut problems,
            )
            .ok_or_else(|| problems.join("\n"))?;
        logged(self.cache.update(std::slice::from_ref(&row), &[]));
        self.reprint(parent);
        Ok(Some(row.item))
    }

    /// 完全に削除するものを削除済みの一覧から外す。ids が None ならすべて外す。OS のごみ箱へは、返したものの run で移す。
    pub fn start_purge(&self, ids: Option<&[String]>) -> Result<Purge, String> {
        let list = self.cache.trashed()?;
        let picked = |t: &Trashed| ids.is_none_or(|ids| ids.contains(&t.id));
        let mut gone = purging();
        let files: Vec<PathBuf> = list
            .iter()
            .filter(|t| picked(t) && gone.insert(t.file.clone()))
            .map(|t| t.file.clone())
            .collect();
        drop(gone);
        let entries = list
            .iter()
            .filter(|t| files.contains(&t.file))
            .map(|t| (t.id.clone(), purged_paths(&self.root, t)))
            .collect();
        self.edit_trashed(|l| l.retain(|t| !files.contains(&t.file)));
        Ok(Purge { files, entries })
    }

    /// path に削除済みがあれば、purgeTrashed で頼まれていれば完全に削除し、そうでなければ確かめを求めて失敗にする。
    pub fn clear_trashed(&mut self, path: &Path) -> Result<(), String> {
        let Some(m) = trashed_meta(path) else {
            return Ok(());
        };
        let name = name_of(path);
        match ON_TRASHED.get() {
            OnTrashed::Purge => {}
            OnTrashed::Beside => return Ok(()),
            OnTrashed::Ask => {
                ASKED.with_borrow_mut(|a| a.push(name.clone()));
                return Err(format!("削除済みに同じ名前の「{name}」があります"));
            }
        }
        let t = entry(path, &m, None).ok_or_else(|| format!("{name} を読めません"))?;
        store::trash(&purged_paths(&self.root, &t)).map_err(|e| format!("{name}: {e}"))?;
        self.mark(path);
        self.edit_trashed(|l| l.retain(|x| x.file != t.file));
        Ok(())
    }
}

/// 完全に削除するもの。手放すと、移せずに残ったものは次に突き合わせたときに削除済みの一覧に戻る。
pub struct Purge {
    files: Vec<PathBuf>,
    /// 削除済みの ID と、OS のごみ箱へ移すパス
    entries: Vec<(String, Vec<PathBuf>)>,
}

impl Purge {
    /// 移すものの数。
    pub fn count(&self) -> usize {
        self.entries.len()
    }

    /// OS のごみ箱へ移す。数が多いと長くかかるので、開いている Library を借りずに呼ぶ。
    /// 移せないものがあれば、ほかを移してから失敗にする。stop が立ったら、区切りで止める。
    pub fn run(&self, task: &crate::work::Task, stop: &AtomicBool) -> Result<(), String> {
        let mut failed = None;
        for chunk in self.entries.chunks(PURGE_STEP) {
            if QUIT.load(Ordering::Relaxed) || stop.load(Ordering::Relaxed) {
                break;
            }
            let paths: Vec<PathBuf> = chunk.iter().flat_map(|(_, p)| p.iter().cloned()).collect();
            match store::trash(&paths) {
                Ok(()) => task.advance(chunk.len()),
                Err(e) => {
                    let e = e.to_string();
                    for (id, _) in chunk {
                        task.fail(Some(id), &e);
                    }
                    failed.get_or_insert(e);
                }
            }
        }
        failed.map_or(Ok(()), Err)
    }
}

impl Drop for Purge {
    fn drop(&mut self) {
        let mut gone = purging();
        for p in &self.files {
            gone.remove(p);
        }
    }
}
