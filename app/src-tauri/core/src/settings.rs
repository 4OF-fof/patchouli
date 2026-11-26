use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::Core;
use crate::library::{read_json, write_json};

const FILE: &str = "settings.json";
const LIBRARY: &str = "library";
const RECENT: &str = "recent";
const DEVELOPER: &str = "developer";
const AUTO_TAG: &str = "autoTag";
const TAG_SUGGEST: &str = "tagSuggest";
const CONTENT_SEARCH: &str = "contentSearch";
const DEVICE: &str = "device";
const APP: &str = "app";
const REMOTE: &str = "remote";
const WINDOW_BACKGROUND: &str = "windowBackground";

/// タグの候補の扱い。auto は選択済みの候補をそのまま付け、confirm は分類の確認に出す。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TagSuggest {
    Auto,
    #[default]
    Confirm,
    Off,
}

fn path(core: &Core) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        return Ok(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../example/dev-settings.json")
        );
    }
    Ok(core.paths().config.join(FILE))
}

fn read(core: &Core) -> Result<Map<String, Value>, String> {
    Ok(read_json(&path(core)?)?.unwrap_or_default())
}

fn write(core: &Core, m: &Map<String, Value>) -> Result<(), String> {
    let p = path(core)?;
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
    }
    write_json(&p, m)
}

/// 読んでから書くまでのあいだに、ほかの書き換えが入らないようにする。
fn update<T>(
    core: &Core,
    f: impl FnOnce(&mut Map<String, Value>) -> Result<T, String>,
) -> Result<T, String> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _held = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let mut m = read(core)?;
    let out = f(&mut m)?;
    write(core, &m)?;
    Ok(out)
}

fn set(core: &Core, key: &str, value: impl Serialize) -> Result<(), String> {
    let v = serde_json::to_value(value).map_err(|e| e.to_string())?;
    update(core, |m| {
        m.insert(key.into(), v);
        Ok(())
    })
}

pub fn library(core: &Core) -> Result<Option<PathBuf>, String> {
    Ok(read(core)?
        .get(LIBRARY)
        .and_then(Value::as_str)
        .map(PathBuf::from))
}

pub fn set_library(core: &Core, dir: &Path) -> Result<(), String> {
    set(core, LIBRARY, dir.to_string_lossy())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Recent {
    pub path: PathBuf,
    pub opened: f64,
    #[serde(default)]
    pub plugins: Vec<String>,
}

pub fn recent(core: &Core) -> Result<Vec<Recent>, String> {
    Ok(read(core)?
        .get(RECENT)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default())
}

fn update_recent(core: &Core, f: impl FnOnce(&mut Vec<Recent>)) -> Result<(), String> {
    update(core, |m| {
        let mut list: Vec<Recent> = m
            .get(RECENT)
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        f(&mut list);
        m.insert(
            RECENT.into(),
            serde_json::to_value(list).map_err(|e| e.to_string())?,
        );
        Ok(())
    })
}

pub fn remember(core: &Core, root: &Path, plugins: Vec<String>) -> Result<(), String> {
    let opened = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64);
    update_recent(core, |list| {
        list.retain(|r| r.path != root);
        list.insert(
            0,
            Recent {
                path: root.to_owned(),
                opened,
                plugins,
            },
        );
    })
}

