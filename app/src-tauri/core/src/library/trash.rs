//! 削除済み。削除した項目を 1 件ずつ `.patchouli/trash/<名前>/` に移しておき、元のフォルダに戻すか、
//! 完全に削除するときにフォルダごと OS のごみ箱へ移す。OS のごみ箱から戻せば、削除済みにも戻る。
//! 秘匿ライブラリでは OS のごみ箱へ移さず、直接消す（store::trash）。

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    Library, Place, STATE_DIR, StoredItem, check_name, folder, free_path, logged, meta_path,
    numbered, read_json, write_file,
};
use crate::background::{Kind, Policy, Scene};
use crate::store;
use crate::thumb::custom;

const DIR: &str = "trash";
/// 削除したときの情報。
const RECORD: &str = ".trash.json";
/// 利用者が設定したサムネイルを移しておく場所。
const CUSTOM: &str = ".thumbnails";
/// 一覧に出すために写した、削除したときのサムネイル。
const THUMB: &str = ".thumb.png";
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

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    /// file は中のファイルの名前
    item: StoredItem,
    /// 元のフォルダ。ライブラリからの場所を「/」でつなぐ。直下なら空
    place: String,
    /// 削除した日時（ミリ秒）
    at: f64,
}

/// 削除した 1 件の結果。key は戻すときの key。
#[derive(Serialize)]
#[serde(untagged)]
pub enum Deleted {
    Moved { id: String, key: String },
    Failed { id: String, error: String },
}

/// 削除済みの 1 件。key は削除済みの中のフォルダの名前。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trashed {
    pub key: String,
    /// file は削除済みの中の場所、thumb は削除したときのサムネイルの写し
    pub item: StoredItem,
    pub place: String,
    pub at: f64,
}

fn dir_of(root: &Path) -> PathBuf {
    root.join(STATE_DIR).join(DIR)
}

/// 削除済みの 1 件のフォルダそのものか。完全に削除している途中のものは除く。
pub fn is_entry(root: &Path, path: &Path) -> bool {
    path.parent() == Some(dir_of(root).as_path()) && !purging().contains(path)
}

fn place_of(root: &Path, path: &Path) -> String {
    let rel = path
        .parent()
        .and_then(|p| p.strip_prefix(root).ok())
        .unwrap_or(Path::new(""));
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn read_record(dir: &Path) -> Result<Record, String> {
    let path = dir.join(RECORD);
    let m = read_json(&path)?.ok_or_else(|| format!("{} が見つかりません", path.display()))?;
    serde_json::from_value(Value::Object(m)).map_err(|e| format!("{}: {e}", path.display()))
}

/// 順に移す。途中で失敗したら、移したものを戻す。
fn move_all(moves: &[(PathBuf, PathBuf)]) -> Result<(), String> {
    for (i, (from, to)) in moves.iter().enumerate() {
        if let Err(e) = store::rename(from, to) {
            for (f, t) in moves[..i].iter().rev() {
                let _ = store::rename(t, f);
            }
            return Err(format!("{}: {e}", from.display()));
        }
    }
    Ok(())
}

fn err(path: &Path) -> impl Fn(std::io::Error) -> String + '_ {
    move |e| format!("{}: {e}", path.display())
}

/// root のライブラリの削除済みを、削除した日時の新しい順に返す。読めないものは除く。
/// 読んでいるあいだほかの操作を止めないよう、開いている Library を借りずに読む。
pub fn list(root: &Path) -> Result<Vec<Trashed>, String> {
    let base = dir_of(root);
    let mut rd = match store::read_dir(&base) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("{}: {e}", base.display())),
    };
    {
        let gone = purging();
        rd.retain(|e| !gone.contains(&e.path));
    }
    let mut list: Vec<Trashed> = rd
        .into_iter()
        .filter(|e| e.is_dir())
        .filter_map(|e| {
            let key = e.name.to_str()?.to_owned();
            let mut r = read_record(&e.path)
                .inspect_err(|e| log::warn!("{e}"))
                .ok()?;
            r.item.file = e.path.join(&r.item.file);
            let thumb = e.path.join(THUMB);
            r.item.thumb = store::exists(&thumb).then_some(thumb);
            Some(Trashed {
                key,
                item: r.item,
                place: r.place,
                at: r.at,
            })
        })
        .collect();
    list.sort_by(|a, b| b.at.total_cmp(&a.at));
    Ok(list)
}

