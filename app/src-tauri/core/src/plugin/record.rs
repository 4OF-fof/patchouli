use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::library::{read_json, write_json};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Local(PathBuf),
    /// GitHub のリポジトリ（owner/name）。リリースに付いた zip を入れる。
    Github(String),
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    /// GitHub から入れたときの、リリースのタグ。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub disabled: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub prerelease: bool,
    /// 初めて入れた時刻（ミリ秒）。更新しても変えない。
    #[serde(default, skip_serializing_if = "is_zero")]
    pub installed: u64,
}

fn is_false(b: &bool) -> bool {
    !*b
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// type の名前 → handles の値 → 利用者が選んだプラグインの ID。
pub type Choices = BTreeMap<String, BTreeMap<String, String>>;

#[derive(Debug, Clone, Default)]
pub struct Record {
    pub plugins: BTreeMap<String, Entry>,
    pub dev: BTreeSet<String>,
    pub choices: Choices,
}

const KEY: &str = "plugins";
const DEV_KEY: &str = "devPlugins";
const CHOICES_KEY: &str = "pluginChoices";

pub fn path(root: &Path) -> PathBuf {
    root.join(".patchouli").join("library.json")
}

impl Record {
    pub fn read(path: &Path) -> Result<Record, String> {
        let mut m = read_json(path)?.unwrap_or_default();
        let plugins = match m.remove(KEY) {
            Some(v) => serde_json::from_value(v).map_err(|e| format!("{}: {e}", path.display()))?,
            None => BTreeMap::new(),
        };
        let dev = match m.remove(DEV_KEY) {
            Some(v) => serde_json::from_value(v).map_err(|e| format!("{}: {e}", path.display()))?,
            None => BTreeSet::new(),
        };
        let choices = match m.remove(CHOICES_KEY) {
            Some(v) => serde_json::from_value(v).map_err(|e| format!("{}: {e}", path.display()))?,
            None => Choices::new(),
        };
        Ok(Record {
            plugins,
            dev,
            choices,
        })
    }

    /// library.json の plugins・devPlugins・pluginChoices だけを書き換える。ほかのもの（ピン留めなど）は残す。
    pub fn write(&self, path: &Path) -> Result<(), String> {
        if let Some(d) = path.parent() {
            crate::store::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
        }
        let mut m = read_json(path)?.unwrap_or_default();
        m.insert(
            KEY.into(),
            serde_json::to_value(&self.plugins).map_err(|e| e.to_string())?,
        );
        if self.dev.is_empty() {
            m.remove(DEV_KEY);
        } else {
            m.insert(
                DEV_KEY.into(),
                serde_json::to_value(&self.dev).map_err(|e| e.to_string())?,
            );
        }
        if self.choices.is_empty() {
            m.remove(CHOICES_KEY);
        } else {
            m.insert(
                CHOICES_KEY.into(),
                serde_json::to_value(&self.choices).map_err(|e| e.to_string())?,
            );
        }
        write_json(path, &m)
    }
}

pub fn update(root: &Path, f: impl FnOnce(&mut Record)) -> Result<(), String> {
    let p = path(root);
    let mut r = Record::read(&p)?;
    f(&mut r);
    r.write(&p)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Stored {
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub settings: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub data: Map<String, Value>,
}

pub fn stored_path(root: &Path, id: &str) -> Result<PathBuf, String> {
    super::install::check_id(id)?;
    Ok(root
        .join(".patchouli")
        .join("plugins")
        .join(format!("{id}.json")))
}

impl Stored {
    pub fn read(path: &Path) -> Result<Stored, String> {
        match read_json(path)? {
            Some(m) => serde_json::from_value(Value::Object(m))
                .map_err(|e| format!("{}: {e}", path.display())),
            None => Ok(Stored::default()),
        }
    }

    pub fn write(&self, path: &Path) -> Result<(), String> {
        if let Some(d) = path.parent() {
            crate::store::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
        }
        let Value::Object(m) = serde_json::to_value(self).map_err(|e| e.to_string())? else {
            unreachable!()
        };
        write_json(path, &m)
    }
}

pub fn forget(root: &Path, id: &str) -> Result<(), String> {
    let p = stored_path(root, id)?;
    match crate::store::remove_file(&p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{}: {e}", p.display())),
    }
}
