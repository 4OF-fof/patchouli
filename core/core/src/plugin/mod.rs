pub mod api;
mod builtin;
pub mod commands;
pub mod files;
mod icons;
pub mod inspect;
pub mod install;
pub mod logs;
pub mod record;
mod runtime;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::library::shortcut;
use record::{Record, Source, Stored};
pub use runtime::{
    ArchiveError, ArchiveOut, Detailed, ExcerptBudget, ExcerptMedia, ExcerptPart, Inspected, Row,
    Runner, Runners, ViewOut, read, set_compiled_dir,
};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Deps {
    #[serde(default)]
    pub commands: BTreeMap<String, commands::CommandDep>,
    #[serde(default)]
    pub plugins: BTreeMap<String, PluginDep>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PluginDep {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<String>,
    /// なくても動くもの。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
}

pub type Reads = BTreeMap<String, Value>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    Thumbnail,
    View,
    Details,
    Excerpt,
    Archive,
    Waveform,
    #[serde(rename = "link-thumbnail")]
    LinkThumbnail,
    #[serde(rename = "link-details")]
    LinkDetails,
    #[serde(rename = "link-excerpt")]
    LinkExcerpt,
    Inspect,
    #[serde(other)]
    Unknown,
}

impl Part {
    /// 形式ごとに WASM が受け持つもの。
    fn wasm_role(self) -> Option<runtime::Role> {
        match self {
            Part::Thumbnail => Some(runtime::Role::Thumbnail),
            Part::View => Some(runtime::Role::View),
            Part::Details => Some(runtime::Role::Details),
            Part::Excerpt => Some(runtime::Role::Excerpt),
            Part::Archive => Some(runtime::Role::Archive),
            Part::Waveform => Some(runtime::Role::Waveform),
            Part::LinkThumbnail => Some(runtime::Role::LinkThumbnail),
            Part::LinkDetails => Some(runtime::Role::LinkDetails),
            Part::LinkExcerpt => Some(runtime::Role::LinkExcerpt),
            _ => None,
        }
    }
}

/// link の WASM が受け持つもの。
const LINK_PARTS: [Part; 3] = [Part::LinkThumbnail, Part::LinkDetails, Part::LinkExcerpt];

/// 本体が読むショートカットで、URL ごとに links のプラグインか本体が受け持つもの。
const SHORTCUT_PARTS: [Part; 3] = [Part::Thumbnail, Part::View, Part::Details];

/// 本体がそのまま出す種類。詳細の表示と、カーソルを合わせたとき・埋め込みの出し方を決める。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Media {
    Image,
    Video,
    Audio,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fit {
    Center,
    Top,
    Contain,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum By {
    /// 形式を受け持つプラグインの WASM。
    Wasm,
    /// URL ごとに受け持つもの（links のプラグインか本体）。
    Link,
}

/// プラグインが持つ機能の種類。plugin.json の types のキー。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Type {
    /// 項目の表示と情報。ファイルの形式・URL・フォルダの素材・inspect。
    Item,
}

pub const TYPES: [Type; 1] = [Type::Item];

impl Type {
    pub fn name(self) -> &'static str {
        match self {
            Type::Item => "item",
        }
    }
}

/// 扱う対象を書く欄。受け持ちを決めるときと、問題の文に使う。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Slot {
    /// item の files（拡張子）。
    Files,
    /// item の links（ホスト名）。
    Links,
    /// item の kinds（フォルダの素材の種類）。
    Kinds,
    /// item の inspect（拡張子）。
    Inspect,
}

pub const SLOTS: [Slot; 4] = [Slot::Files, Slot::Links, Slot::Kinds, Slot::Inspect];

impl Slot {
    /// 選んだプラグインを記録するときの名前。
    pub fn key(self) -> &'static str {
        match self {
            Slot::Files => "files",
            Slot::Links => "links",
            Slot::Kinds => "kinds",
            Slot::Inspect => "inspect",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Slot::Files => "item の files",
            Slot::Links => "item の links",
            Slot::Kinds => "item の kinds",
            Slot::Inspect => "item の inspect",
        }
    }

    /// 同じ値を書いたプラグインから 1 つを選ぶもの。
    fn exclusive(self) -> bool {
        matches!(self, Slot::Files | Slot::Links)
    }

    /// 問題の文に出す、値。
    fn subject(self, v: &str) -> String {
        match self {
            Slot::Files | Slot::Inspect => format!("「.{v}」"),
            _ => format!("「{v}」"),
        }
    }
}

/// プラグインの関数を呼ぶ場面。通信できるかが決まる。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scene {
    /// 形式ごとの処理（サムネイル・詳細・inspect など）。読み取るだけ。
    Show,
    /// URL ごとの処理（link-thumbnail・link-details・link-excerpt）。読み取りと通信。
    Url,
}

impl Scene {
    pub fn connects(self) -> bool {
        self == Scene::Url
    }
}

/// 接続を許す先。Setting は text の設定項目のキーで、その値（URL かホスト名）のホストを許す。
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum FetchTo {
    Host(String),
    Setting { setting: String },
}

/// plugin.json の types。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Types {
    pub item: Option<ItemCap>,
    /// 知らない type。問題に出す。
    #[serde(flatten)]
    pub unknown: BTreeMap<String, Value>,
}

/// item。項目の表示と情報を受け持つ対象。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ItemCap {
    /// 受け持つファイルの形式（拡張子）。
    #[serde(default)]
    pub files: Vec<String>,
    /// 受け持つ URL のホスト名。
    #[serde(default)]
    pub links: Vec<String>,
    /// フォルダの素材として読む拡張フォルダの種類。
    #[serde(default)]
    pub kinds: Vec<String>,
    /// 詳細欄に節を足す拡張子。
    #[serde(default)]
    pub inspect: Vec<String>,
}

/// 設定の値（URL かホスト名）が指すホスト。
fn setting_host(v: &str) -> Option<String> {
    let v = v.trim();
    let url = if v.contains("://") {
        url::Url::parse(v)
    } else {
        url::Url::parse(&format!("http://{v}"))
    };
    let host = host_key(url.ok()?.host_str()?);
    (!host.is_empty()).then_some(host)
}

/// ホスト名をそろえる。大文字と末尾の点は区別しない。
pub fn host_key(h: &str) -> String {
    h.trim_end_matches('.').to_ascii_lowercase()
}

