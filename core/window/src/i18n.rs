//! 画面の文言。言語ごとの表（`locales/<言語>.toml`）を埋め込み、鍵で引く。

use std::collections::HashMap;
use std::sync::OnceLock;

use gpui::SharedString;

const JA: &str = include_str!("../locales/ja.toml");

fn table() -> &'static HashMap<String, SharedString> {
    static TABLE: OnceLock<HashMap<String, SharedString>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut out = HashMap::new();
        if let Ok(root) = JA.parse::<toml::Table>() {
            flatten("", &root, &mut out);
        }
        out
    })
}

fn flatten(prefix: &str, t: &toml::Table, out: &mut HashMap<String, SharedString>) {
    for (k, v) in t {
        let key = if prefix.is_empty() {
            k.clone()
        } else {
            format!("{prefix}.{k}")
        };
        match v {
            toml::Value::Table(t) => flatten(&key, t, out),
            toml::Value::String(s) => {
                out.insert(key, s.clone().into());
            }
            _ => {}
        }
    }
}

/// 鍵の文言。表になければ鍵をそのまま返す。
pub fn t(key: &str) -> SharedString {
    table()
        .get(key)
        .cloned()
        .unwrap_or_else(|| SharedString::from(key.to_owned()))
}

/// 表にあれば Some。種類の名前など、表にないときは元の値を出すものに使う。
pub fn try_t(key: &str) -> Option<SharedString> {
    table().get(key).cloned()
}

/// `{name}` の形の差し込みを埋める。
pub fn tf(key: &str, args: &[(&str, &str)]) -> SharedString {
    let mut s = t(key).to_string();
    for (name, value) in args {
        s = s.replace(&format!("{{{name}}}"), value);
    }
    s.into()
}
