//! ライブラリのフォルダ。印のないフォルダ・プロジェクト・拡張フォルダをまとめて扱う。
//! 拡張フォルダは、.meta の種類がプロジェクト以外のもの。中を素材として扱う種類はフォルダとして読み、
//! ほかは 1 つの素材として読む。どちらも、中を素材として扱うフォルダの中ならどこにでも置ける。

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::{ID_KEY, PRINT_KEY, PROJECT_TYPE, TYPE_KEY, check_name};
use crate::store::{self, Meta};

/// 中のファイルを素材として扱う印。作るときにプラグインの宣言を見て書く。
pub const ASSETS_KEY: &str = "patchouli-assets";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredFolder {
    pub id: String,
    pub name: String,
    /// 印のないフォルダは None、プロジェクトは project、拡張フォルダは <プラグイン ID>/<名前>
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub parent: Option<String>,
    pub dir: PathBuf,
    pub mtime: f64,
    /// プロジェクトの概要のカード
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub card: Value,
}

impl StoredFolder {
    pub fn is_project(&self) -> bool {
        self.kind.as_deref() == Some(PROJECT_TYPE)
    }

    /// 拡張フォルダの種類。
    pub fn extension(&self) -> Option<&str> {
        self.kind.as_deref().filter(|k| is_kind(k))
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderFile {
    /// フォルダからのパス。/ でつなぐ
    pub path: String,
    pub size: u64,
    pub mtime: f64,
}

pub fn is_kind(t: &str) -> bool {
    !t.is_empty() && t != PROJECT_TYPE
}

/// 項目の ext が、1 つの素材の形のフォルダの種類か。
pub fn is_item(ext: &str) -> bool {
    ext.contains('/')
}

pub fn kind_of(m: &Map<String, Value>) -> Option<&str> {
    m.get(TYPE_KEY)?.as_str().filter(|t| is_kind(t))
}

/// プロジェクトと拡張フォルダの種類。
pub fn type_of(m: &Map<String, Value>) -> Option<&str> {
    m.get(TYPE_KEY)?.as_str().filter(|t| !t.is_empty())
}

pub fn holds_assets(m: &Map<String, Value>) -> bool {
    m.get(ASSETS_KEY) == Some(&Value::Bool(true))
}

/// 1 つの素材として読む拡張フォルダの種類。
pub fn closed_kind(m: &Map<String, Value>) -> Option<&str> {
    kind_of(m).filter(|_| !holds_assets(m))
}

pub fn millis(t: SystemTime) -> f64 {
    t.duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

/// 中のものをすべてたどる。rel はフォルダからのパス。リンクのフォルダはたどらない。
fn walk(dir: &Path, prefix: &str, f: &mut impl FnMut(String, &Meta)) {
    for e in store::read_dir(dir).unwrap_or_default() {
        let name = e.name.to_string_lossy();
        let rel = if prefix.is_empty() {
            name.into_owned()
        } else {
            format!("{prefix}/{name}")
        };
        let link = e.meta.as_ref().is_none_or(Meta::is_symlink);
        let meta = match e.meta {
            Some(m) if !link => Some(m),
            _ => store::metadata(&e.path).ok(),
        };
        let Some(meta) = meta else { continue };
        let into = meta.is_dir() && !link;
        f(rel.clone(), &meta);
        if into {
            walk(&e.path, &rel, f);
        }
    }
}

/// 中のファイルをすべて、パスの順に並べる。
pub fn files(dir: &Path) -> Vec<FolderFile> {
    let mut out = Vec::new();
    walk(dir, "", &mut |path, m| {
        if !m.is_dir() {
            out.push(FolderFile {
                path,
                size: m.len(),
                mtime: m.modified().map_or(0.0, millis),
            });
        }
    });
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

/// フォルダと中のもののうち最新の更新日時と、中のファイルの合計の大きさ。
pub fn stamp(dir: &Path) -> (SystemTime, u64) {
    let mut latest = store::metadata(dir)
        .and_then(|m| m.modified())
        .unwrap_or(UNIX_EPOCH);
    let mut size = 0;
    walk(dir, "", &mut |_, m| {
        if let Ok(t) = m.modified() {
            latest = latest.max(t);
        }
        if !m.is_dir() {
            size += m.len();
        }
    });
    (latest, size)
}

/// 中のファイルのパスと大きさから作る照合用の値。外で名前を変えたものを見分けるのに使う。
pub fn print(files: &[FolderFile]) -> String {
    let mut h = Sha256::new();
    for f in files {
        h.update(f.path.as_bytes());
        h.update(b"\t");
        h.update(f.size.to_string().as_bytes());
        h.update(b"\n");
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// 新しく作った空の 1 つの素材の形のフォルダの .meta。
pub fn new_meta(id: &str, kind: &str) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert(ID_KEY.into(), json!(id));
    m.insert(TYPE_KEY.into(), json!(kind));
    m.insert(PRINT_KEY.into(), json!(print(&[])));
    m
}

/// 中のパス（/ 区切り）を、フォルダの中のパスにする。
pub fn inner(dir: &Path, path: &str) -> Result<PathBuf, String> {
    let mut p = dir.to_owned();
    for part in path.split('/') {
        check_name(part).map_err(|_| format!("パス「{path}」は使えません"))?;
        p.push(part);
    }
    Ok(p)
}

pub fn read_file(dir: &Path, path: &str) -> Result<Vec<u8>, String> {
    let p = inner(dir, path)?;
    store::read(&p).map_err(|e| format!("{path}: {e}"))
}

/// 一時ファイルに書いてから置き換える。途中のフォルダはなければ作る。
pub fn write_file(dir: &Path, path: &str, data: &[u8]) -> Result<(), String> {
    let p = inner(dir, path)?;
    if let Some(parent) = p.parent() {
        store::create_dir_all(parent).map_err(|e| format!("{path}: {e}"))?;
    }
    store::replace(&p, data).map_err(|e| format!("{path}: {e}"))
}

pub fn remove_file(dir: &Path, path: &str) -> Result<(), String> {
    let p = inner(dir, path)?;
    let r = if store::is_dir(&p) {
        store::remove_dir_all(&p)
    } else {
        store::remove_file(&p)
    };
    r.map_err(|e| format!("{path}: {e}"))
}
