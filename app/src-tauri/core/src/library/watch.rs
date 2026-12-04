//! ライブラリのフォルダを監視し、アプリの外での変更を見つけたら突き合わせる。

use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::Duration;

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use super::cache::Sig;
use super::trash;
use super::{NOTE_EXT, STATE_DIR, STATE_FILE, TAGS_DIR};
use crate::Core;
use crate::library::api::check;
use crate::session::with_session;

/// 最後の変更から突き合わせるまで待つ長さ。保存や同期は、1 件を何度かに分けて書く。
const SETTLE: Duration = Duration::from_millis(400);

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
        loop {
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
            core.emit("trash-changed", ());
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
        if !paths.is_empty() && outside(core, id, &paths) {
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

/// アプリが書いたものだけなら、写しの更新日時がファイルと合っている。
fn outside(core: &Core, id: u64, paths: &[PathBuf]) -> bool {
    with_session(core.current(), |s| {
        if s.id != id {
            return Ok(false);
        }
        let cache = s.lib.cache();
        Ok(paths.iter().any(|p| {
            let file = p
                .to_str()
                .and_then(|s| s.strip_suffix(".meta"))
                .map_or_else(|| p.clone(), PathBuf::from);
            let note = file
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case(NOTE_EXT));
            !matches!(cache.row(&file), Ok(Some(r)) if r.sig == Sig::of(&file, note))
        }))
    })
    .unwrap_or(false)
}

/// 1 つの素材の形のフォルダの中のパスを、そのフォルダのパスにする。
fn lift(core: &Core, id: u64, paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let dirs = with_session(core.current(), |s| {
        Ok(if s.id == id {
            s.lib.unit_dirs()
        } else {
            Vec::new()
        })
    })
    .unwrap_or_default();
    if dirs.is_empty() {
        return paths;
    }
    let mut out: Vec<PathBuf> = Vec::new();
    for p in paths {
        let p = match dirs.iter().find(|d| p != **d && p.starts_with(d)) {
            Some(d) => d.clone(),
            None => p,
        };
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out
}