/// plugin.json の決まり。SDK の CLI も同じファイルを読んで確かめる。
pub struct Rules {
    id: regex::Regex,
    fetch_host: regex::Regex,
    folder_kind: regex::Regex,
    /// 欄ごとの、本体が使うので書けない値。
    reserved: HashMap<Slot, Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RulesJson {
    id: String,
    fetch_host: String,
    folder_kind: String,
    reserved: HashMap<Slot, Vec<String>>,
}

pub fn rules() -> &'static Rules {
    static R: std::sync::OnceLock<Rules> = std::sync::OnceLock::new();
    R.get_or_init(|| {
        let j: RulesJson = serde_json::from_str(include_str!("../../../../sdk/plugin/rules.json"))
            .expect("SDK の rules.json が読めない");
        let re = |s: &str| regex::Regex::new(s).expect("SDK の rules.json の正規表現が正しくない");
        Rules {
            id: re(&j.id),
            fetch_host: re(&j.fetch_host),
            folder_kind: re(&j.folder_kind),
            reserved: j.reserved,
        }
    })
}

impl Rules {
    pub fn reserved(&self, t: Slot, v: &str) -> bool {
        self.reserved
            .get(&t)
            .is_some_and(|r| r.iter().any(|x| x.eq_ignore_ascii_case(v)))
    }

    pub fn id_ok(&self, id: &str) -> bool {
        self.id.is_match(id)
    }
}

/// fetch に書けるホスト名か。「com」のようにトップレベルドメインだけのものは書けない。
pub fn fetch_host_ok(pattern: &str) -> bool {
    rules().fetch_host.is_match(&host_key(pattern))
}

/// pattern がホスト名 host か、その上のドメインか。
pub fn host_matches(pattern: &str, host: &str) -> bool {
    fetch_host_ok(pattern)
        && (host == pattern
            || host
                .strip_suffix(pattern)
                .is_some_and(|rest| rest.ends_with('.')))
}

#[derive(Debug, Clone, Deserialize)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    /// 通信を許す先。
    #[serde(default)]
    pub fetch: Vec<FetchTo>,
    #[serde(default)]
    pub dependencies: Deps,
    #[serde(default)]
    pub types: Types,
    #[serde(default)]
    pub settings: Vec<SettingDecl>,
    /// アイコンの名前 → パッケージ内の SVG。
    #[serde(default)]
    pub icons: BTreeMap<String, String>,
    /// プラグイン自体のアイコン。icons の名前か、本体のアイコン名。
    #[serde(default)]
    pub icon: Option<String>,
}

pub const MANIFEST: &str = "plugin.json";
pub const WASM: &str = "plugin.wasm";

impl Manifest {
    pub fn read(dir: &Path) -> Result<Manifest, String> {
        let p = dir.join(MANIFEST);
        let text = fs::read_to_string(&p).map_err(|e| format!("{}: {e}", p.display()))?;
        Manifest::parse(&text).map_err(|e| format!("{}: {e}", p.display()))
    }

    /// 拡張子・種類は小文字で、ホスト名は host_key で探すので、読むときにそろえる。
    pub fn parse(text: &str) -> Result<Manifest, String> {
        let mut m: Manifest = serde_json::from_str(text).map_err(|e| e.to_string())?;
        let lower = |l: &mut Vec<String>| l.iter_mut().for_each(|v| v.make_ascii_lowercase());
        if let Some(c) = &mut m.types.item {
            lower(&mut c.files);
            lower(&mut c.kinds);
            lower(&mut c.inspect);
            for v in &mut c.links {
                *v = host_key(v);
            }
        }
        Ok(m)
    }

    /// t を書いたか。
    pub fn has(&self, t: Type) -> bool {
        match t {
            Type::Item => self.types.item.is_some(),
        }
    }

    /// 書いた type。
    pub fn kinds(&self) -> Vec<Type> {
        TYPES.into_iter().filter(|&t| self.has(t)).collect()
    }

    pub fn handles(&self, s: Slot) -> &[String] {
        let x = &self.types;
        let item = |f: fn(&ItemCap) -> &Vec<String>| x.item.as_ref().map_or(&[][..], |c| f(c));
        match s {
            Slot::Files => item(|c| &c.files),
            Slot::Links => item(|c| &c.links),
            Slot::Kinds => item(|c| &c.kinds),
            Slot::Inspect => item(|c| &c.inspect),
        }
    }

    pub fn dependencies(&self) -> &Deps {
        &self.dependencies
    }

    pub fn declares(&self, command: &str) -> Option<&commands::CommandDep> {
        self.dependencies.commands.get(command)
    }

    /// 接続先のホスト名。
    pub fn hosts(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .fetch
            .iter()
            .filter_map(|f| match f {
                FetchTo::Host(h) => fetch_host_ok(h).then(|| host_key(h)),
                FetchTo::Setting { .. } => None,
            })
            .collect();
        out.sort();
        out.dedup();
        out
    }

    /// 接続先にする、text の設定項目。
    pub fn fetch_settings(&self) -> Vec<&SettingDecl> {
        let mut out: Vec<&SettingDecl> = Vec::new();
        for f in &self.fetch {
            if let FetchTo::Setting { setting } = f
                && let Some(d) = self
                    .settings
                    .iter()
                    .find(|s| &s.key == setting && matches!(s.kind, SettingKind::Text { .. }))
                && !out.iter().any(|x| x.key == d.key)
            {
                out.push(d);
            }
        }
        out
    }

