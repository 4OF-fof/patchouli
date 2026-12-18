use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::Core;
use crate::library::{read_json, write_json};

const FILE: &str = "settings.json";
const LIBRARIES: &str = "libraries";
const DEVELOPER: &str = "developer";
const AUTO_TAG: &str = "autoTag";
const TAG_SUGGEST: &str = "tagSuggest";
const CONTENT_SEARCH: &str = "contentSearch";
const AI_GPU: &str = "aiGpu";
const DEVICE: &str = "device";
const CORE: &str = "core";
const REMOTE: &str = "remote";

/// タグの候補の扱い。confirm は分類の確認に出し、off は作らない。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TagSuggest {
    #[default]
    Confirm,
    Off,
}

/// 設定のファイル。
pub fn file(core: &Core) -> PathBuf {
    if cfg!(debug_assertions) {
        return PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../example/dev-settings.json");
    }
    core.paths().config.join(FILE)
}

fn path(core: &Core) -> Result<PathBuf, String> {
    Ok(file(core))
}

/// 最後にコアが書いた中身。外で書き換えたかを見分ける。
static WRITTEN: Mutex<Option<Vec<u8>>> = Mutex::new(None);

/// いまのファイルの中身が、最後にコアが書いたものと同じか。
pub fn written_by_core(core: &Core) -> bool {
    let now = std::fs::read(file(core)).ok();
    let w = WRITTEN.lock().unwrap_or_else(PoisonError::into_inner);
    w.is_some() && *w == now
}

fn read(core: &Core) -> Result<Map<String, Value>, String> {
    Ok(read_json(&path(core)?)?.unwrap_or_default())
}

fn write(core: &Core, m: &Map<String, Value>) -> Result<(), String> {
    let p = path(core)?;
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
    }
    write_json(&p, m)?;
    *WRITTEN.lock().unwrap_or_else(PoisonError::into_inner) = std::fs::read(&p).ok();
    Ok(())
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

/// 覚えているライブラリ 1 つ。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnownEntry {
    pub id: String,
    pub path: PathBuf,
    /// 最後に開いた時刻（ミリ秒）
    #[serde(default)]
    pub opened: f64,
    /// 開いている。コアを起動したときに開き直す
    #[serde(default)]
    pub open: bool,
    /// 最後に数えた項目の数と、フォルダの大きさ（バイト）。閉じているライブラリにも見せる
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

fn libraries_of(m: &Map<String, Value>) -> Vec<KnownEntry> {
    m.get(LIBRARIES)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

/// 覚えているライブラリ。最後に開いた順。
pub fn libraries(core: &Core) -> Result<Vec<KnownEntry>, String> {
    let mut list = libraries_of(&read(core)?);
    list.sort_by(|a, b| b.opened.total_cmp(&a.opened));
    Ok(list)
}

pub fn update_libraries(core: &Core, f: impl FnOnce(&mut Vec<KnownEntry>)) -> Result<(), String> {
    update(core, |m| {
        let mut list = libraries_of(m);
        f(&mut list);
        m.insert(
            LIBRARIES.into(),
            serde_json::to_value(list).map_err(|e| e.to_string())?,
        );
        Ok(())
    })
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

/// AI を動かす GPU。auto は AI エンジンに任せ、cpu は GPU を使わない。ほかは GPU の名前。
pub fn ai_gpu(core: &Core) -> Result<String, String> {
    Ok(read(core)?
        .get(AI_GPU)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(crate::ai::embed::GPU_AUTO)
        .to_owned())
}

pub fn set_ai_gpu(core: &Core, gpu: &str) -> Result<(), String> {
    set(core, AI_GPU, gpu)?;
    crate::ai::embed::set_gpu(gpu);
    Ok(())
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
pub enum ThumbSize {
    #[default]
    Standard,
    Large,
}

/// ログのレベル。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LogLevel {
    #[default]
    Info,
    Debug,
}

/// エラーの知らせ（Popup）の出し方。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Popup {
    /// 知らせを受け取るアプリがつないでいないときだけ、コアの窓に出す
    #[default]
    Auto,
    /// いつもコアの窓に出す
    Always,
    /// 出さない。コアの窓の一覧にだけ残す
    Off,
}

/// コアの設定。書いていない項目は既定値になる。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CoreSettings {
    /// ログインしたときに起動する
    pub startup: bool,
    /// 前に起動したときのログを残す
    pub keep_logs: bool,
    pub log_level: LogLevel,
    pub popup: Popup,
    /// サムネイルを作るスレッドの数。0 は CPU の半分
    pub thumb_threads: u32,
    /// ノートの手が止まってから .md に書くまでの秒数
    pub note_delay: u32,
    pub thumb_size: ThumbSize,
    /// 外部ツールの名前 → 指定した場所
    pub command_paths: HashMap<String, PathBuf>,
}

impl Default for CoreSettings {
    fn default() -> Self {
        Self {
            startup: true,
            keep_logs: true,
            log_level: LogLevel::default(),
            popup: Popup::default(),
            thumb_threads: 0,
            note_delay: 3,
            thumb_size: ThumbSize::default(),
            command_paths: HashMap::new(),
        }
    }
}

