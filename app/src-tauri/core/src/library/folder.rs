//! ライブラリのフォルダ。印のないフォルダ・プロジェクト・拡張フォルダをまとめて扱う。
//! 拡張フォルダは、.meta の種類がプロジェクト以外のもの。種類の付いたフォルダも、中を素材として扱うフォルダの中ならどこにでも置ける。中を素材として読まないものは、その種類のプラグインだけが中を読み書きする。
//! 作るときに印を書いたものは、中のファイルを素材として読む。

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::{
    ID_KEY, PRINT_KEY, PROJECT_TYPE, TYPE_KEY, check_name, mtime_of, name_of, new_id, write_json,
};
use crate::store::{self, Meta};

/// プラグインが決めるカードの表紙。.meta に書く。
pub const COVER_KEY: &str = "patchouli-cover";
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
    /// 中のファイルを素材として扱う
    pub assets: bool,
    /// プロジェクトの概要のカード
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub card: Value,
    /// 拡張フォルダのカードの表紙
    #[serde(default)]
    pub cover: FolderCover,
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

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FolderCover {
    /// 中の画像のパス。/ で区切る
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    /// カードに出す説明 1 行
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl FolderCover {
    pub(super) fn of(m: &Map<String, Value>) -> FolderCover {
        m.get(COVER_KEY)
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default()
    }

    fn is_empty(&self) -> bool {
        self.image.is_none() && self.text.is_none()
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

/// 中を素材として読まない拡張フォルダの種類。
pub fn closed_kind(m: &Map<String, Value>) -> Option<&str> {
    kind_of(m).filter(|_| !holds_assets(m))
}

fn millis(m: &Meta) -> f64 {
    m.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_millis() as f64)
}

/// 中のファイルをすべて、パスの順に並べる。リンクのフォルダはたどらない。
pub fn files(dir: &Path) -> Vec<FolderFile> {
    let mut out = Vec::new();
    walk(dir, "", &mut out);
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

fn walk(dir: &Path, prefix: &str, out: &mut Vec<FolderFile>) {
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
        if meta.is_dir() {
            if !link {
                walk(&e.path, &rel, out);
            }
            continue;
        }
        out.push(FolderFile {
            path: rel,
            size: meta.len(),
            mtime: millis(&meta),
        });
    }
}

/// 中のファイルのパスと大きさから作る照合用の値。外で名前を変えた拡張フォルダを見分けるのに使う。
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

/// 拡張フォルダを読む。ID がないものと taken の ID には新しい ID を書き、照合用の値が変わっていれば書き直す。
pub fn read(
    dir: &Path,
    meta: &Path,
    mut m: Map<String, Value>,
    kind: String,
    parent: Option<&str>,
    taken: impl Fn(&str) -> bool,
    problems: &mut Vec<String>,
) -> StoredFolder {
    let id = m
        .get(ID_KEY)
        .and_then(Value::as_str)
        .filter(|id| check_name(id).is_ok() && !taken(id))
        .map(str::to_owned)
        .unwrap_or_else(|| {
            let id = new_id();
            m.insert(ID_KEY.into(), json!(id));
            id
        });
    let files = files(dir);
    let print = json!(print(&files));
    if m.get(PRINT_KEY) != Some(&print) || !store::exists(meta) {
        m.insert(PRINT_KEY.into(), print);
        if let Err(e) = write_json(meta, &m) {
            problems.push(format!("{}: {e}", meta.display()));
        }
    }
    StoredFolder {
        id,
        name: name_of(dir),
        kind: Some(kind),
        parent: parent.map(str::to_owned),
        dir: dir.to_owned(),
        mtime: latest(dir, meta, &files),
        assets: false,
        card: Value::Null,
        cover: FolderCover::of(&m),
    }
}

/// 表紙を .meta に書く。空なら消す。
pub fn put_cover(meta: &Path, cover: &FolderCover) -> Result<(), String> {
    let mut m = super::read_json(meta)?.unwrap_or_default();
    if cover.is_empty() {
        m.remove(COVER_KEY);
    } else {
        m.insert(
            COVER_KEY.into(),
            serde_json::to_value(cover).map_err(|e| e.to_string())?,
        );
    }
    write_json(meta, &m)
}

fn latest(dir: &Path, meta: &Path, files: &[FolderFile]) -> f64 {
    files
        .iter()
        .map(|f| f.mtime)
        .fold(mtime_of(dir).max(mtime_of(meta)), f64::max)
}

/// 新しく作った空の拡張フォルダの .meta。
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

/// 中が外で変わったときに、.meta は書かずに更新日時だけを読み直す。
pub fn touched(f: &StoredFolder) -> StoredFolder {
    let meta = super::meta_path(&f.dir);
    StoredFolder {
        mtime: latest(&f.dir, &meta, &files(&f.dir)),
        ..f.clone()
    }
}

/// 表紙を変えたあとの、写しの値。
pub fn covered(f: &StoredFolder, cover: FolderCover) -> StoredFolder {
    let meta = super::meta_path(&f.dir);
    StoredFolder {
        cover,
        mtime: f.mtime.max(mtime_of(&meta)),
        ..f.clone()
    }
}