impl Library {
    /// ファイルとメタ情報と利用者のサムネイルを削除済みに移し、ライブラリから外す。ids の順に結果を返す。
    /// キャッシュはまとめて書く。
    pub fn delete_items(&mut self, ids: &[String]) -> Vec<Deleted> {
        let mut gone = Vec::new();
        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            let id = id.clone();
            out.push(match self.move_to_trash(&id) {
                Ok((key, path)) => {
                    gone.push(path);
                    Deleted::Moved { id, key }
                }
                Err(error) => Deleted::Failed { id, error },
            });
        }
        self.reprint(gone.iter().filter_map(|p| p.parent().map(Path::to_owned)));
        logged(self.cache.update(&[], &gone));
        out
    }

    /// 削除済みに移し、戻すときの key と元の場所を返す。キャッシュは書かない。
    /// 戻したときに同じ ID で読めるよう、ID をメタ情報に書いてから移す。
    fn move_to_trash(&mut self, id: &str) -> Result<(String, PathBuf), String> {
        self.ensure_saved(id)?;
        let e = self.entry(id)?;
        let (path, note) = (e.path.clone(), e.note);
        let row = self.row_of(&path)?;
        let name = path
            .file_name()
            .ok_or_else(|| format!("{} の名前を取得できません", path.display()))?
            .to_owned();
        let base = dir_of(&self.root);
        let key = numbered(&name.to_string_lossy(), |n| {
            let p = base.join(n);
            store::exists(&p) || purging().contains(&p)
        });
        let dir = base.join(&key);
        store::create_dir_all(&dir).map_err(err(&dir))?;
        let r = self.fill_trash(&dir, &path, note, &name, row.item);
        if let Err(e) = r {
            logged(store::remove_dir_all(&dir).map_err(err(&dir)));
            return Err(e);
        }
        self.entries.remove(id);
        if self.owners.get(id) == Some(&path) {
            self.owners.remove(id);
        }
        Ok((key, path))
    }

    fn fill_trash(
        &mut self,
        dir: &Path,
        path: &Path,
        note: bool,
        name: &OsStr,
        mut item: StoredItem,
    ) -> Result<(), String> {
        if let Some(t) = &item.thumb
            && let Err(e) = store::copy(t, &dir.join(THUMB))
        {
            log::warn!("{}: {e}", t.display());
        }
        let inner = dir.join(name);
        let mut moves = vec![(path.to_owned(), inner.clone())];
        let meta = meta_path(path);
        if !note && store::exists(&meta) {
            moves.push((meta, meta_path(&inner)));
        }
        let customs = custom::files_of(&self.root, &item.id);
        if !customs.is_empty() {
            let to = dir.join(CUSTOM);
            store::create_dir_all(&to).map_err(err(&to))?;
            for f in customs {
                let named = to.join(f.file_name().unwrap_or_default());
                moves.push((f, named));
            }
        }
        item.file = PathBuf::from(name);
        (item.thumb, item.custom_thumb, item.standard_thumb) = (None, None, None);
        let record = Record {
            item,
            place: place_of(&self.root, path),
            at: folder::millis(SystemTime::now()),
        };
        let text = serde_json::to_string_pretty(&record).map_err(|e| e.to_string())? + "\n";
        write_file(&dir.join(RECORD), text)?;
        move_all(&moves)?;
        for (from, _) in &moves {
            self.mark(from);
        }
        Ok(())
    }

    /// 削除済みから元のフォルダに戻す。元のフォルダがなければライブラリの直下に戻し、同じ名前があれば番号を付ける。
    pub fn restore(&mut self, key: &str) -> Result<StoredItem, String> {
        check_name(key)?;
        let dir = dir_of(&self.root).join(key);
        if purging().contains(&dir) {
            return Err(format!("{} が見つかりません", dir.display()));
        }
        let r = read_record(&dir)?;
        let name = r
            .item
            .file
            .file_name()
            .ok_or_else(|| format!("{} の名前を取得できません", dir.display()))?;
        let src = dir.join(name);
        if !store::exists(&src) {
            return Err(format!("{} が見つかりません", src.display()));
        }
        let is_dir = store::is_dir(&src);
        let at = Place {
            folder: r.item.folder.clone(),
        };
        let (parent, folder_id) = self
            .place_dir(&at)
            .unwrap_or_else(|_| (self.root.clone(), None));
        let to = free_path(&parent, name, is_dir);
        let mut moves = vec![(src.clone(), to.clone())];
        let meta = meta_path(&src);
        if store::exists(&meta) {
            moves.push((meta, meta_path(&to)));
        }
        for p in custom::places(&self.root, &r.item.id)? {
            let from = dir.join(CUSTOM).join(p.file_name().unwrap_or_default());
            if store::exists(&from) {
                if let Some(d) = p.parent() {
                    store::create_dir_all(d).map_err(err(d))?;
                }
                moves.push((from, p));
            }
        }
        move_all(&moves)?;
        for (_, to) in &moves {
            self.mark(to);
        }
        let kind = if is_dir {
            read_json(&meta_path(&to))?
                .as_ref()
                .and_then(folder::closed_kind)
                .map(str::to_owned)
        } else {
            None
        };
        let mut problems = Vec::new();
        let row = self
            .read_item(
                &to,
                folder_id.as_deref(),
                None,
                None,
                kind.as_deref(),
                &mut problems,
            )
            .ok_or_else(|| problems.join("\n"))?;
        logged(self.cache.update(std::slice::from_ref(&row), &[]));
        self.reprint([parent]);
        logged(store::remove_dir_all(&dir).map_err(err(&dir)));
        Ok(row.item)
    }

    /// 完全に削除するものを削除済みの一覧から外す。keys が None ならすべて外す。OS のごみ箱へは、返したものの run で移す。
    pub fn start_purge(&self, keys: Option<&[String]>) -> Result<Purge, String> {
        let base = dir_of(&self.root);
        let mut paths: Vec<PathBuf> = match keys {
            Some(keys) => {
                for k in keys {
                    check_name(k)?;
                }
                let all = keys.iter().map(|k| base.join(k));
                all.filter(|p| store::exists(p)).collect()
            }
            None => match store::read_dir(&base) {
                Ok(rd) => rd.into_iter().map(|e| e.path).collect(),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
                Err(e) => return Err(format!("{}: {e}", base.display())),
            },
        };
        let mut gone = purging();
        paths.retain(|p| gone.insert(p.clone()));
        Ok(Purge { base, paths })
    }
}

/// 完全に削除するもの。手放すと、移せずに残ったものが削除済みの一覧に戻る。
pub struct Purge {
    base: PathBuf,
    paths: Vec<PathBuf>,
}

impl Purge {
    /// OS のごみ箱へ移す。数が多いと長くかかるので、開いている Library を借りずに呼ぶ。
    /// 移せないものがあれば、ほかを移してから失敗にする。
    pub fn run(self) -> Result<(), String> {
        let mut failed = None;
        for paths in self.paths.chunks(PURGE_STEP) {
            if QUIT.load(Ordering::Relaxed) {
                break;
            }
            if let Err(e) = store::trash(paths) {
                failed.get_or_insert(e);
            }
        }
        failed.map_or(Ok(()), |e| Err(err(&self.base)(e)))
    }
}

impl Drop for Purge {
    fn drop(&mut self) {
        let mut gone = purging();
        for p in &self.paths {
            gone.remove(p);
        }
    }
}