/// 外から操作してくる口。key は cli・extension:{ID}・app:{名前}。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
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
    /// 見せるライブラリ
    #[serde(default)]
    pub libraries: LibraryScope,
    /// libraries のうち、見せる秘匿ライブラリの ID
    #[serde(default)]
    pub secret: Vec<String>,
    /// 見せないと決めたライブラリの ID。求められても聞かない
    #[serde(default)]
    pub declined: Vec<String>,
    /// 拡張機能が最後につないできたブラウザ
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser: Option<String>,
}

/// 口に見せるライブラリ。JSON では ID の並びか "*"。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum LibraryScope {
    Only(Vec<String>),
    /// あとから追加するものも含めたすべて
    All(Star),
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub enum Star {
    #[serde(rename = "*")]
    Star,
}

impl Default for LibraryScope {
    fn default() -> Self {
        Self::Only(Vec::new())
    }
}

impl LibraryScope {
    pub fn has(&self, id: &str) -> bool {
        match self {
            Self::Only(ids) => ids.iter().any(|x| x == id),
            Self::All(_) => true,
        }
    }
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
}

/// 保存してある外からの口の設定。許した権限のうち、知らない名前は落とす。
fn remote_of(m: &Map<String, Value>) -> Remote {
    let mut r: Remote = m
        .get(REMOTE)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    for c in &mut r.clients {
        c.permissions = patchouli_proto::known_permissions(&c.permissions);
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

pub fn core_settings(core: &Core) -> Result<CoreSettings, String> {
    Ok(read(core)?
        .get(CORE)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default())
}

/// patch に書いた項目だけを変える。開いているライブラリでは、サムネイルの大きさを変えたときはサムネイルを作り直し、
/// 外部ツールの場所を変えたときはプラグインを読み直す。
pub fn set_core_settings(core: &Core, patch: &Value) -> Result<(), String> {
    let Value::Object(patch) = patch else {
        return Err("patch はオブジェクトで指定してください".into());
    };
    let before = core_settings(core)?;
    let mut v = serde_json::to_value(&before).map_err(|e| e.to_string())?;
    for (k, x) in patch {
        if v.get(k).is_none() {
            return Err(format!("設定「{k}」はありません"));
        }
        v[k] = x.clone();
    }
    let next: CoreSettings =
        serde_json::from_value(v).map_err(|e| format!("設定の値が正しくありません：{e}"))?;
    set(core, CORE, &next)?;
    apply(&next);
    core.whole()
        .emit(patchouli_proto::event::SETTINGS_CHANGED, Value::Null);
    if before.thumb_size != next.thumb_size {
        for at in core.libraries() {
            if let Err(e) = crate::tidy::clear_thumbs(&at) {
                log::warn!("サムネイルを作り直せない: {e}");
            }
        }
    }
    if before.command_paths != next.command_paths {
        crate::plugin::api::manage::reload_all(core);
    }
    Ok(())
}

static KEEP_LOGS: AtomicBool = AtomicBool::new(true);
static LOG_DEBUG: AtomicBool = AtomicBool::new(false);
static STARTUP: AtomicBool = AtomicBool::new(true);
static POPUP: AtomicU8 = AtomicU8::new(Popup::Auto as u8);

pub fn keep_logs() -> bool {
    KEEP_LOGS.load(Ordering::Relaxed)
}

pub fn log_debug() -> bool {
    LOG_DEBUG.load(Ordering::Relaxed)
}

pub fn startup() -> bool {
    STARTUP.load(Ordering::Relaxed)
}

pub fn popup() -> Popup {
    match POPUP.load(Ordering::Relaxed) {
        x if x == Popup::Always as u8 => Popup::Always,
        x if x == Popup::Off as u8 => Popup::Off,
        _ => Popup::Auto,
    }
}

/// 設定を、動いている処理に効かせる。
pub fn apply(s: &CoreSettings) {
    KEEP_LOGS.store(s.keep_logs, Ordering::Relaxed);
    LOG_DEBUG.store(s.log_level == LogLevel::Debug, Ordering::Relaxed);
    STARTUP.store(s.startup, Ordering::Relaxed);
    POPUP.store(s.popup as u8, Ordering::Relaxed);
    crate::thumb::set_large(s.thumb_size == ThumbSize::Large);
    crate::thumb::set_threads(s.thumb_threads);
    crate::plugin::commands::set_fixed(s.command_paths.clone());
}

/// 設定のファイルを読んで効かせる。
pub fn load(core: &Core) {
    match core_settings(core) {
        Ok(s) => apply(&s),
        Err(e) => log::warn!("設定を読めない: {e}"),
    }
    if let Ok(gpu) = ai_gpu(core) {
        crate::ai::embed::set_gpu(&gpu);
    }
}

/// 外で書き換えた設定を読み直す。
pub fn reload(core: &Core) {
    load(core);
}
