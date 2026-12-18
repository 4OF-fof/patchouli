//! コアの窓の操作が返す形（`docs/core-protocol.md` の表）。コアは作りかけなので、欠けた欄は既定の値で読み、
//! 形の決まっていない欄は `Value` のまま持つ。

use serde::Deserialize;
use serde_json::{Map, Value};

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Status {
    pub version: String,
    pub debug: bool,
    pub startup: bool,
    pub pending: Value,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Library {
    pub id: String,
    pub name: String,
    pub path: String,
    pub secret: bool,
    pub open: bool,
    pub opening: bool,
    pub locked: bool,
    pub count: Option<f64>,
    pub size: Option<f64>,
    pub last_opened: Value,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Work {
    pub id: Value,
    pub kind: String,
    pub library: Option<String>,
    pub done: f64,
    pub total: f64,
    pub done_bytes: f64,
    /// 0 なら容量では数えない
    pub total_bytes: f64,
    pub state: String,
    pub error: Option<String>,
    pub at: Value,
    /// 実行中のものを中止できる
    pub cancelable: bool,
    /// 失敗したものをやり直せる
    pub retry: bool,
}

impl Work {
    /// 済んだ割合。容量で数えるものは容量で求める。総数が分からなければ None。
    pub fn fraction(&self) -> Option<f32> {
        [(self.done_bytes, self.total_bytes), (self.done, self.total)]
            .into_iter()
            .find(|(_, total)| *total > 0.0)
            .map(|(done, total)| (done / total) as f32)
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct WorkList {
    pub running: Vec<Work>,
    pub history: Vec<Work>,
}

/// つないだ口（`core.clients` の 1 件）。
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Conn {
    pub key: String,
    pub name: String,
    pub kind: String,
    pub allowed: bool,
    pub permissions: Vec<String>,
    /// ライブラリの ID の配列か `"*"`
    pub libraries: Value,
    /// 見せる秘匿ライブラリの ID の配列
    pub secret: Value,
    pub connected: bool,
    pub last: Value,
    /// 拡張機能が最後に接続してきたブラウザ
    pub browser: Option<String>,
}

impl Conn {
    pub fn all_libraries(&self) -> bool {
        match &self.libraries {
            Value::String(s) => s == "*",
            Value::Array(a) => a.iter().any(|v| v.as_str() == Some("*")),
            _ => false,
        }
    }

    pub fn has_library(&self, id: &str) -> bool {
        self.all_libraries() || ids(&self.libraries).iter().any(|x| x == id)
    }

    pub fn shows_secret(&self, id: &str) -> bool {
        match &self.secret {
            Value::Bool(b) => *b,
            v => ids(v).iter().any(|x| x == id),
        }
    }
}

/// ID の配列。文字列か `{ id }` の配列を読む。
pub fn ids(v: &Value) -> Vec<String> {
    match v {
        Value::Array(a) => a
            .iter()
            .filter_map(|x| match x {
                Value::String(s) => Some(s.clone()),
                Value::Object(o) => o.get("id").and_then(Value::as_str).map(str::to_owned),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Audit {
    pub at: Value,
    pub library: Option<String>,
    pub method: String,
    pub ids: Vec<Value>,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Plugin {
    pub id: String,
    pub name: String,
    pub version: String,
    pub enabled: bool,
    /// コアの実行ファイルに入っている標準プラグイン。
    pub builtin: bool,
    /// 開発中のフォルダから読んだもの。
    pub dev: bool,
    pub description: String,
    pub settings: Value,
    pub commands: Vec<PluginCommand>,
    pub conflicts: Value,
}

/// プラグインが使う外部ツール。fixed は設定で指定した場所、path は見つかった場所。
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct PluginCommand {
    pub name: String,
    pub description: String,
    pub optional: bool,
    pub path: Option<String>,
    pub fixed: Option<String>,
    pub version: Option<String>,
    pub problem: Option<PluginProblem>,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct PluginProblem {
    pub level: String,
    pub text: String,
}

/// プラグインの設定の欄。`[{ key, label, type, value, options }]` か `{ key: value }` のどちらでも読む。
pub struct PluginField {
    pub key: String,
    pub label: String,
    pub value: Value,
    pub options: Vec<Choice>,
}

impl Plugin {
    /// アンインストールできるか。ZIP から入れたものだけを外せる。
    pub fn removable(&self) -> bool {
        !self.builtin && !self.dev
    }

    pub fn fields(&self) -> Vec<PluginField> {
        match &self.settings {
            Value::Array(a) => a
                .iter()
                .filter_map(|f| {
                    let key = f.get("key")?.as_str()?.to_owned();
                    let label = f
                        .get("label")
                        .or_else(|| f.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(&key)
                        .to_owned();
                    let value = f
                        .get("value")
                        .or_else(|| f.get("default"))
                        .cloned()
                        .unwrap_or(Value::Null);
                    let options = f.get("options").map(choices).unwrap_or_default();
                    Some(PluginField {
                        key,
                        label,
                        value,
                        options,
                    })
                })
                .collect(),
            Value::Object(o) => o
                .iter()
                .map(|(k, v)| PluginField {
                    key: k.clone(),
                    label: k.clone(),
                    value: v.clone(),
                    options: Vec::new(),
                })
                .collect(),
            _ => Vec::new(),
        }
    }

    /// 重なった種類と、選べるプラグイン。`[{ key, plugins, chosen }]` か `{ key: [plugin] }` を読む。
    pub fn conflict_list(&self) -> Vec<Conflict> {
        conflicts(&self.conflicts)
    }
}

pub struct Conflict {
    pub key: String,
    pub plugins: Vec<String>,
    pub chosen: Option<String>,
}

pub fn conflicts(v: &Value) -> Vec<Conflict> {
    match v {
        Value::Array(a) => a
            .iter()
            .filter_map(|c| {
                Some(Conflict {
                    key: c.get("key")?.as_str()?.to_owned(),
                    plugins: ids(c.get("plugins").unwrap_or(&Value::Null)),
                    chosen: c.get("chosen").and_then(Value::as_str).map(str::to_owned),
                })
            })
            .collect(),
        Value::Object(o) => o
            .iter()
            .map(|(k, v)| Conflict {
                key: k.clone(),
                plugins: ids(v),
                chosen: None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct LogLine {
    pub time: Value,
    pub level: String,
    pub text: String,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Ai {
    pub enabled: bool,
    /// モデルを手元に持っているか。
    pub installed: bool,
    pub downloading: bool,
    /// モデル全体の大きさ（バイト）。
    pub size: f64,
    /// そのうち、これからダウンロードする大きさ（バイト）。
    pub need: f64,
    /// 最後のダウンロードに失敗した理由。始め直すと null に戻る。
    pub failed: Option<String>,
    /// AI が使える GPU の名前。空なら CPU で動く。モデルを入れる前は null。
    pub gpus: Option<Vec<String>>,
    /// 選んでいる GPU：auto・cpu か gpus の名前。
    pub gpu: String,
    /// タグの候補：confirm・off。
    pub suggest: String,
    /// 内容の検索。
    pub search: bool,
}

#[derive(Clone)]
pub struct Choice {
    pub value: Value,
    pub label: String,
}

fn choices(v: &Value) -> Vec<Choice> {
    match v {
        Value::Array(a) => a
            .iter()
            .filter_map(|x| match x {
                Value::Object(o) => {
                    let value = o
                        .get("id")
                        .or_else(|| o.get("value"))
                        .cloned()
                        .unwrap_or(Value::Null);
                    let label = o
                        .get("name")
                        .or_else(|| o.get("label"))
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .unwrap_or_else(|| plain(&value));
                    Some(Choice { value, label })
                }
                Value::Null => None,
                v => Some(Choice {
                    value: v.clone(),
                    label: plain(v),
                }),
            })
            .collect(),
        _ => Vec::new(),
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Setup {
    pub cli: Value,
    pub command: String,
    pub path: bool,
    pub skills: Value,
    pub extensions: Value,
}

impl Setup {
    /// skill を書き出すフォルダ。文字列か `{ dir }` の配列を読む。
    pub fn skill_dirs(&self) -> Vec<String> {
        list_of(&self.skills, "dir")
    }

    pub fn extension_ids(&self) -> Vec<String> {
        list_of(&self.extensions, "id")
    }
}

fn list_of(v: &Value, field: &str) -> Vec<String> {
    match v {
        Value::Array(a) => a
            .iter()
            .filter(|x| x.get("on").and_then(Value::as_bool) != Some(false))
            .filter_map(|x| match x {
                Value::String(s) => Some(s.clone()),
                Value::Object(o) => o.get(field).and_then(Value::as_str).map(str::to_owned),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct AskLibrary {
    pub id: String,
    pub name: String,
    pub secret: bool,
}

/// 接続の許可（connect）・権限の追加（permission）・秘匿ライブラリの解除（unlock）の確かめ。
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Ask {
    pub id: Value,
    pub kind: String,
    pub key: String,
    pub name: String,
    pub permissions: Vec<String>,
    pub libraries: Vec<AskLibrary>,
    pub library: Option<AskLibrary>,
    pub by: String,
    /// 拡張機能を動かしているブラウザ
    pub browser: Option<String>,
    /// 拡張機能の ID
    pub extension: Option<String>,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Notice {
    pub id: Value,
    pub level: String,
    pub text: String,
    pub count: Option<u64>,
    pub section: Option<String>,
}

/// 値を画面に出す文字列。
pub fn plain(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        v => v.to_string(),
    }
}

/// 日時。RFC 3339 の文字列か、UNIX 時刻（秒かミリ秒）を読む。
pub fn time(v: &Value) -> Option<String> {
    let ts = match v {
        Value::String(s) if s.is_empty() => return None,
        Value::String(s) => match s.parse::<jiff::Timestamp>() {
            Ok(t) => t,
            Err(_) => return Some(s.clone()),
        },
        Value::Number(n) => {
            let f = n.as_f64()?;
            if f <= 0.0 {
                return None;
            }
            if f > 1e11 {
                jiff::Timestamp::from_millisecond(f as i64).ok()?
            } else {
                jiff::Timestamp::from_second(f as i64).ok()?
            }
        }
        _ => return None,
    };
    let z = ts.to_zoned(jiff::tz::TimeZone::system());
    Some(z.strftime("%Y/%m/%d %H:%M").to_string())
}

pub fn size(bytes: f64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = bytes.max(0.0);
    let mut i = 0;
    while v >= 1024.0 && i < UNITS.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 {
        format!("{v:.0} {}", UNITS[i])
    } else {
        format!("{v:.1} {}", UNITS[i])
    }
}

pub fn count(v: f64) -> String {
    let n = v.max(0.0).round() as u64;
    let s = n.to_string();
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// `core.quit` の答えに残っている処理の数。
pub fn pending(v: &Value) -> u64 {
    match v.get("pending").unwrap_or(&Value::Null) {
        Value::Number(n) => n.as_u64().unwrap_or(0),
        Value::Array(a) => a.len() as u64,
        Value::Bool(true) => 1,
        _ => 0,
    }
}

pub type Settings = Map<String, Value>;
