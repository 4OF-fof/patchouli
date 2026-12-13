//! ライブラリのフォルダを監視し、アプリの外での変更を見つけたら突き合わせる。アプリが書いたものなら、フォルダの更新日時だけを付け直す。

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::Value;

use super::cache::{Cache, Sig};
use super::trash;
use super::{
    Changes, ID_KEY, Library, NOTE_EXT, STATE_DIR, STATE_FILE, StoredFolder, TAGS_DIR, folder,
    folder_mtime, logged, meta_path, read_json, read_state_at, read_tag_covers_at,
};
use crate::Core;
use crate::library::api::check;
use crate::session::with_session;
use crate::store;

/// 最後の変更から突き合わせるまで待つ長さ。保存や同期は、1 件を何度かに分けて書く。
const SETTLE: Duration = Duration::from_millis(400);
/// 変更が途切れなくても、ここまで待ったら突き合わせる。
const SETTLE_MAX: Duration = Duration::from_secs(10);

/// 手放すと監視をやめる。
pub struct Watch {
    _watcher: RecommendedWatcher,
}

pub fn start(core: &Core, id: u64, root: &Path) -> Option<Watch> {
    let (tx, rx) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |r: notify::Result<Event>| match r {
        Ok(e) if !matches!(e.kind, EventKind::Access(_)) => {
            let _ = tx.send(e);
        }
        Ok(_) => {}
        Err(e) => log::warn!("ライブラリの監視に失敗した: {e}"),
    })
    .inspect_err(|e| log::warn!("ライブラリを監視できない: {e}"))
    .ok()?;
    watcher
        .watch(root, RecursiveMode::Recursive)
        .inspect_err(|e| log::warn!("ライブラリを監視できない: {e}"))
        .ok()?;
    let (core, root) = (core.clone(), root.to_owned());
    std::thread::spawn(move || run(&core, id, &root, &rx));
    Some(Watch { _watcher: watcher })
}

fn run(core: &Core, id: u64, root: &Path, rx: &Receiver<Event>) {
    while let Ok(first) = rx.recv() {
        let mut events = vec![first];
        let since = Instant::now();
        while since.elapsed() < SETTLE_MAX {
            match rx.recv_timeout(SETTLE) {
                Ok(e) => events.push(e),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        // OS のごみ箱から削除済みに戻したとき
        if events
            .iter()
            .any(|e| e.paths.iter().any(|p| trash::is_entry(root, p)))
        {
            core.emit(patchouli_proto::event::TRASH_CHANGED, ());
        }
        let paths: Vec<PathBuf> = events
            .into_iter()
            .flat_map(|e| {
                // フォルダの更新日時は、中のファイルを書くたびに変わる
                let dir_touch =
                    matches!(e.kind, EventKind::Modify(k) if !matches!(k, ModifyKind::Name(_)));
                e.paths
                    .into_iter()
                    .filter(move |p| !(dir_touch && p.is_dir()))
            })
            .filter(|p| watched(root, p))
            .collect();
        let paths = lift(core, id, paths);
        if paths.is_empty() {
            continue;
        }
        if !outside(core, id, &paths) {
            restamp(core, id, &paths);
            continue;
        }
        let Ok((root, plugins, cache, thumbs)) = with_session(core.current(), |s| {
            Ok((
                s.lib.root().to_owned(),
                s.plugins.clone(),
                s.lib.cache(),
                s.thumbs.clone(),
            ))
        }) else {
            return;
        };
        check(core, id, &root, &plugins, &cache, &thumbs);
    }
}

/// アプリが書いたものだけのとき。中が変わったフォルダの更新日時を付け直し、変わったら画面に知らせる。
fn restamp(core: &Core, id: u64, paths: &[PathBuf]) {
    let folders = with_session(core.current(), |s| {
        Ok((s.id == id).then(|| s.lib.restamp(paths)).flatten())
    });
    if let Ok(Some(folders)) = folders {
        let changes = Changes {
            folders: Some(folders),
            ..Changes::default()
        };
        core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
    }
}

/// .meta なら、それが付いているもののパス。
fn owner_of(path: &Path) -> PathBuf {
    path.to_str()
        .and_then(|s| s.strip_suffix(".meta"))
        .map_or_else(|| path.to_owned(), PathBuf::from)
}

/// 突き合わせるもの。「.」で始まるもの（書きかけの一時ファイルなど）は除き、アプリの記録はライブラリの状態とタグの概要だけを見る。
fn watched(root: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else {
        return false;
    };
    let parts: Vec<&str> = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => s.to_str(),
            _ => None,
        })
        .collect();
    match parts.as_slice() {
        [STATE_DIR, STATE_FILE] => true,
        [STATE_DIR, TAGS_DIR, ..] => true,
        _ => !parts.iter().any(|p| p.starts_with('.')),
    }
}