    /// 導入時とプラグインの一覧に出す接続先。設定から決まるものは「設定：項目名」と書く。
    pub fn fetch_labels(&self) -> Vec<String> {
        let mut out = self.hosts();
        out.extend(
            self.fetch_settings()
                .into_iter()
                .map(|d| format!("設定：{}", d.label)),
        );
        out
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Error,
    Warning,
}

#[derive(Debug, Clone, Serialize)]
pub struct Problem {
    pub level: Level,
    pub text: String,
}

fn error(text: String) -> Problem {
    Problem {
        level: Level::Error,
        text,
    }
}

fn warning(text: String) -> Problem {
    Problem {
        level: Level::Warning,
        text,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SettingKind {
    Toggle,
    Number {
        min: Option<f64>,
        max: Option<f64>,
        step: Option<f64>,
    },
    Text {
        /// 複数行の入力欄にする。
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        multiline: bool,
    },
    Choice {
        choices: Vec<Choice>,
    },
    /// 端末ごとに OS の資格情報の保管庫に入れ、画面では伏せて出す文字列。
    Secret,
    /// ライブラリのフォルダの ID。空文字列は none（省略時は「フォルダなし」）の選択肢。
    Folder {
        #[serde(skip_serializing_if = "Option::is_none")]
        none: Option<String>,
        /// 選べるフォルダの種類。None は印のないフォルダ。省略するとすべて。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        types: Option<Vec<Option<String>>>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Choice {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettingDecl {
    pub key: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub help: Option<String>,
    #[serde(flatten)]
    pub kind: SettingKind,
    pub default: Value,
}

impl SettingDecl {
    fn accept(&self, v: &Value) -> Option<Value> {
        match (&self.kind, v) {
            (SettingKind::Toggle, Value::Bool(_)) => Some(v.clone()),
            (SettingKind::Number { min, max, .. }, Value::Number(n)) => {
                let mut x = n.as_f64()?;
                if let Some(m) = min {
                    x = x.max(*m);
                }
                if let Some(m) = max {
                    x = x.min(*m);
                }
                serde_json::Number::from_f64(x).map(Value::Number)
            }
            (
                SettingKind::Text { .. } | SettingKind::Secret | SettingKind::Folder { .. },
                Value::String(_),
            ) => Some(v.clone()),
            (SettingKind::Choice { choices }, Value::String(s)) => {
                choices.iter().any(|c| &c.value == s).then(|| v.clone())
            }
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SettingStatus {
    #[serde(flatten)]
    pub decl: SettingDecl,
    pub value: Value,
}

struct Loaded {
    manifest: Manifest,
    builtin: bool,
    wasm: Option<Arc<runtime::Prepared>>,
    settings: Vec<SettingDecl>,
    problems: Vec<Problem>,
    source: Option<Source>,
    recorded: Option<String>,
    blocked: bool,
    dev: bool,
    /// 入れた時刻（ミリ秒）。競合したときに選んでいなければ、後から入れたものを使う。
    installed: u64,
    /// icons のうち使えるもの。名前 → data URL。
    icons: BTreeMap<String, String>,
}

impl Loaded {
    fn uses(&self, t: Type) -> bool {
        !self.blocked && self.manifest.has(t)
    }

    fn exports(&self, role: runtime::Role) -> bool {
        self.wasm.as_ref().is_some_and(|w| w.has(role))
    }

    /// 競合したときの順。大きいほうを使う。開発版・外部のプラグイン・コア機能の順で、同じ側は後から入れたもの。
    fn rank(&self) -> (u8, u64) {
        let side = if self.dev {
            2
        } else if self.builtin {
            0
        } else {
            1
        };
        (side, self.installed)
    }
}

fn plugin_met(version: Option<&str>, dep: &PluginDep) -> bool {
    version.is_some_and(|v| !dep.min.as_deref().is_some_and(|m| commands::older(v, m)))
}

/// 必須の依存を満たさないプラグインを止める。
fn block_unmet(plugins: &mut [Loaded]) {
    loop {
        let active: HashMap<String, String> = plugins
            .iter()
            .filter(|p| !p.blocked)
            .map(|p| (p.manifest.id.clone(), p.manifest.version.clone()))
            .collect();
        let mut changed = false;
        for p in plugins.iter_mut().filter(|p| !p.blocked) {
            let d = &p.manifest.dependencies;
            let unmet = d.commands.iter().any(|(name, d)| {
                !d.optional && (!commands::valid(name) || commands::check(name, d).is_err())
            }) || d
                .plugins
                .iter()
                .any(|(id, d)| !d.optional && !plugin_met(active.get(id).map(String::as_str), d));
            if unmet {
                p.blocked = true;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
}

/// プラグインのアイコン。画面に渡す。icon はプラグイン自体のアイコンの名前で、icons は名前 → data URL。
#[derive(Debug, Clone, Serialize)]
pub struct IconSet {
    pub plugin: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub icons: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Cap {
    pub part: Part,
    pub by: By,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatInfo {
    pub ext: String,
    /// 受け持つプラグイン。本体が読む形式にはない。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plugin: Option<String>,
    /// 受け持つプラグインの名前。一覧で形式の名前として出す。
    pub name: String,
    pub thumbnail: bool,
    /// WASM の view が、詳細に出す画像を作る。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub decoded: bool,
    /// 本体が読むショートカット。URL ごとに受け持つものが描く。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub link: bool,
    /// 中のファイルの一覧と取り出しを受け持つものがいる。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub archive: bool,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Active,
    Missing,
    /// フォルダはあるが、plugin.json を読めない。
    Broken,
    Blocked,
    Disabled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginStatus {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recorded: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    pub description: String,
    /// プラグイン自体のアイコンの名前。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// icons のうち使えるもの。名前 → data URL。
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub icons: BTreeMap<String, String>,
    pub builtin: bool,
    pub dev: bool,
    pub enabled: bool,
    pub state: State,
    /// plugin.json に書いた type。
    pub types: Vec<Type>,
    /// plugin.json の dependencies。
    pub dependencies: Deps,
    /// WASM が受け持つもの。
    pub caps: Vec<Cap>,
    pub formats: Vec<String>,
    pub links: Vec<String>,
    /// 詳細欄に節を足す拡張子。
    pub inspects: Vec<String>,
    /// フォルダの素材として読む種類。
    pub kinds: Vec<String>,
    pub fetch: Vec<String>,
    pub settings: Vec<SettingStatus>,
    /// 使う外部ツール。有効なプラグインのものだけを調べる。
    pub commands: Vec<CommandStatus>,
    pub problems: Vec<Problem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommandStatus {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub optional: bool,
    /// 見つかった場所。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
    /// 設定で指定した場所。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<Problem>,
}

/// 依存を満たさないときの影響。
fn limits(required: bool) -> &'static str {
    if required {
        "このプラグインを利用できません"
    } else {
        "一部の機能を利用できません"
    }
}

fn command_status(name: &str, dep: &commands::CommandDep) -> CommandStatus {
    let required = !dep.optional;
    let limits = limits(required);
    let min = dep.min.as_deref().unwrap_or_default();
    let text = if !commands::valid(name) {
        Some(format!("外部ツール名「{name}」の形式が正しくありません"))
    } else {
        match commands::check(name, dep) {
            Ok(_) => None,
            Err(commands::Unmet::Missing) if required => Some(format!(
                "必須の外部ツール「{name}」が見つからないため、{limits}"
            )),
            Err(commands::Unmet::Missing) => {
                Some(format!("外部ツール「{name}」が見つからないため、{limits}"))
            }
            Err(commands::Unmet::Old(v)) => Some(format!(
                "外部ツール「{name}」のバージョン（{v}）が古いため、{limits}（{min} 以上が必要です）"
            )),
            Err(commands::Unmet::Unknown(e)) => Some(format!(
                "外部ツール「{name}」のバージョンを確認できません：{e}"
            )),
        }
    };
    let path = commands::find(name);
    let version = path
        .as_deref()
        .zip(dep.version.as_ref())
        .and_then(|(p, probe)| commands::version_of(p, probe).ok());
    CommandStatus {
        name: name.to_owned(),
        description: dep.description.clone(),
        optional: dep.optional,
        path,
        fixed: commands::fixed_path(name),
        version,
        problem: text.map(|t| if required { error(t) } else { warning(t) }),
    }
}

/// 複数のプラグインが扱う handles の値。plugins はプラグインの ID で、選んでいなければ先頭のもの（後から入れたもの）を使う。
#[derive(Debug, Clone, Serialize)]
pub struct Conflict {
    #[serde(rename = "type")]
    pub kind: Slot,
    pub value: String,
    pub plugins: Vec<String>,
    /// 使っているもの。
    pub chosen: String,
    /// 利用者が選んだもの。
    pub picked: bool,
}

/// 入れようとしているものが、いま使っているもの（with）と競合する値。導入時の画面に出す。
#[derive(Debug, Clone, Serialize)]
pub struct Clash {
    #[serde(rename = "type")]
    pub kind: Slot,
    pub value: String,
    pub with: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PluginReport {
    pub plugins: Vec<PluginStatus>,
    pub conflicts: Vec<Conflict>,
}

pub struct Registry {
    plugins: Vec<Loaded>,
    /// 値ごとに使うプラグイン。files・links・note のものと、files に入れたフォルダの素材の種類。
    owners: HashMap<Slot, HashMap<String, usize>>,
    conflicts: Vec<Conflict>,
    others: Vec<PluginStatus>,
    record: Record,
    stored: RwLock<HashMap<String, Stored>>,
    root: Option<PathBuf>,
    stopped: AtomicBool,
}

/// サムネイルができるまでの枠の縦横比。
pub const DEFAULT_RATIO: f64 = 1.6;

pub fn builtin_ids() -> Vec<String> {
    builtin::ids()
}

impl Registry {
    pub fn builtin() -> Registry {
        let mut r = Registry {
            plugins: builtin::load(),
            owners: HashMap::new(),
            conflicts: Vec::new(),
            others: Vec::new(),
            record: Record::default(),
            stored: RwLock::new(HashMap::new()),
            root: None,
            stopped: AtomicBool::new(false),
        };
        r.resolve();
        r
    }

    pub fn open(root: &Path, dir: &Path, dev: Option<&Dev>) -> (Registry, Vec<String>) {
        let mut problems = Vec::new();
        let mut record = Record::read(&record::path(root)).unwrap_or_else(|e| {
            problems.push(e);
            Record::default()
        });
        let mut plugins = builtin::load();
        let mut others = Vec::new();
        let builtin_ids: HashSet<String> = plugins.iter().map(|p| p.manifest.id.clone()).collect();
        plugins.retain(|p| {
            let off = record
                .plugins
                .get(&p.manifest.id)
                .is_some_and(|e| e.disabled);
            if off {
                let mut s = idle(&p.manifest, false, false, None, Vec::new());
                s.builtin = true;
                s.icons.clone_from(&p.icons);
                others.push(s);
            }
            !off
        });
        let mut found = HashSet::new();
        let mut active = HashSet::new();
        let dev_found = dev.map(|d| d.plugins(&mut problems)).unwrap_or_default();
        for (manifest, at) in dev_found {
            let enabled = record.dev.contains(&manifest.id);
            if builtin_ids.contains(&manifest.id) {
                let e = error("コア機能と ID が重複しています".into());
                others.push(idle(&manifest, true, false, None, vec![e]));
            } else if !found.insert(manifest.id.clone()) {
                log::warn!("開発版の ID が重複しているので読まない: {}", manifest.id);
            } else {
                match at {
                    Ok(at) if enabled => {
                        active.insert(manifest.id.clone());
                        let mut p = load_external(manifest, at, &record::Entry::default());
                        p.dev = true;
                        plugins.push(p);
                    }
                    Ok(at) => {
                        let mut s = idle(&manifest, true, false, None, Vec::new());
                        s.icons = icons::load(&manifest, |rel| files::read(&at, rel));
                        others.push(s);
                    }
                    Err(e) => {
                        let mut s = idle(&manifest, true, enabled, None, vec![e]);
                        if enabled {
                            s.state = State::Blocked;
                        }
                        others.push(s);
                    }
                }
            }
        }
        if record.dev.iter().any(|id| !found.contains(id)) {
            record.dev.retain(|id| found.contains(id));
            if let Err(e) = record::update(root, |r| r.dev.retain(|id| found.contains(id))) {
                problems.push(e);
            }
        }
        for (id, entry) in &record.plugins {
            if builtin_ids.contains(id) {
                continue;
            }
            if let Err(e) = install::check_id(id) {
                problems.push(e);
                continue;
            }
            let at = dir.join(id);
            match Manifest::read(&at) {
                Ok(manifest) if entry.disabled => {
                    let mut s = idle(&manifest, false, false, Some(entry), Vec::new());
                    s.icons = icons::load(&manifest, |rel| files::read(&at, rel));
                    others.push(s);
                }
                Ok(manifest) if active.contains(id) => {
                    let w = Problem {
                        level: Level::Warning,
                        text: "同じ ID の開発版が読み込まれているため、こちらは使用していません"
                            .into(),
                    };
                    let mut s = idle(&manifest, false, true, Some(entry), vec![w]);
                    s.icons = icons::read(&manifest, |rel| files::read(&at, rel)).0;
                    others.push(s);
                }
                Ok(manifest) => plugins.push(load_external(manifest, at, entry)),
                Err(e) => others.push(PluginStatus {
                    id: id.clone(),
                    name: id.clone(),
                    version: None,
                    recorded: entry.version.clone(),
                    source: entry.source.clone(),
                    description: String::new(),
                    icon: None,
                    icons: BTreeMap::new(),
                    builtin: false,
                    dev: false,
                    enabled: !entry.disabled,
                    state: if at.exists() {
                        State::Broken
                    } else {
                        State::Missing
                    },
                    types: Vec::new(),
                    dependencies: Deps::default(),
                    caps: Vec::new(),
                    formats: Vec::new(),
                    links: Vec::new(),
                    inspects: Vec::new(),
                    kinds: Vec::new(),
                    fetch: Vec::new(),
                    settings: Vec::new(),
                    commands: Vec::new(),
                    problems: vec![error(if at.exists() {
                        format!("plugin.json を読み込めません：{e}")
                    } else {
                        "この端末にインストールされていません".into()
                    })],
                }),
            }
        }
        block_unmet(&mut plugins);
        let stored = plugins
            .iter()
            .map(|p| {
                let id = p.manifest.id.clone();
                let s = record::stored_path(root, &id)
                    .and_then(|p| Stored::read(&p))
                    .unwrap_or_else(|e| {
                        problems.push(e);
                        Stored::default()
                    });
                (id, s)
            })
            .collect();
        let mut r = Registry {
            plugins,
            owners: HashMap::new(),
            conflicts: Vec::new(),
            others,
            record,
            stored: RwLock::new(stored),
            root: Some(root.to_owned()),
            stopped: AtomicBool::new(false),
        };
        r.resolve();
        (r, problems)
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
    }

    pub fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Relaxed)
    }

    fn resolve(&mut self) {
        let mut claims: BTreeMap<(Slot, String), Vec<usize>> = BTreeMap::new();
        for i in 0..self.plugins.len() {
            let mut found = check(&self.plugins[i]);
            let p = &self.plugins[i];
            for t in SLOTS
                .into_iter()
                .filter(|&t| t.exclusive() && !p.blocked && serves(p, t))
            {
                let mut seen = HashSet::new();
                for v in p.manifest.handles(t) {
                    if rules().reserved(t, v) {
                        found.push(warning(format!(
                            "{}は予約されているため使用できません",
                            t.subject(v)
                        )));
                    } else if !seen.insert(v) {
                        found.push(error(format!(
                            "{}が {} に重複して指定されています",
                            t.subject(v),
                            t.name()
                        )));
                    } else {
                        claims.entry((t, v.clone())).or_default().push(i);
                    }
                }
            }
            self.plugins[i].problems.extend(found);
        }
        let mut owners: HashMap<Slot, HashMap<String, usize>> = HashMap::new();
        let mut conflicts = Vec::new();
        for ((t, v), by) in claims {
            let owner = self.pick(t, &v, &by, &mut conflicts);
            owners.entry(t).or_default().insert(v, owner);
        }
        // フォルダの素材の種類は、名前にプラグインの ID が入るので競合しない。形式と同じに受け持つ
        for (i, p) in self.plugins.iter().enumerate() {
            if p.blocked || !serves(p, Slot::Kinds) {
                continue;
            }
            for v in p.manifest.handles(Slot::Kinds) {
                owners
                    .entry(Slot::Files)
                    .or_default()
                    .insert(format!("{}/{v}", p.manifest.id), i);
            }
        }
        self.owners = owners;
        self.conflicts = conflicts;
    }

    /// 同じ値を扱うプラグインから、使うものを決める。利用者が選んだものがあればそれを、なければ後から入れたものを使う。
    fn pick(&mut self, t: Slot, v: &str, by: &[usize], conflicts: &mut Vec<Conflict>) -> usize {
        let mut order = by.to_vec();
        order.sort_by(|&a, &b| {
            let (pa, pb) = (&self.plugins[a], &self.plugins[b]);
            pb.rank()
                .cmp(&pa.rank())
                .then_with(|| pa.manifest.id.cmp(&pb.manifest.id))
        });
        let chosen = self
            .record
            .choices
            .get(t.key())
            .and_then(|m| m.get(v))
            .and_then(|id| {
                order
                    .iter()
                    .copied()
                    .find(|&i| self.plugins[i].manifest.id == *id)
            });
        let owner = chosen.unwrap_or(order[0]);
        if order.len() > 1 {
            let text = format!(
                "{}には「{}」を使用しているため、こちらは使用していません（詳細ページの「競合」で変更できます）",
                t.subject(v),
                self.name(owner)
            );
            for &i in order.iter().filter(|&&i| i != owner) {
                self.plugins[i].problems.push(warning(text.clone()));
            }
            conflicts.push(Conflict {
                kind: t,
                value: v.to_owned(),
                plugins: order
                    .iter()
                    .map(|&i| self.plugins[i].manifest.id.clone())
                    .collect(),
                chosen: self.plugins[owner].manifest.id.clone(),
                picked: chosen.is_some(),
            });
        }
        owner
    }

    fn owner(&self, t: Slot, v: &str) -> Option<usize> {
        self.owners.get(&t)?.get(v).copied()
    }

    fn owned(&self, t: Slot) -> impl Iterator<Item = (&String, usize)> {
        self.owners
            .get(&t)
            .into_iter()
            .flatten()
            .map(|(v, &i)| (v, i))
    }

    /// url に当てはまる link のプラグイン。いちばん長いホスト名のものを使う。
    fn link_for(&self, url: &str) -> Option<usize> {
        let u = url::Url::parse(url).ok()?;
        let mut h = host_key(u.host_str()?);
        loop {
            if let Some(i) = self.owner(Slot::Links, &h) {
                return Some(i);
            }
            h = h.split_once('.')?.1.to_owned();
        }
    }

    /// url を受け持つ link のプラグインの WASM が role を export していれば、その番号。
    fn link_wasm(&self, url: &str, role: runtime::Role) -> Option<usize> {
        let i = self.link_for(url)?;
        self.plugins[i]
            .wasm
            .as_ref()
            .is_some_and(|w| w.has(role))
            .then_some(i)
    }

    /// url の link-excerpt を受け持つプラグインの ID と版。版が変われば区間を作り直す。
    pub fn link_excerpt_owner(&self, url: &str) -> Option<String> {
        let i = self.link_wasm(url, runtime::Role::LinkExcerpt)?;
        let m = &self.plugins[i].manifest;
        Some(format!("{}@{}", m.id, m.version))
    }

    pub fn icons(&self) -> Vec<IconSet> {
        self.plugins
            .iter()
            .filter(|p| p.manifest.icon.is_some() || !p.icons.is_empty())
            .map(|p| IconSet {
                plugin: p.manifest.id.clone(),
                icon: p.manifest.icon.clone(),
                icons: p.icons.clone(),
            })
            .collect()
    }

    /// ext の素材の詳細欄に節を足すプラグイン。プラグインの一覧の順。
    pub fn inspectors(&self, ext: &str) -> Vec<usize> {
        self.plugins
            .iter()
            .enumerate()
            .filter(|(_, p)| {
                !p.blocked
                    && p.exports(runtime::Role::Inspect)
                    && p.manifest
                        .handles(Slot::Inspect)
                        .iter()
                        .any(|h| h.eq_ignore_ascii_case(ext))
            })
            .map(|(i, _)| i)
            .collect()
    }

    /// details か inspect の結果を残すプラグインの ID と名前。検索は、ここにあるプラグインの文だけを照らし合わせる。
    pub fn result_names(&self) -> HashMap<String, String> {
        use runtime::Role;
        self.plugins
            .iter()
            .filter(|p| {
                p.uses(Type::Item)
                    && [Role::Details, Role::LinkDetails, Role::Inspect]
                        .into_iter()
                        .any(|r| p.exports(r))
            })
            .map(|p| (p.manifest.id.clone(), p.manifest.name.clone()))
            .collect()
    }

    /// 解析の結果に添える印。プラグインの版が変わったら、前の結果は使わない。
    pub fn result_sig(&self, i: usize) -> String {
        let m = &self.plugins[i].manifest;
        format!("{}@{}", m.id, m.version)
    }

    pub fn plugin_id(&self, i: usize) -> &str {
        &self.plugins[i].manifest.id
    }

    pub fn plugin_name(&self, i: usize) -> &str {
        self.name(i)
    }

    /// plugins の i 番目が host へ取りに行けるか。設定から決まる接続先は、そのときの値のホストだけを許す。
    pub fn may_fetch_at(&self, i: usize, host: &str) -> Result<(), String> {
        let p = &self.plugins[i];
        let host = host_key(host);
        let by_setting = || {
            p.manifest.fetch_settings().into_iter().any(|d| {
                self.setting(i, &d.key)
                    .as_ref()
                    .and_then(Value::as_str)
                    .and_then(setting_host)
                    .is_some_and(|h| h == host)
            })
        };
        if p.manifest.hosts().iter().any(|h| host_matches(h, &host)) || by_setting() {
            Ok(())
        } else {
            Err(format!(
                "プラグイン「{}」は「{host}」に接続できません（plugin.json の fetch に記載されていません）",
                p.manifest.name
            ))
        }
    }

    fn name(&self, i: usize) -> &str {
        &self.plugins[i].manifest.name
    }

    /// ext の part を受け持つもの。ショートカットは、形式でなく URL ごとに受け持つもの（link のプラグインか本体）が作る。
    pub fn handles(&self, ext: &str, part: Part) -> Option<By> {
        if ext == shortcut::EXT {
            return SHORTCUT_PARTS.contains(&part).then_some(By::Link);
        }
        self.slot(ext, part).map(|_| By::Wasm)
    }

    /// URL ごとに受け持つもの（link のプラグインか本体）に回すか。
    pub fn by_link(&self, ext: &str, part: Part) -> bool {
        ext == shortcut::EXT && SHORTCUT_PARTS.contains(&part)
    }

    /// ext を受け持つプラグインの番号と、受け持つ拡張子。
    fn format_owner(&self, ext: &str) -> Option<(usize, &str)> {
        let (key, &i) = self.owners.get(&Slot::Files)?.get_key_value(ext)?;
        Some((i, key.as_str()))
    }

    /// ext を受け持つプラグインの WASM が、part の関数を export していれば、その番号と受け持つ拡張子。
    fn slot(&self, ext: &str, part: Part) -> Option<(usize, &str)> {
        let (i, key) = self.format_owner(ext)?;
        part.wasm_role()
            .zip(self.plugins[i].wasm.as_ref())
            .is_some_and(|(r, w)| w.has(r))
            .then_some((i, key))
    }

    pub fn ratio_of(&self, ext: &str) -> f64 {
        if ext == shortcut::EXT {
            shortcut::RATIO
        } else {
            DEFAULT_RATIO
        }
    }

    fn thumb_plugin(&self, ext: &str) -> Option<usize> {
        Some(self.slot(ext, Part::Thumbnail)?.0)
    }

    pub fn thumb_owner(&self, ext: &str) -> Option<&str> {
        Some(&self.plugins[self.thumb_plugin(ext)?].manifest.id)
    }

    pub fn thumb_version(&self, ext: &str) -> Option<String> {
        let m = &self.plugins[self.thumb_plugin(ext)?].manifest;
        Some(format!("{}@{}", m.id, m.version))
    }

    pub fn thumb_setting(&self, ext: &str, key: &str) -> Value {
        self.thumb_plugin(ext)
            .and_then(|i| self.setting(i, key))
            .unwrap_or(Value::Null)
    }

    /// WASM が詳細用に PNG にしたものを取っておくときの、プラグインの ID と形式。
    pub fn keeps_decoded(&self, ext: &str) -> Option<(&str, &str)> {
        let (i, format) = self.slot(ext, Part::View)?;
        Some((self.plugins[i].manifest.id.as_str(), format))
    }

    /// 詳細に出すもの。WASM の view があればそれを、なければ media の標準のプレーヤー。
    pub fn view(&self, ext: &str, media: Option<Media>) -> Option<ViewOut> {
        if self.slot(ext, Part::View).is_some() {
            return Some(ViewOut::Decoded);
        }
        match media {
            Some(Media::Image) => Some(ViewOut::Image),
            Some(Media::Video) => Some(ViewOut::Video),
            Some(Media::Audio) => Some(ViewOut::Audio),
            Some(Media::Unknown) | None => None,
        }
    }

    /// excerpt を作るプラグインの ID と版。版が変われば区間を作り直す。
    pub fn excerpt_owner(&self, ext: &str) -> Option<String> {
        let m = &self.plugins[self.slot(ext, Part::Excerpt)?.0].manifest;
        Some(format!("{}@{}", m.id, m.version))
    }

    fn setting(&self, i: usize, key: &str) -> Option<Value> {
        let p = &self.plugins[i];
        let decl = p.settings.iter().find(|s| s.key == key)?;
        if matches!(decl.kind, SettingKind::Secret) {
            return Some(
                crate::secret::get(&p.manifest.id, key)
                    .map_or_else(|| decl.default.clone(), Value::String),
            );
        }
        let stored = self
            .stored
            .read()
            .ok()?
            .get(&p.manifest.id)
            .and_then(|s| s.settings.get(key))
            .and_then(|v| decl.accept(v));
        Some(stored.unwrap_or_else(|| decl.default.clone()))
    }

    fn store(&self, i: usize, f: impl FnOnce(&mut Stored)) -> Result<(), String> {
        let root = self.root.as_ref().ok_or("ライブラリが開かれていません")?;
        let id = &self.plugins[i].manifest.id;
        let mut all = self.stored.write().map_err(|e| e.to_string())?;
        let mut next = all.get(id).cloned().unwrap_or_default();
        f(&mut next);
        next.write(&record::stored_path(root, id)?)?;
        all.insert(id.clone(), next);
        Ok(())
    }

    fn data(&self, i: usize, key: &str) -> Option<String> {
        let all = self.stored.read().ok()?;
        let v = all.get(&self.plugins[i].manifest.id)?.data.get(key)?;
        v.as_str().map(str::to_owned)
    }

    fn set_data(&self, i: usize, key: &str, value: Option<String>) -> Result<(), String> {
        self.store(i, |s| match value {
            Some(v) => {
                s.data.insert(key.to_owned(), Value::String(v));
            }
            None => {
                s.data.remove(key);
            }
        })?;
        crate::news::data_changed(&self.plugins[i].manifest.id, key);
        Ok(())
    }

    fn index_of(&self, id: &str) -> Result<usize, String> {
        self.plugins
            .iter()
            .position(|p| p.manifest.id == id)
            .ok_or_else(|| format!("プラグイン「{id}」は有効ではありません"))
    }

    pub fn set_setting(&self, id: &str, key: &str, value: &Value) -> Result<(), String> {
        let i = self.index_of(id)?;
        let decl = self.plugins[i]
            .settings
            .iter()
            .find(|s| s.key == key)
            .ok_or_else(|| format!("設定項目「{key}」が見つかりません"))?;
        let v = decl
            .accept(value)
            .ok_or_else(|| format!("「{key}」の設定値が無効です：{value}"))?;
        let id = &self.plugins[i].manifest.id;
        if matches!(decl.kind, SettingKind::Secret) {
            crate::secret::set(id, key, v.as_str().unwrap_or_default())?;
        } else {
            self.store(i, |s| {
                s.settings.insert(key.to_owned(), v);
            })?;
        }
        crate::news::settings_changed(id);
        Ok(())
    }

    pub fn formats(&self) -> Vec<FormatInfo> {
        let mut out: Vec<FormatInfo> = self
            .owned(Slot::Files)
            .map(|(ext, i)| {
                let p = &self.plugins[i];
                FormatInfo {
                    ext: ext.clone(),
                    plugin: Some(p.manifest.id.clone()),
                    name: p.manifest.name.clone(),
                    thumbnail: self.slot(ext, Part::Thumbnail).is_some(),
                    decoded: self.slot(ext, Part::View).is_some(),
                    link: false,
                    archive: self.slot(ext, Part::Archive).is_some(),
                }
            })
            .collect();
        out.push(FormatInfo {
            ext: shortcut::EXT.into(),
            plugin: None,
            name: shortcut::LABEL.into(),
            thumbnail: true,
            decoded: false,
            link: true,
            archive: false,
        });
        out.sort_by(|a, b| a.ext.cmp(&b.ext));
        out
    }

    /// 利用者が選んだ、t の v を扱うプラグイン。
    pub fn choice(&self, t: Slot, v: &str) -> Option<&str> {
        self.record.choices.get(t.key())?.get(v).map(String::as_str)
    }

    /// m を入れたときに競合する値と、いま使っているプラグインの名前。導入時の画面に出す。
    pub fn clashes(&self, m: &Manifest) -> Vec<Clash> {
        let mut out = Vec::new();
        for t in SLOTS.into_iter().filter(|t| t.exclusive()) {
            for v in m.handles(t) {
                if let Some(i) = self.owner(t, v)
                    && self.plugins[i].manifest.id != m.id
                {
                    out.push(Clash {
                        kind: t,
                        value: v.clone(),
                        with: self.name(i).to_owned(),
                    });
                }
            }
        }
        out
    }

    pub fn report(&self) -> PluginReport {
        let mut plugins: Vec<PluginStatus> =
            (0..self.plugins.len()).map(|i| self.status(i)).collect();
        plugins.extend(self.others.iter().cloned());
        let order = builtin::ids();
        plugins.sort_by_cached_key(|p| {
            let at = order.iter().position(|id| p.builtin && *id == p.id);
            (at.unwrap_or(order.len()), p.id.clone())
        });
        PluginReport {
            plugins,
            conflicts: self.conflicts.clone(),
        }
    }

    fn status(&self, i: usize) -> PluginStatus {
        let p = &self.plugins[i];
        let m = &p.manifest;
        let mut problems = p.problems.clone();
        let deps = m.dependencies.clone();
        let commands: Vec<CommandStatus> = deps
            .commands
            .iter()
            .map(|(name, d)| command_status(name, d))
            .collect();
        problems.extend(commands.iter().filter_map(|c| c.problem.clone()));
        problems.extend(self.unmet_plugins(&deps));
        if let Some(r) = p.recorded.as_ref().filter(|r| **r != m.version) {
            problems.push(warning(format!(
                "インストール済みのバージョン（{}）がライブラリの記録（{r}）と異なります",
                m.version
            )));
        }
        let used = |t: Slot| -> Vec<String> {
            let mut out: Vec<String> = if !p.blocked {
                // フォルダの素材の種類は、形式の一覧に出さない
                self.owned(t)
                    .filter(|&(v, o)| o == i && !v.contains('/'))
                    .map(|(v, _)| v.clone())
                    .collect()
            } else {
                m.handles(t).to_vec()
            };
            out.sort();
            out
        };
        let settings = p
            .settings
            .iter()
            .map(|d| SettingStatus {
                decl: d.clone(),
                value: self.setting(i, &d.key).unwrap_or(Value::Null),
            })
            .collect();
        let mut s = summary(m, p.wasm.as_deref());
        s.recorded.clone_from(&p.recorded);
        s.source.clone_from(&p.source);
        s.builtin = p.builtin;
        s.dev = p.dev;
        s.enabled = true;
        s.icons.clone_from(&p.icons);
        s.state = if p.blocked {
            State::Blocked
        } else {
            State::Active
        };
        s.dependencies = deps;
        s.formats = used(Slot::Files);
        s.links = used(Slot::Links);
        s.settings = settings;
        s.commands = commands;
        s.problems = problems;
        s
    }

    /// deps のプラグインのうち、満たさないもの。
    fn unmet_plugins(&self, deps: &Deps) -> Vec<Problem> {
        let active = |id: &str| {
            self.plugins
                .iter()
                .find(|p| p.manifest.id == id && !p.blocked)
        };
        let mut out = Vec::new();
        for (id, d) in &deps.plugins {
            let required = !d.optional;
            let limits = limits(required);
            let now = active(id).map(|q| q.manifest.version.as_str());
            if plugin_met(now, d) {
                continue;
            }
            let min = d.min.as_deref().unwrap_or_default();
            let text = match now {
                Some(v) => format!(
                    "プラグイン「{id}」のバージョン（{v}）が古いため、{limits}（{min} 以上が必要です）"
                ),
                None if required => {
                    format!("必須プラグイン「{id}」が有効になっていないため、{limits}")
                }
                None => format!("プラグイン「{id}」が有効になっていないため、{limits}"),
            };
            out.push(if required { error(text) } else { warning(text) });
        }
        out
    }
}

fn load_external(manifest: Manifest, dir: PathBuf, entry: &record::Entry) -> Loaded {
    let mut problems = Vec::new();
    let wasm_path = dir.join(WASM);
    let wasm = if wasm_path.is_file() {
        match fs::read(&wasm_path)
            .map_err(|e| e.to_string())
            .and_then(|b| runtime::Prepared::new(&b, &manifest))
        {
            Ok(p) => Some(Arc::new(p)),
            Err(e) => {
                problems.push(error(format!("plugin.wasm の読み込みに失敗しました：{e}")));
                None
            }
        }
    } else {
        None
    };
    let settings = settings_of(&manifest, &mut problems);
    let icons = icons::load(&manifest, |rel| files::read(&dir, rel));
    Loaded {
        manifest,
        builtin: false,
        wasm,
        settings,
        problems,
        source: entry.source.clone(),
        recorded: entry.version.clone(),
        blocked: false,
        dev: false,
        installed: entry.installed,
        icons,
    }
}

pub struct Dev {
    pub dirs: Vec<PathBuf>,
    pub repos: Vec<PathBuf>,
    pub unpack: PathBuf,
}

impl Dev {
    fn plugins(&self, problems: &mut Vec<String>) -> Vec<(Manifest, Result<PathBuf, Problem>)> {
        let mut out = Vec::new();
        for dir in &self.dirs {
            let Ok(entries) = fs::read_dir(dir) else {
                problems.push(format!("{}: フォルダが見つかりません", dir.display()));
                continue;
            };
            let mut found: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.join(MANIFEST).is_file())
                .collect();
            found.sort();
            for at in found {
                match Manifest::read(&at) {
                    Ok(m) => out.push((m, Ok(at))),
                    Err(e) => problems.push(e),
                }
            }
        }
        for repo in &self.repos {
            match Manifest::read(repo) {
                Ok(m) => {
                    let at = self.unpack_repo(repo, &m).map_err(error);
                    out.push((m, at));
                }
                Err(e) => problems.push(e),
            }
        }
        out
    }

    fn unpack_repo(&self, repo: &Path, m: &Manifest) -> Result<PathBuf, String> {
        let name = format!("{}-{}.zip", m.id, m.version);
        let zip = repo.join(&name);
        if !zip.is_file() {
            return Err(format!("{name} が見つかりません"));
        }
        let at = self
            .unpack
            .join(format!("{}-{}", m.id, uuid::Uuid::new_v4().simple()));
        install::unpack(&zip, &at)?;
        let inner = Manifest::read(&at)?;
        if inner.id != m.id {
            return Err(format!(
                "{name} の ID（{}）が plugin.json（{}）と異なります",
                inner.id, m.id
            ));
        }
        Ok(at)
    }
}

/// plugin.json から分かること。読み込みや依存の状態は呼ぶ側で入れる。
fn summary(m: &Manifest, wasm: Option<&runtime::Prepared>) -> PluginStatus {
    let mut caps: Vec<Cap> = wasm
        .map(|w| {
            [
                Part::Thumbnail,
                Part::View,
                Part::Details,
                Part::Excerpt,
                Part::Waveform,
                Part::Archive,
            ]
            .into_iter()
            .chain(LINK_PARTS)
            .filter(|p| p.wasm_role().is_some_and(|r| w.has(r)))
            .chain(w.has(runtime::Role::Inspect).then_some(Part::Inspect))
            .map(|part| Cap { part, by: By::Wasm })
            .collect()
        })
        .unwrap_or_default();
    caps.sort();
    PluginStatus {
        id: m.id.clone(),
        name: m.name.clone(),
        version: Some(m.version.clone()),
        recorded: None,
        source: None,
        description: m.description.clone(),
        icon: m.icon.clone(),
        icons: BTreeMap::new(),
        builtin: false,
        dev: false,
        enabled: false,
        state: State::Disabled,
        types: m.kinds(),
        dependencies: m.dependencies.clone(),
        caps,
        formats: m.handles(Slot::Files).to_vec(),
        links: m.handles(Slot::Links).to_vec(),
        inspects: m.handles(Slot::Inspect).to_vec(),
        kinds: m.handles(Slot::Kinds).to_vec(),
        fetch: m.fetch_labels(),
        settings: Vec::new(),
        commands: Vec::new(),
        problems: Vec::new(),
    }
}

fn idle(
    m: &Manifest,
    dev: bool,
    enabled: bool,
    entry: Option<&record::Entry>,
    problems: Vec<Problem>,
) -> PluginStatus {
    let mut s = summary(m, None);
    s.recorded = entry.and_then(|e| e.version.clone());
    s.source = entry.and_then(|e| e.source.clone());
    s.dev = dev;
    s.enabled = enabled;
    s.problems = problems;
    s
}

/// p が欄 t の値を受け持てるか。
fn serves(p: &Loaded, t: Slot) -> bool {
    match t {
        Slot::Files | Slot::Kinds => p.wasm.is_some(),
        Slot::Links => LINK_PARTS
            .iter()
            .filter_map(|x| x.wasm_role())
            .any(|r| p.exports(r)),
        Slot::Inspect => p.exports(runtime::Role::Inspect),
    }
}

/// plugin.json の書き方と、書いたものを受け持てるかを確かめる。
fn check(p: &Loaded) -> Vec<Problem> {
    let m = &p.manifest;
    let mut out = Vec::new();
    for name in m.types.unknown.keys() {
        out.push(error(format!(
            "types の「{name}」は無効です（{} のいずれかを指定してください）",
            TYPES.map(Type::name).join("・")
        )));
    }
    if let Some(c) = &m.types.item
        && [&c.files, &c.links, &c.kinds, &c.inspect]
            .iter()
            .all(|l| l.is_empty())
    {
        out.push(error(
            "item に files・links・kinds・inspect のいずれかを指定してください".into(),
        ));
    }
    let mut kinds = HashSet::new();
    for v in m.handles(Slot::Kinds) {
        if !rules().folder_kind.is_match(v) {
            out.push(error(format!(
                "{} の「{v}」は無効です（英小文字・数字・_・- で、先頭は英小文字か数字）",
                Slot::Kinds.name()
            )));
        } else if !kinds.insert(v) {
            out.push(error(format!(
                "「{v}」が {} に重複して指定されています",
                Slot::Kinds.name()
            )));
        }
    }
    for f in &m.fetch {
        match f {
            FetchTo::Host(h) if !fetch_host_ok(h) => out.push(error(format!(
                "fetch の「{h}」は無効です（「example.com」のようにドメイン名を指定してください）"
            ))),
            FetchTo::Setting { setting }
                if !m
                    .settings
                    .iter()
                    .any(|s| &s.key == setting && matches!(s.kind, SettingKind::Text { .. })) =>
            {
                out.push(error(format!(
                    "fetch の設定「{setting}」は settings の text の項目ではありません"
                )));
            }
            _ => {}
        }
    }
    if p.blocked {
        return out;
    }
    for t in SLOTS {
        if m.handles(t).is_empty() || serves(p, t) {
            continue;
        }
        out.push(error(
            match t {
                Slot::Files => "item の files を使うには plugin.wasm が必要です",
                Slot::Links => {
                    "item の links を使うには、link-thumbnail・link-details・link-excerpt のいずれかを export した plugin.wasm が必要です"
                }
                Slot::Kinds => "item の kinds を使うには plugin.wasm が必要です",
                Slot::Inspect => {
                    "item の inspect を使うには、inspect を export した plugin.wasm が必要です"
                }
            }
            .into(),
        ));
    }
    out
}

/// plugin.json の settings。書き方の誤りは問題に足し、その項目は使わない。
fn settings_of(m: &Manifest, problems: &mut Vec<Problem>) -> Vec<SettingDecl> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for s in &m.settings {
        let bad = if s.key.trim().is_empty() {
            Some("settings の key が空です".to_owned())
        } else if !seen.insert(s.key.as_str()) {
            Some(format!("settings の「{}」が重複しています", s.key))
        } else if matches!(&s.kind, SettingKind::Choice { choices } if choices.is_empty()) {
            Some(format!("settings の「{}」の choices が空です", s.key))
        } else if s.accept(&s.default).is_none() {
            Some(format!(
                "settings の「{}」の default が kind に合っていません",
                s.key
            ))
        } else {
            None
        };
        match bad {
            Some(text) => problems.push(error(text)),
            None => out.push(s.clone()),
        }
    }
    out
}
