//! アプリがライブラリに置く、素材ではないデータ。`.patchouli/apps/<アプリ>/` に置き、置いたアプリだけが読み書きする。
//! 分け方と形式はアプリが決め、コアは中身を見ない。項目ではないので、一覧にも検索にも出ない。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use base64::Engine;
use serde_json::{Value, json};

use crate::Core;
use crate::library::{STATE_DIR, bad_chars, folder};
use crate::ops::{Caller, base64_of, opt_text, text};
use crate::session;
use crate::store;

const APPS_DIR: &str = "apps";

type Stamp = Option<(SystemTime, u64)>;

/// コアが最後に書いたときの更新日時と大きさ。消したものは None。監視で、コアの外での変更と見分ける。
static WRITTEN: LazyLock<Mutex<HashMap<PathBuf, Stamp>>> = LazyLock::new(Mutex::default);

fn written() -> MutexGuard<'static, HashMap<PathBuf, Stamp>> {
    WRITTEN.lock().unwrap_or_else(PoisonError::into_inner)
}

fn stamp(path: &Path) -> Stamp {
    let m = store::metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

pub fn apps_dir(root: &Path) -> PathBuf {
    root.join(STATE_DIR).join(APPS_DIR)
}

/// 名前空間のフォルダの名前。フォルダの名前に使えない文字は %XX にする。
pub fn folder_name(space: &str) -> String {
    let last = space.chars().count().saturating_sub(1);
    let mut out = String::new();
    for (i, c) in space.chars().enumerate() {
        let edge = i == 0 && c == '.' || i == last && matches!(c, '.' | ' ');
        let one = c.to_string();
        if c == '%' || edge || bad_chars(&one) {
            for b in one.bytes() {
                out.push_str(&format!("%{b:02X}"));
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn dir_of(core: &Core, space: &str) -> Result<PathBuf, String> {
    Ok(apps_dir(&session::root_of(core.current())?).join(folder_name(space)))
}

/// 中身を読む口で渡すファイルの場所。
pub fn content_path(core: &Core, lib: &str, space: &str, path: &str) -> Result<PathBuf, String> {
    let at = core
        .opened(lib)
        .ok_or_else(|| format!("ID「{lib}」のライブラリは開かれていません"))?;
    folder::inner(&dir_of(&at, space)?, path)
}

/// data.* の操作。core は 1 つのライブラリに絞ったもの。
pub fn call(core: &Core, by: Caller, method: &str, p: &Value) -> Result<Value, String> {
    let dir = dir_of(core, by.space)?;
    match method {
        "data.list" => {
            let mut files = folder::files(&dir);
            files.retain(|f| !f.path.split('/').any(|x| x.starts_with('.')));
            Ok(json!({ "files": files }))
        }
        "data.read" => {
            let data = folder::read_file(&dir, &text(p, "path")?)?;
            Ok(json!({ "data": base64::engine::general_purpose::STANDARD.encode(data) }))
        }
        "data.write" => {
            let path = text(p, "path")?;
            let data = match opt_text(p, "text") {
                Some(t) => t.into_bytes(),
                None => base64_of(p)?,
            };
            folder::write_file(&dir, &path, &data)?;
            let file = folder::inner(&dir, &path)?;
            let now = stamp(&file);
            written().insert(file, now);
            tell(core, &folder_name(by.space), Some(by.conn), &[path]);
            Ok(Value::Null)
        }
        "data.remove" => {
            let path = text(p, "path")?;
            let target = folder::inner(&dir, &path)?;
            if !store::exists(&target) {
                return Ok(Value::Null);
            }
            let mut gone = vec![target.clone()];
            if store::is_dir(&target) {
                gone.extend(
                    folder::files(&target)
                        .iter()
                        .map(|f| target.join(f.path.replace('/', std::path::MAIN_SEPARATOR_STR))),
                );
            }
            folder::remove_file(&dir, &path)?;
            written().extend(gone.into_iter().map(|p| (p, None)));
            tell(core, &folder_name(by.space), Some(by.conn), &[path]);
            Ok(Value::Null)
        }
        _ => Err(format!("操作「{method}」は存在しません")),
    }
}

/// 同じアプリの接続に知らせる。app は届け先を決めるためのもので、配るときに取り除く。
fn tell(core: &Core, app: &str, from: Option<u64>, paths: &[String]) {
    core.emit(
        patchouli_proto::event::DATA_CHANGED,
        json!({ "app": app, "from": from, "paths": paths }),
    );
}

/// 監視で見つけた apps_dir の中の変更のうち、コアの外でのものを知らせる。
pub fn noticed(core: &Core, root: &Path, paths: &[PathBuf]) {
    let apps = apps_dir(root);
    let mut found: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for p in paths {
        let Ok(rel) = p.strip_prefix(&apps) else {
            continue;
        };
        let mut parts = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned());
        let Some(app) = parts.next() else { continue };
        let inner: Vec<String> = parts.collect();
        if inner.is_empty() || inner.iter().any(|x| x.starts_with('.')) || store::is_dir(p) {
            continue;
        }
        let now = stamp(p);
        if written().get(p).is_some_and(|w| *w == now) {
            continue;
        }
        found.entry(app).or_default().insert(inner.join("/"));
    }
    for (app, paths) in found {
        tell(core, &app, None, &paths.into_iter().collect::<Vec<_>>());
    }
}
