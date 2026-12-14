//! ライブラリの ID と名前。CLI や外部アプリは、これでライブラリを指定する。
//! 秘匿ライブラリでは、鍵がなくても読めるよう、暗号化しない見出しに書く。

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value, json};

use super::{STATE_DIR, STATE_FILE, name_of, new_id, read_json, write_json};
use crate::store::seal;

const ID: &str = "id";
const NAME: &str = "name";
const FORMAT_KEY: &str = "format";

/// ライブラリの形式の版。中の形を変えたら上げる。古い形のライブラリは移行ツールが変換する。
pub const FORMAT: u64 = 1;

/// 形式の版が違えば開かない。
pub fn check_format(root: &Path) -> Result<(), String> {
    let format = if seal::is_secret(root) {
        seal::header(root)?.map(|h| h.format)
    } else {
        read_json(&path(root))?.and_then(|m| m.get(FORMAT_KEY).and_then(Value::as_u64))
    };
    match format {
        Some(FORMAT) => Ok(()),
        Some(f) if f > FORMAT => Err(format!(
            "{}: 新しい版のアプリで作られたライブラリのため開けません",
            root.display()
        )),
        _ => Err(format!(
            "{}: 古い形式のライブラリのため開けません。移行ツール（patchouli-migrate）で変換してください",
            root.display()
        )),
    }
}

/// 空のフォルダにライブラリを作る。
pub fn create(root: &Path, name: &str) -> Result<Identity, String> {
    let made = Identity {
        id: new_id(),
        name: name.to_owned(),
    };
    update(root, |m| {
        m.insert(ID.into(), json!(made.id));
        m.insert(NAME.into(), json!(made.name));
        m.insert(FORMAT_KEY.into(), json!(FORMAT));
    })?;
    Ok(made)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Identity {
    pub id: String,
    pub name: String,
}

fn path(root: &Path) -> PathBuf {
    root.join(STATE_DIR).join(STATE_FILE)
}

fn text(m: &Map<String, Value>, key: &str) -> Option<String> {
    m.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// 書いてある ID と名前。ID がなければ None。名前がなければフォルダ名にする。
pub fn read(root: &Path) -> Option<Identity> {
    if seal::is_secret(root) {
        let h = seal::header(root).ok().flatten()?;
        return Some(Identity {
            id: h.id,
            name: h.name,
        });
    }
    let m = read_json(&path(root)).ok().flatten()?;
    Some(Identity {
        id: text(&m, ID)?,
        name: text(&m, NAME).unwrap_or_else(|| name_of(root)),
    })
}

fn update(root: &Path, f: impl FnOnce(&mut Map<String, Value>)) -> Result<(), String> {
    let dir = root.join(STATE_DIR);
    crate::store::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let p = path(root);
    let mut m = read_json(&p)
        .map_err(|e| format!("{}: {e}", p.display()))?
        .unwrap_or_default();
    f(&mut m);
    write_json(&p, &m)
}

/// ID と名前を返す。まだなければ書く。名前の既定はフォルダ名。
pub fn ensure(root: &Path) -> Result<Identity, String> {
    if seal::is_secret(root) {
        return read(root).ok_or_else(|| "秘匿ライブラリのヘッダーを読み込めません".into());
    }
    let m = read_json(&path(root))?.unwrap_or_default();
    if let (Some(id), Some(name)) = (text(&m, ID), text(&m, NAME)) {
        return Ok(Identity { id, name });
    }
    let made = Identity {
        id: text(&m, ID).unwrap_or_else(new_id),
        name: text(&m, NAME).unwrap_or_else(|| name_of(root)),
    };
    update(root, |m| {
        m.insert(ID.into(), json!(made.id));
        m.insert(NAME.into(), json!(made.name));
    })?;
    Ok(made)
}

pub fn rename(root: &Path, name: &str) -> Result<Identity, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("ライブラリ名を入力してください".into());
    }
    if seal::is_secret(root) {
        let h = seal::rename(root, name)?;
        return Ok(Identity {
            id: h.id,
            name: h.name,
        });
    }
    let mut now = ensure(root)?;
    update(root, |m| {
        m.insert(NAME.into(), json!(name));
    })?;
    now.name = name.to_owned();
    Ok(now)
}