pub fn forget(core: &Core, root: &Path) -> Result<(), String> {
    update_recent(core, |list| list.retain(|r| r.path != root))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Developer {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub plugin_dirs: Vec<PathBuf>,
    #[serde(default)]
    pub repos: Vec<PathBuf>,
}

pub fn auto_tag(core: &Core) -> Result<bool, String> {
    Ok(read(core)?
        .get(AUTO_TAG)
        .and_then(Value::as_bool)
        .unwrap_or(false))
}

/// この端末の ID。端末ごとに分けて同期するファイルの名前に使う。初めて使うときに作る。
pub fn device(core: &Core) -> Result<String, String> {
    if let Some(id) = read(core)?.get(DEVICE).and_then(Value::as_str) {
        return Ok(id.to_owned());
    }
    update(core, |m| {
        if let Some(id) = m.get(DEVICE).and_then(Value::as_str) {
            return Ok(id.to_owned());
        }
        let id = uuid::Uuid::new_v4().to_string();
        m.insert(DEVICE.into(), json!(id));
        Ok(id)
    })
}

pub fn set_auto_tag(core: &Core, on: bool) -> Result<(), String> {
    set(core, AUTO_TAG, on)
}

pub fn tag_suggest(core: &Core) -> Result<TagSuggest, String> {
    Ok(read(core)?
        .get(TAG_SUGGEST)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default())
}

pub fn set_tag_suggest(core: &Core, s: TagSuggest) -> Result<(), String> {
    set(core, TAG_SUGGEST, s)
}

pub fn content_search(core: &Core) -> Result<bool, String> {
    Ok(read(core)?
        .get(CONTENT_SEARCH)
        .and_then(Value::as_bool)
        .unwrap_or(true))
}

pub fn set_content_search(core: &Core, on: bool) -> Result<(), String> {
    set(core, CONTENT_SEARCH, on)
}

pub fn developer(core: &Core) -> Result<Developer, String> {
    Ok(read(core)?
        .get(DEVELOPER)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default())
}

pub fn set_developer(core: &Core, d: &Developer) -> Result<(), String> {
    set(core, DEVELOPER, d)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportMode {
    #[default]
    Copy,
    Move,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThumbSize {
    #[default]
    Standard,
    Large,
}

/// URL の開き方。builtin は内蔵ブラウザ（タブ）、default は既定のアプリ。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkOpen {
    Builtin,
    #[default]
    Default,
}

/// 本体の設定。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default)]
    pub import_mode: ImportMode,
    #[serde(default)]
    pub thumb_size: ThumbSize,
    /// 外部ツールの名前 → 指定した場所
    #[serde(default)]
    pub command_paths: HashMap<String, PathBuf>,
    #[serde(default)]
    pub link_open: LinkOpen,
    /// 波形を作る時間の上限（秒）。0 は上限なし
    #[serde(default = "wave_limit")]
    pub wave_limit: u32,
    /// ウィンドウを閉じたとき、終了せずにタスクトレイに残る
    #[serde(default = "yes")]
    pub close_to_tray: bool,
    #[serde(default = "yes")]
    pub thumb_as_jacket: bool,
    /// ノートを書き出すとき、リンクしている素材を「名前_assets」に入れる
    #[serde(default = "yes")]
    pub export_note_assets: bool,
    /// ノートを書き出すとき、リンクしているノートを「名前_assets」に入れる
    #[serde(default)]
    pub export_linked_notes: bool,
}

fn wave_limit() -> u32 {
    60
}

fn yes() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            import_mode: ImportMode::default(),
            thumb_size: ThumbSize::default(),
            command_paths: HashMap::new(),
            link_open: LinkOpen::default(),
            wave_limit: wave_limit(),
            close_to_tray: yes(),
            thumb_as_jacket: yes(),
            export_note_assets: yes(),
            export_linked_notes: false,
        }
    }
}

/// 外から操作してくる口。key は cli・extension:{ID}・app:{名前}。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteClient {
    pub key: String,
    pub name: String,
    pub allowed: bool,
    #[serde(default)]
    pub permissions: Vec<String>,
    /// 最後につないできた時刻（ミリ秒）
    #[serde(default)]
    pub last: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    #[serde(default)]
    pub clients: Vec<RemoteClient>,
    /// Native Messaging でつないでよい拡張機能の ID
    #[serde(default)]
    pub extensions: Vec<String>,
    /// skill を書き出したフォルダ
    #[serde(default)]
    pub skills: Vec<PathBuf>,
    /// CLI を PATH に登録したか
    #[serde(default)]
    pub path: bool,
    /// CLI が --library を付けずに操作するライブラリの ID
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub library: Option<String>,
}

/// 保存してある外からの口の設定。許した権限は古い名前をいまの名前に読み替える。
fn remote_of(m: &Map<String, Value>) -> Remote {
    let mut r: Remote = m
        .get(REMOTE)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    for c in &mut r.clients {
        c.permissions = crate::ops::list::upgrade_remote(&c.permissions);
    }
    r
}

pub fn remote(core: &Core) -> Result<Remote, String> {
    Ok(remote_of(&read(core)?))
}

pub fn update_remote<T>(
    core: &Core,
    f: impl FnOnce(&mut Remote) -> Result<T, String>,
) -> Result<T, String> {
    update(core, |m| {
        let mut r = remote_of(m);
        let out = f(&mut r)?;
        m.insert(
            REMOTE.into(),
            serde_json::to_value(r).map_err(|e| e.to_string())?,
        );
        Ok(out)
    })
}

pub fn app_settings(core: &Core) -> Result<AppSettings, String> {
    Ok(read(core)?
        .get(APP)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default())
}

pub fn set_app_settings(core: &Core, s: &AppSettings) -> Result<(), String> {
    set(core, APP, s)
}

/// 設定を、動いている処理に効かせる。
pub fn apply(s: &AppSettings) {
    crate::thumb::set_large(s.thumb_size == ThumbSize::Large);
    crate::plugin::commands::set_fixed(s.command_paths.clone());
}

/// ページが描かれるまでウィンドウに塗る色（CSS の色）。最後に使っていた背景色を覚えておく。
pub fn window_background(core: &Core) -> Option<String> {
    read(core)
        .ok()?
        .get(WINDOW_BACKGROUND)?
        .as_str()
        .map(str::to_owned)
}

pub fn set_window_background(core: &Core, color: &str) -> Result<(), String> {
    if read(core)?.get(WINDOW_BACKGROUND).and_then(Value::as_str) == Some(color) {
        return Ok(());
    }
    set(core, WINDOW_BACKGROUND, color)
}
