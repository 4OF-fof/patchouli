pub mod api;
mod builtin;
pub mod commands;
pub mod files;
pub mod github;
pub mod hooks;
mod icons;
pub mod inspect;
pub mod install;
pub mod jobs;
pub mod logs;
pub mod models;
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
    Action, ArchiveOut, CodeOut, Detailed, Env, ExcerptBudget, ExcerptMedia, ExcerptPart,
    HookEvent, Inspected, ItemInfo, JobCtx, JobSink, MenuRun, MenuShown, Ran, Row, Runner, Runners,
    TargetFile, ViewOut, read, set_compiled_dir,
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
    Hover,
    Details,
    Embed,
    Menu,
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
    /// スクリプトから呼ぶ処理。
    Call,
    Job,
    #[serde(other)]
    Unknown,
}

impl Part {
    /// WASM でも受け持てるもの。ほかはスクリプトだけが受け持つ。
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
const SHORTCUT_PARTS: [Part; 4] = [Part::Thumbnail, Part::View, Part::Embed, Part::Details];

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
    Wasm,
    Script,
}

/// プラグインが持つ機能の種類。plugin.json の types のキー。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Type {
    /// 項目の表示と情報。ファイルの形式・URL・フォルダの素材・inspect。
    Item,
    /// ノートのコードブロック。
    Note,
    /// 中に素材を置く拡張フォルダの種類。
    Folder,
    /// 右クリックメニュー。
    Menu,
    /// フック。
    Hook,
}

pub const TYPES: [Type; 5] = [Type::Item, Type::Note, Type::Folder, Type::Menu, Type::Hook];

impl Type {
    pub fn name(self) -> &'static str {
        match self {
            Type::Item => "item",
            Type::Note => "note",
            Type::Folder => "folder",
            Type::Menu => "menu",
            Type::Hook => "hook",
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
    /// note の handles（コードブロックの言語名）。
    Note,
    /// folder の handles（拡張フォルダの種類）。
    Folder,
}

pub const SLOTS: [Slot; 6] = [
    Slot::Files,
    Slot::Links,
    Slot::Kinds,
    Slot::Inspect,
    Slot::Note,
    Slot::Folder,
];

impl Slot {
    /// 選んだプラグインを記録するときの名前。
    pub fn key(self) -> &'static str {
        match self {
            Slot::Files => "files",
            Slot::Links => "links",
            Slot::Kinds => "kinds",
            Slot::Inspect => "inspect",
            Slot::Note => "note",
            Slot::Folder => "folder",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Slot::Files => "item の files",
            Slot::Links => "item の links",
            Slot::Kinds => "item の kinds",
            Slot::Inspect => "item の inspect",
            Slot::Note => "note の handles",
            Slot::Folder => "folder の handles",
        }
    }

    /// 同じ値を書いたプラグインから 1 つを選ぶもの。
    fn exclusive(self) -> bool {
        matches!(self, Slot::Files | Slot::Links | Slot::Note)
    }

    /// 問題の文に出す、値。
    fn subject(self, v: &str) -> String {
        match self {
            Slot::Files | Slot::Inspect => format!("「.{v}」"),
            Slot::Note => format!("コードブロックの「{v}」"),
            _ => format!("「{v}」"),
        }
    }
}

/// プラグインの関数を呼ぶ場面。使える権限と、通信できるかが決まる。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scene {
    /// 表示の処理（サムネイル・詳細・inspect など）。読み取るだけ。
    Show,
    /// URL の表示の処理（link-thumbnail・link-details・link-excerpt）。読み取りと通信。
    Url,
    /// スクリプトから呼ぶ call と job。作るまで。
    Call,
    /// 右クリックメニューとフック。すべて。
    Act,
}

impl Scene {
    fn allows(self, permission: &str) -> bool {
        match self {
            Scene::Show | Scene::Url => !changes(permission),
            Scene::Call => !changes(permission) || permission.starts_with("create."),
            Scene::Act => true,
        }
    }

    pub fn connects(self) -> bool {
        self != Scene::Show
    }
}

/// 作る・書き換える・外に出す権限か。
fn changes(permission: &str) -> bool {
    ["create.", "write.", "export."]
        .iter()
        .any(|x| permission.starts_with(x))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Every {
    /// ノートも含めたすべて。
    All,
    /// ノートを除いたすべてのファイル。
    Files,
    #[serde(other)]
    Unknown,
}

/// menu と hook の扱う対象。拡張子か all・files。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Handles {
    List(Vec<String>),
    Every(Every),
}