/// アプリが書いたものと消したものだけなら、ディスクが写しと合っている。
/// ロックの外でディスクと写しを突き合わせる。
fn outside(core: &Core, id: u64, paths: &[PathBuf]) -> bool {
    let target = with_session(core.current(), |s| {
        Ok((s.id == id).then(|| (s.lib.root().to_owned(), s.lib.cache())))
    })
    .ok()
    .flatten();
    let Some((root, cache)) = target else {
        return false;
    };
    paths.iter().any(|p| !agrees_at(&root, &cache, p))
}

/// path のいまの中身が写しと合っているか。写しにもディスクにもないもの（アプリが消したもの）は合っている。
fn agrees_at(root: &Path, cache: &Cache, path: &Path) -> bool {
    if path == root.join(STATE_DIR).join(STATE_FILE) {
        let mut problems = Vec::new();
        let now = serde_json::to_value(read_state_at(root, &mut problems)).ok();
        return problems.is_empty()
            && cache
                .state()
                .is_ok_and(|was| serde_json::to_value(was).ok() == now);
    }
    if path.starts_with(root.join(STATE_DIR).join(TAGS_DIR)) {
        let mut problems = Vec::new();
        let now = read_tag_covers_at(root, &mut problems);
        return problems.is_empty() && cache.tag_covers().is_ok_and(|was| was == now);
    }
    let file = owner_of(path);
    let note = file
        .extension()
        .is_some_and(|x| x.eq_ignore_ascii_case(NOTE_EXT));
    match (cache.row(&file), cache.folder_at(&file)) {
        (Ok(Some(r)), _) => r.sig == Sig::of(&file, note),
        (Ok(None), Ok(Some(f))) => folder_agrees(&f),
        (Ok(None), Ok(None)) => !store::exists(path) && !store::exists(&file),
        _ => false,
    }
}

impl Library {
    /// paths のあるフォルダと、その上のフォルダの更新日時を読み直したときと同じ値にする。変わったら写しに書き、すべてのフォルダを返す。
    fn restamp(&self, paths: &[PathBuf]) -> Option<Vec<StoredFolder>> {
        let mut dirs = HashSet::new();
        for p in paths {
            dirs.insert(owner_of(p));
            dirs.extend(p.ancestors().skip(1).map(Path::to_owned));
        }
        let mut folders = self
            .cache
            .folders()
            .inspect_err(|e| log::warn!("{e}"))
            .ok()?;
        let mut changed = false;
        for f in folders.iter_mut().filter(|f| dirs.contains(&f.dir)) {
            let latest = match self.cache.latest_under(&f.dir) {
                Ok(t) => t,
                Err(e) => {
                    log::warn!("{e}");
                    continue;
                }
            };
            let mtime = folder_mtime(&f.dir, latest);
            if mtime != f.mtime {
                f.mtime = mtime;
                logged(self.cache.put_folder(f));
                changed = true;
            }
        }
        changed.then_some(folders)
    }
}

/// フォルダがあり、.meta の ID と種類が写しと同じか。照合用の値と更新日時はアプリが裏で書き直すため、ID と種類だけを比べる。
fn folder_agrees(f: &StoredFolder) -> bool {
    store::is_dir(&f.dir)
        && read_json(&meta_path(&f.dir))
            .ok()
            .flatten()
            .is_some_and(|m| {
                m.get(ID_KEY).and_then(Value::as_str) == Some(f.id.as_str())
                    && folder::kind_of(&m) == f.kind.as_deref()
                    && folder::closed_kind(&m).is_none()
            })
}

/// 1 つの素材の形のフォルダの中のパスを、そのフォルダのパスにする。
fn lift(core: &Core, id: u64, paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let dirs: HashSet<PathBuf> = with_session(core.current(), |s| {
        Ok(if s.id == id {
            s.lib.unit_dirs()
        } else {
            Vec::new()
        })
    })
    .unwrap_or_default()
    .into_iter()
    .collect();
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .map(
            |p| match p.ancestors().skip(1).find(|d| dirs.contains(*d)) {
                Some(d) => d.to_owned(),
                None => p,
            },
        )
        .filter(|p| seen.insert(p.clone()))
        .collect()
}