impl Default for Handles {
    fn default() -> Handles {
        Handles::List(Vec::new())
    }
}

impl Handles {
    pub fn list(&self) -> &[String] {
        match self {
            Handles::List(l) => l,
            Handles::Every(_) => &[],
        }
    }

    fn covers(&self, ext: &str, note: bool) -> bool {
        match self {
            Handles::List(l) => l.iter().any(|f| f.eq_ignore_ascii_case(ext)),
            Handles::Every(Every::All) => true,
            Handles::Every(Every::Files) => !note,
            Handles::Every(Every::Unknown) => false,
        }
    }
}

/// フックが動くとき。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum On {
    Added,
    Changed,
    Edited,
    #[serde(other)]
    Unknown,
}

impl On {
    fn of(event: HookEvent) -> On {
        match event {
            HookEvent::Added => On::Added,
            HookEvent::Changed => On::Changed,
            HookEvent::Edited => On::Edited,
        }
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
    pub note: Option<Listed>,
    pub folder: Option<Listed>,
    pub menu: Option<MenuCap>,
    pub hook: Option<HookCap>,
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

/// note・folder。handles に値を並べるもの。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Listed {
    #[serde(default)]
    pub handles: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MenuCap {
    #[serde(default)]
    pub handles: Handles,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct HookCap {
    #[serde(default)]
    pub handles: Handles,
    #[serde(default)]
    pub on: Vec<On>,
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
    code_lang: regex::Regex,
    folder_kind: regex::Regex,
    model_name: regex::Regex,
    /// 欄ごとの、本体が使うので書けない値。
    reserved: HashMap<Slot, Vec<String>>,
    /// permissions に書けるもの。コアの操作の一覧の権限の名前。
    pub permissions: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RulesJson {
    id: String,
    fetch_host: String,
    code_lang: String,
    folder_kind: String,
    model_name: String,
    reserved: HashMap<Slot, Vec<String>>,
    permissions: Vec<String>,
}

pub fn rules() -> &'static Rules {
    static R: std::sync::OnceLock<Rules> = std::sync::OnceLock::new();
    R.get_or_init(|| {
        let j: RulesJson = serde_json::from_str(include_str!("../../../../plugins/sdk/rules.json"))
            .expect("SDK の rules.json が読めない");
        let re = |s: &str| regex::Regex::new(s).expect("SDK の rules.json の正規表現が正しくない");
        Rules {
            id: re(&j.id),
            fetch_host: re(&j.fetch_host),
            code_lang: re(&j.code_lang),
            folder_kind: re(&j.folder_kind),
            model_name: re(&j.model_name),
            reserved: j.reserved,
            permissions: j.permissions,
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

    pub fn model_name_ok(&self, name: &str) -> bool {
        self.model_name.is_match(name)
    }

    pub fn permitted(&self, x: &str) -> bool {
        self.permissions.iter().any(|p| p == x)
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
    /// コアの操作の権限。何に使えるかは、呼ぶ場面（Scene）で決まる。
    #[serde(default)]
    pub permissions: Vec<String>,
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
    /// プラグインが使うモデル。本体がダウンロードし、WASM は models::path で場所を受け取る。
    #[serde(default)]
    pub models: Vec<models::ModelDecl>,
}

pub const MANIFEST: &str = "plugin.json";
pub const WASM: &str = "plugin.wasm";
/// 本体の画面と同じ WebView で動くスクリプト。
pub const SCRIPT: &str = "script.js";

impl Manifest {
    pub fn read(dir: &Path) -> Result<Manifest, String> {
        let p = dir.join(MANIFEST);
        let text = fs::read_to_string(&p).map_err(|e| format!("{}: {e}", p.display()))?;
        Manifest::parse(&text).map_err(|e| format!("{}: {e}", p.display()))
    }

    /// 拡張子・言語名・種類は小文字で、ホスト名は host_key で探すので、読むときにそろえる。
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
        if let Some(c) = &mut m.types.note {
            lower(&mut c.handles);
        }
        if let Some(c) = &mut m.types.folder {
            lower(&mut c.handles);
        }
        for d in &mut m.models {
            d.sha256.make_ascii_lowercase();
        }
        Ok(m)
    }

    /// t を書いたか。
    pub fn has(&self, t: Type) -> bool {
        let x = &self.types;
        match t {
            Type::Item => x.item.is_some(),
            Type::Note => x.note.is_some(),
            Type::Folder => x.folder.is_some(),
            Type::Menu => x.menu.is_some(),
            Type::Hook => x.hook.is_some(),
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
            Slot::Note => x.note.as_ref().map_or(&[], |c| &c.handles),
            Slot::Folder => x.folder.as_ref().map_or(&[], |c| &c.handles),
        }
    }

    pub fn dependencies(&self) -> &Deps {
        &self.dependencies
    }

    pub fn declares(&self, command: &str) -> Option<&commands::CommandDep> {
        self.dependencies.commands.get(command)
    }

    /// 書いた権限のうち使えるもの。item と folder は渡されたファイルを読むので read.asset を足す。
    /// 導入時の表示と、WASM に渡す interface を決めるときに使う。
    pub fn permissions(&self) -> Vec<String> {
        let reads = self.has(Type::Item) || self.has(Type::Folder);
        let mut out: Vec<String> = self
            .permissions
            .iter()
            .filter(|x| rules().permitted(x))
            .cloned()
            .chain(reads.then(|| "read.asset".to_owned()))
            .collect();
        out.sort();
        out.dedup();
        out
    }

    /// scene で使える権限。
    pub fn permissions_in(&self, scene: Scene) -> Vec<String> {
        self.permissions()
            .into_iter()
            .filter(|x| scene.allows(x))
            .collect()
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

    /// 右クリックメニューで、ext のものを扱うか。
    fn menu_covers(&self, ext: &str, note: bool) -> bool {
        self.types
            .menu
            .as_ref()
            .is_some_and(|c| c.handles.covers(ext, note))
    }

    /// on のときに、ext のもののフックを呼ぶか。
    fn hooks_on(&self, on: On, ext: &str, note: bool) -> bool {
        self.types
            .hook
            .as_ref()
            .is_some_and(|c| c.on.contains(&on) && c.handles.covers(ext, note))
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
    dir: Option<PathBuf>,
    wasm: Option<Arc<runtime::Prepared>>,
    script: Option<String>,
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
    /// models のうち使えるもの。
    models: Vec<models::ModelDecl>,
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

/// URL のホスト名ごとに受け持つプラグイン。画面に渡す。
#[derive(Debug, Clone, Serialize)]
pub struct LinkInfo {
    pub host: String,
    #[serde(flatten)]
    pub ui: UiRef,
}

#[derive(Debug, Clone, Serialize)]
pub struct UiRef {
    pub plugin: String,
    pub module: String,
}

/// スクリプトを持つプラグイン。画面はスクリプトを読み、画面・/ メニューの項目を書き出しから取る。types は使っている type。
#[derive(Debug, Clone, Serialize)]
pub struct ScriptInfo {
    #[serde(flatten)]
    pub ui: UiRef,
    pub name: String,
    pub types: Vec<Type>,
    /// plugin.json の folder の handles（中に素材を置く拡張フォルダの種類）
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<String>,
    /// plugin.json の item の kinds（フォルダの素材として読む種類）
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<String>,
    /// スクリプトを書き換えると変わる印（更新時刻）。画面は、印が変わったプラグインのスクリプトだけを読み直す。コア機能は空
    pub stamp: String,
}

/// コードブロックの言語ごとに描くもの。画面に渡す。
/// スクリプトがその言語の code を書き出していればスクリプトが、なければ WASM が描く。
#[derive(Debug, Clone, Serialize)]
pub struct CodeInfo {
    pub lang: String,
    pub plugin: String,
    pub wasm: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module: Option<String>,
}

/// プラグインのアイコン。画面に渡す。icon はプラグイン自体のアイコンの名前で、icons は名前 → data URL。
#[derive(Debug, Clone, Serialize)]
pub struct IconSet {
    pub plugin: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub icons: BTreeMap<String, String>,
}

/// ノートに足すもの。画面に渡す。
#[derive(Debug, Clone, Default, Serialize)]
pub struct NotesInfo {
    pub code: Vec<CodeInfo>,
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
    /// 受け持つプラグインのスクリプト。mount・thumb・hover・embed を書き出していれば使う。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module: Option<String>,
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
    pub via: Vec<Via>,
    /// WASM が受け持つもの。
    pub caps: Vec<Cap>,
    pub formats: Vec<String>,
    pub links: Vec<String>,
    /// 描くコードブロックの言語。
    pub code: Vec<String>,
    /// 詳細欄に節を足す拡張子。
    pub inspects: Vec<String>,
    /// フォルダの素材として読む種類。
    pub kinds: Vec<String>,
    /// 中に素材を置く拡張フォルダの種類。
    pub folders: Vec<String>,
    /// 右クリックメニューの対象。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub menu: Option<Handles>,
    /// フックの対象。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hook: Option<Handles>,
    /// フックが動くとき。
    pub on: Vec<On>,
    /// 書いた権限。item・folder が前提とする権限も含む。
    pub permissions: Vec<String>,
    /// スクリプトを持つか。持つものは本体と同じ権限で動く。
    pub script: bool,
    pub fetch: Vec<String>,
    pub settings: Vec<SettingStatus>,
    pub problems: Vec<Problem>,
    #[serde(flatten)]
    pub follow: Follow,
}

/// GitHub から入れたものの、追っているリリースと更新の仕方。
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Follow {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    /// 調べて分かった、最新のリリースのタグ。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest: Option<String>,
    pub prerelease: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommandStatus {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Via {
    pub name: String,
    pub plugin: String,
    pub required: bool,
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
    pub commands: Vec<CommandStatus>,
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
                    via: Vec::new(),
                    caps: Vec::new(),
                    formats: Vec::new(),
                    links: Vec::new(),
                    code: Vec::new(),
                    inspects: Vec::new(),
                    kinds: Vec::new(),
                    folders: Vec::new(),
                    menu: None,
                    hook: None,
                    on: Vec::new(),
                    permissions: Vec::new(),
                    script: false,
                    fetch: Vec::new(),
                    settings: Vec::new(),
                    problems: vec![error(if at.exists() {
                        format!("plugin.json を読み込めません：{e}")
                    } else {
                        "この端末にインストールされていません".into()
                    })],
                    follow: Follow::default(),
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
                    } else if t == Slot::Note && !rules().code_lang.is_match(v) {
                        found.push(error(format!(
                            "note の handles の「{v}」に空白や ` は使用できません"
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

    fn ui(&self, i: usize) -> Option<UiRef> {
        let p = &self.plugins[i];
        Some(UiRef {
            plugin: p.manifest.id.clone(),
            module: p.script.clone()?,
        })
    }

    pub fn links(&self) -> Vec<LinkInfo> {
        let mut out: Vec<LinkInfo> = self
            .owned(Slot::Links)
            .filter_map(|(host, i)| {
                Some(LinkInfo {
                    host: host.clone(),
                    ui: self.ui(i)?,
                })
            })
            .collect();
        out.sort_by(|a, b| a.host.cmp(&b.host));
        out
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

    /// スクリプトを持つプラグイン。画面は書き出しから画面・/ メニューの項目を取る。
    pub fn scripts(&self) -> Vec<ScriptInfo> {
        (0..self.plugins.len())
            .filter_map(|i| {
                let p = &self.plugins[i];
                if p.blocked {
                    return None;
                }
                let types = p.manifest.kinds();
                let folders = p.manifest.handles(Slot::Folder).to_vec();
                let items = p.manifest.handles(Slot::Kinds).to_vec();
                let ui = self.ui(i)?;
                let stamp = p
                    .dir
                    .as_ref()
                    .and_then(|d| fs::metadata(d.join(&ui.module)).ok()?.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos().to_string())
                    .unwrap_or_default();
                Some(ScriptInfo {
                    ui,
                    name: p.manifest.name.clone(),
                    folders,
                    items,
                    types,
                    stamp,
                })
            })
            .collect()
    }

    /// 種類（<プラグイン ID>/<名前>）の拡張フォルダを、中のファイルを素材として扱う形で作るか。
    pub fn folder_assets(&self, kind: &str) -> bool {
        let Some((id, name)) = kind.split_once('/') else {
            return false;
        };
        self.plugins.iter().any(|p| {
            p.manifest.id == id && p.manifest.handles(Slot::Folder).iter().any(|a| a == name)
        })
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

    pub fn notes(&self) -> NotesInfo {
        let mut code: Vec<CodeInfo> = self
            .owned(Slot::Note)
            .map(|(lang, i)| {
                let p = &self.plugins[i];
                let wasm = p.wasm.as_ref().is_some_and(|w| w.has(runtime::Role::Code));
                CodeInfo {
                    lang: lang.clone(),
                    plugin: p.manifest.id.clone(),
                    wasm,
                    module: p.script.clone(),
                }
            })
            .collect();
        code.sort_by(|a, b| a.lang.cmp(&b.lang));
        NotesInfo { code }
    }

    /// 右クリックメニューに項目を足すプラグイン。targets（拡張子とノートか）のすべてを対象にするものだけを、並び順に返す。
    pub fn menus(&self, targets: &[(&str, bool)]) -> Vec<String> {
        if targets.is_empty() {
            return Vec::new();
        }
        (0..self.plugins.len())
            .filter(|&i| {
                let p = &self.plugins[i];
                p.uses(Type::Menu)
                    && p.exports(runtime::Role::Menu)
                    && targets
                        .iter()
                        .all(|&(ext, note)| p.manifest.menu_covers(ext, note))
            })
            .map(|i| self.plugins[i].manifest.id.clone())
            .collect()
    }

    /// i 番目のプラグインの右クリックメニューが、ext のものを対象にするか。
    fn menu_covers(&self, i: usize, ext: &str, note: bool) -> bool {
        let p = &self.plugins[i];
        p.uses(Type::Menu) && p.manifest.menu_covers(ext, note)
    }

    /// ext のものに event のときに呼ぶフック。プラグインの一覧の順。
    pub fn hooks_for(&self, event: HookEvent, ext: &str, note: bool) -> Vec<usize> {
        self.plugins
            .iter()
            .enumerate()
            .filter(|(_, p)| {
                p.uses(Type::Hook)
                    && p.exports(runtime::Role::Hook)
                    && p.manifest.hooks_on(On::of(event), ext, note)
            })
            .map(|(i, _)| i)
            .collect()
    }

    pub fn has_hooks(&self) -> bool {
        self.plugins.iter().any(|p| p.uses(Type::Hook))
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

    /// WASM の call（job なら job）を呼べるプラグインの番号。
    pub fn call_wasm(&self, plugin: &str, job: bool) -> Result<usize, String> {
        let i = self.index_of(plugin)?;
        let p = &self.plugins[i];
        if p.blocked {
            return Err(format!("プラグイン「{plugin}」は有効ではありません"));
        }
        let (role, name) = if job {
            (runtime::Role::Job, "job")
        } else {
            (runtime::Role::Call, "call")
        };
        if !p.exports(role) {
            return Err(format!(
                "プラグイン「{plugin}」の WASM は {name} を export していません"
            ));
        }
        Ok(i)
    }

    pub fn plugin_name(&self, i: usize) -> &str {
        self.name(i)
    }

    /// i 番目のプラグインが scene で使える権限。
    pub fn permissions_at(&self, i: usize, scene: Scene) -> Vec<String> {
        self.plugins[i].manifest.permissions_in(scene)
    }

    /// i 番目のプラグインが items::get などでメタデータを読めるか。読めないものの判定はファイルだけで決まる。
    pub fn reads_metadata(&self, i: usize) -> bool {
        self.plugins[i]
            .manifest
            .permissions_in(Scene::Show)
            .iter()
            .any(|p| p == "read.metadata")
    }

    /// plugin が host へ取りに行けるか。plugin が None のときは本体（どのホストにも行ける）。
    pub fn may_fetch(&self, plugin: &str, host: &str) -> Result<(), String> {
        self.may_fetch_at(self.index_of(plugin)?, host)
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

    /// ext の part を WASM が受け持つか。ショートカットは、形式でなく URL ごとに受け持つもの（link のプラグインか本体）が作るので Script にする。
    pub fn handles(&self, ext: &str, part: Part) -> Option<By> {
        if ext == shortcut::EXT {
            return SHORTCUT_PARTS.contains(&part).then_some(By::Script);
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

    /// 詳細に出すもの。スクリプトの mount を先に使い、書き出していなければ WASM の view、なければ media の標準のプレーヤー。
    pub fn view(&self, ext: &str, media: Option<Media>) -> Option<ViewOut> {
        let then = if self.slot(ext, Part::View).is_some() {
            Some(ViewOut::Decoded)
        } else {
            match media {
                Some(Media::Image) => Some(ViewOut::Image),
                Some(Media::Video) => Some(ViewOut::Video),
                Some(Media::Audio) => Some(ViewOut::Audio),
                Some(Media::Unknown) | None => None,
            }
        };
        match self.format_owner(ext).and_then(|(i, _)| self.ui(i)) {
            Some(ui) => Some(ViewOut::Ui {
                ui,
                then: then.map(Box::new),
            }),
            None => then,
        }
    }

    /// excerpt を作るプラグインの ID と版。版が変われば区間を作り直す。
    pub fn excerpt_owner(&self, ext: &str) -> Option<String> {
        let m = &self.plugins[self.slot(ext, Part::Excerpt)?.0].manifest;
        Some(format!("{}@{}", m.id, m.version))
    }

    pub fn file(&self, id: &str, rel: &str) -> Option<Vec<u8>> {
        let p = self.plugins.iter().find(|p| p.manifest.id == id)?;
        match &p.dir {
            Some(dir) => files::read(dir, rel),
            None if p.builtin => builtin::file(id, rel).map(<[u8]>::to_vec),
            None => None,
        }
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

    /// models のうち使えるもの。
    pub fn models_of(&self, id: &str) -> Option<Vec<models::ModelDecl>> {
        let p = self.plugins.iter().find(|p| p.manifest.id == id)?;
        Some(p.models.clone())
    }

    pub fn settings_of(&self, id: &str) -> Option<serde_json::Map<String, Value>> {
        let i = self.plugins.iter().position(|p| p.manifest.id == id)?;
        Some(
            self.plugins[i]
                .settings
                .iter()
                .filter_map(|d| Some((d.key.clone(), self.setting(i, &d.key)?)))
                .collect(),
        )
    }

    fn index_of(&self, id: &str) -> Result<usize, String> {
        self.plugins
            .iter()
            .position(|p| p.manifest.id == id)
            .ok_or_else(|| format!("プラグイン「{id}」は有効ではありません"))
    }

    pub fn data_of(&self, id: &str, key: &str) -> Result<Option<String>, String> {
        Ok(self.data(self.index_of(id)?, key))
    }

    pub fn set_data_of(&self, id: &str, key: &str, value: Option<String>) -> Result<(), String> {
        self.set_data(self.index_of(id)?, key, value)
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
                    module: p.script.clone(),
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
            module: None,
            link: true,
            archive: false,
        });
        out.sort_by(|a, b| a.ext.cmp(&b.ext));
        out
    }

    fn reachable(&self, i: usize) -> Vec<(usize, bool)> {
        self.plugins[i]
            .manifest
            .dependencies
            .plugins
            .iter()
            .filter_map(|(id, d)| {
                let q = self
                    .plugins
                    .iter()
                    .position(|q| q.manifest.id == *id && !q.blocked)?;
                plugin_met(Some(&self.plugins[q].manifest.version), d).then_some((q, !d.optional))
            })
            .collect()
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
        // コマンドごとに、どれかのプラグインが書いた版の取り方で版も調べる
        let mut probes: BTreeMap<String, Option<commands::Probe>> = BTreeMap::new();
        for p in &self.plugins {
            for (c, d) in &p.manifest.dependencies.commands {
                if commands::valid(c) {
                    let e = probes.entry(c.clone()).or_default();
                    if e.is_none() {
                        e.clone_from(&d.version);
                    }
                }
            }
        }
        let commands: Vec<CommandStatus> = probes
            .into_iter()
            .map(|(name, probe)| {
                let path = commands::find(&name);
                let version = path
                    .as_deref()
                    .zip(probe.as_ref())
                    .and_then(|(p, probe)| commands::version_of(p, probe).ok());
                CommandStatus {
                    name,
                    path,
                    version,
                }
            })
            .collect();
        let mut plugins: Vec<PluginStatus> =
            (0..self.plugins.len()).map(|i| self.status(i)).collect();
        plugins.extend(self.others.iter().cloned());
        for p in plugins.iter_mut().filter(|p| !p.builtin && !p.dev) {
            if let Some(e) = self.record.plugins.get(&p.id) {
                p.follow.tag = e.tag.clone();
                p.follow.prerelease = e.prerelease;
            }
        }
        PluginReport {
            plugins,
            commands,
            conflicts: self.conflicts.clone(),
        }
    }

    fn status(&self, i: usize) -> PluginStatus {
        let p = &self.plugins[i];
        let m = &p.manifest;
        let mut problems = p.problems.clone();
        let deps = m.dependencies.clone();
        problems.extend(self.unmet(&deps));
        // スクリプトは依存先の関数を呼べるので、依存先が動かせるコマンドも見せる
        let via = if p.script.is_some() {
            self.reachable(i)
                .into_iter()
                .flat_map(|(q, required)| {
                    let qm = &self.plugins[q].manifest;
                    qm.dependencies.commands.keys().cloned().map(move |c| Via {
                        name: c,
                        plugin: qm.name.clone(),
                        required,
                    })
                })
                .collect()
        } else {
            Vec::new()
        };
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
        let mut s = summary(m, p.script.is_some(), p.wasm.as_deref());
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
        s.via = via;
        s.formats = used(Slot::Files);
        s.links = used(Slot::Links);
        s.code = used(Slot::Note);
        s.settings = settings;
        s.problems = problems;
        s
    }

    /// deps のうち、満たさないもの。
    fn unmet(&self, deps: &Deps) -> Vec<Problem> {
        let active = |id: &str| {
            self.plugins
                .iter()
                .find(|p| p.manifest.id == id && !p.blocked)
        };
        let mut out = Vec::new();
        for (c, d) in &deps.commands {
            let required = !d.optional;
            let limits = if required {
                "このプラグインを利用できません".to_owned()
            } else {
                "一部の機能を利用できません".into()
            };
            let min = d.min.as_deref().unwrap_or_default();
            let text = if !commands::valid(c) {
                format!("外部ツール名「{c}」の形式が正しくありません")
            } else {
                match commands::check(c, d) {
                    Ok(_) => continue,
                    Err(commands::Unmet::Missing) if required => {
                        format!("必須の外部ツール「{c}」が見つからないため、{limits}")
                    }
                    Err(commands::Unmet::Missing) => {
                        format!("外部ツール「{c}」が見つからないため、{limits}")
                    }
                    Err(commands::Unmet::Old(v)) => format!(
                        "外部ツール「{c}」のバージョン（{v}）が古いため、{limits}（{min} 以上が必要です）"
                    ),
                    Err(commands::Unmet::Unknown(e)) => {
                        format!("外部ツール「{c}」のバージョンを確認できません：{e}")
                    }
                }
            };
            out.push(if required { error(text) } else { warning(text) });
        }
        for (id, d) in &deps.plugins {
            let required = !d.optional;
            let limits = if required {
                "このプラグインを利用できません".to_owned()
            } else {
                "一部の機能を利用できません".into()
            };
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
    let script = dir.join(SCRIPT).is_file().then(|| SCRIPT.to_owned());
    let settings = settings_of(&manifest, &mut problems);
    let models = models_of(&manifest, &mut problems);
    let icons = icons::load(&manifest, |rel| files::read(&dir, rel));
    Loaded {
        manifest,
        builtin: false,
        dir: Some(dir),
        wasm,
        script,
        settings,
        problems,
        source: entry.source.clone(),
        recorded: entry.version.clone(),
        blocked: false,
        dev: false,
        installed: entry.installed,
        icons,
        models,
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
fn summary(m: &Manifest, script: bool, wasm: Option<&runtime::Prepared>) -> PluginStatus {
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
            .chain(
                [
                    (runtime::Role::Menu, Part::Menu),
                    (runtime::Role::Inspect, Part::Inspect),
                    (runtime::Role::Call, Part::Call),
                    (runtime::Role::Job, Part::Job),
                ]
                .into_iter()
                .filter(|&(r, _)| w.has(r))
                .map(|(_, p)| p),
            )
            .map(|part| Cap { part, by: By::Wasm })
            .collect()
        })
        .unwrap_or_default();
    caps.sort();
    let hook = m.types.hook.as_ref();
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
        via: Vec::new(),
        caps,
        formats: m.handles(Slot::Files).to_vec(),
        links: m.handles(Slot::Links).to_vec(),
        code: m.handles(Slot::Note).to_vec(),
        inspects: m.handles(Slot::Inspect).to_vec(),
        kinds: m.handles(Slot::Kinds).to_vec(),
        folders: m.handles(Slot::Folder).to_vec(),
        menu: m.types.menu.as_ref().map(|c| c.handles.clone()),
        hook: hook.map(|c| c.handles.clone()),
        on: hook
            .map(|c| c.on.iter().copied().filter(|&o| o != On::Unknown).collect())
            .unwrap_or_default(),
        permissions: m.permissions(),
        script,
        fetch: m.fetch_labels(),
        settings: Vec::new(),
        problems: Vec::new(),
        follow: Follow::default(),
    }
}

fn idle(
    m: &Manifest,
    dev: bool,
    enabled: bool,
    entry: Option<&record::Entry>,
    problems: Vec<Problem>,
) -> PluginStatus {
    let mut s = summary(m, false, None);
    s.recorded = entry.and_then(|e| e.version.clone());
    s.source = entry.and_then(|e| e.source.clone());
    s.dev = dev;
    s.enabled = enabled;
    s.problems = problems;
    s
}

/// p が欄 t の値を受け持てるか。
fn serves(p: &Loaded, t: Slot) -> bool {
    let script = p.script.is_some();
    match t {
        Slot::Files => p.wasm.is_some() || script,
        Slot::Links => {
            script
                || LINK_PARTS
                    .iter()
                    .filter_map(|x| x.wasm_role())
                    .any(|r| p.exports(r))
        }
        Slot::Kinds | Slot::Folder => script,
        Slot::Inspect => p.exports(runtime::Role::Inspect),
        Slot::Note => p.exports(runtime::Role::Code) || script || p.builtin,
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
    for (t, written) in [
        (Slot::Note, m.types.note.is_some()),
        (Slot::Folder, m.types.folder.is_some()),
    ] {
        if written && m.handles(t).is_empty() {
            out.push(error(format!("{}が空です", t.name())));
        }
    }
    let mut kinds = HashSet::new();
    for t in [Slot::Kinds, Slot::Folder] {
        for v in m.handles(t) {
            if !rules().folder_kind.is_match(v) {
                out.push(error(format!(
                    "{} の「{v}」は無効です（英小文字・数字・_・- で、先頭は英小文字か数字）",
                    t.name()
                )));
            } else if !kinds.insert(v) {
                out.push(error(format!(
                    "拡張フォルダの種類「{v}」が item の kinds と folder の handles に重複して指定されています"
                )));
            }
        }
    }
    let targets = [
        ("menu", m.types.menu.as_ref().map(|c| &c.handles)),
        ("hook", m.types.hook.as_ref().map(|c| &c.handles)),
    ];
    for (n, h) in targets {
        match h {
            Some(Handles::Every(Every::Unknown)) => out.push(error(format!(
                "{n} の handles には、拡張子の配列または all・files を指定してください"
            ))),
            Some(Handles::List(l)) if l.is_empty() => {
                out.push(error(format!("{n} の handles が空です")));
            }
            _ => {}
        }
    }
    if let Some(c) = &m.types.hook
        && (c.on.is_empty() || c.on.contains(&On::Unknown))
    {
        out.push(error(
            "hook の on には added・changed・edited のいずれかを指定してください".into(),
        ));
    }
    for x in m.permissions.iter().filter(|x| !rules().permitted(x)) {
        out.push(error(format!(
            "permissions の「{x}」は無効です（{} のいずれかを指定してください）",
            rules().permissions.join("・")
        )));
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
                Slot::Files => "item の files を使うには plugin.wasm か script.js が必要です",
                Slot::Links => {
                    "item の links を使うには、link-thumbnail・link-details・link-excerpt のいずれかを export した plugin.wasm か script.js が必要です"
                }
                Slot::Kinds => "item の kinds を使うには script.js が必要です",
                Slot::Inspect => {
                    "item の inspect を使うには、inspect を export した plugin.wasm が必要です"
                }
                Slot::Note => {
                    "note を使うには、code の render を export した plugin.wasm か script.js が必要です"
                }
                Slot::Folder => "folder を使うには script.js が必要です",
            }
            .into(),
        ));
    }
    if m.has(Type::Menu) && !p.exports(runtime::Role::Menu) {
        out.push(error(
            "menu を使うには、menu と run-menu を export した plugin.wasm が必要です".into(),
        ));
    }
    if m.has(Type::Hook) && !p.exports(runtime::Role::Hook) {
        out.push(error(
            "hook を使うには、hook を export した plugin.wasm が必要です".into(),
        ));
    }
    out
}

/// plugin.json の models。書き方の誤りは問題に足し、そのファイルは使わない。
fn models_of(m: &Manifest, problems: &mut Vec<Problem>) -> Vec<models::ModelDecl> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for d in &m.models {
        let bad = d.problem().or_else(|| {
            (!seen.insert(d.name.as_str()))
                .then(|| format!("models の「{}」が重複しています", d.name))
        });
        match bad {
            Some(text) => problems.push(error(text)),
            None => out.push(d.clone()),
        }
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
