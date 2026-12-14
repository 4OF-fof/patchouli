//! プラグインが plugin.json の icons に書いた SVG。画面は形だけを使い、文字色で塗る。

use std::collections::BTreeMap;
use std::sync::OnceLock;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use regex::Regex;

use super::{Manifest, files, logs};

/// 1 ファイルの大きさの上限（バイト）。
pub const ICON_MAX: usize = 16 * 1024;

/// icons の SVG を確かめ、名前 → data URL にする。使えないものは除き、その理由を返す。
pub fn read(
    m: &Manifest,
    read: impl Fn(&str) -> Option<Vec<u8>>,
) -> (BTreeMap<String, String>, Vec<String>) {
    let mut out = BTreeMap::new();
    let mut errors = Vec::new();
    for (name, rel) in &m.icons {
        match check(rel, &read) {
            Ok(url) => {
                out.insert(name.clone(), url);
            }
            Err(e) => errors.push(format!("アイコン「{name}」：{e}")),
        }
    }
    (out, errors)
}

/// read と同じで、使えないものをプラグインのログに出す。
pub fn load(m: &Manifest, read: impl Fn(&str) -> Option<Vec<u8>>) -> BTreeMap<String, String> {
    let (out, errors) = self::read(m, read);
    for e in errors {
        logs::warn(&m.id, &e);
    }
    out
}

fn check(rel: &str, read: impl Fn(&str) -> Option<Vec<u8>>) -> Result<String, String> {
    let path = files::normal(rel)
        .filter(|p| p.to_ascii_lowercase().ends_with(".svg"))
        .ok_or_else(|| {
            format!("「{rel}」は無効です（パッケージ内の .svg ファイルを指定してください）")
        })?;
    let body = read(&path).ok_or_else(|| format!("{path} が見つかりません"))?;
    if body.len() > ICON_MAX {
        return Err(format!("{path} が 16 KB を超えています"));
    }
    let text =
        std::str::from_utf8(&body).map_err(|_| format!("{path} の読み込みに失敗しました"))?;
    if square_svg(text).is_none() {
        return Err(format!(
            "{path} のルート要素が、正方形の viewBox を持つ <svg> ではありません"
        ));
    }
    Ok(format!(
        "data:image/svg+xml;base64,{}",
        STANDARD.encode(&body)
    ))
}

/// ルートの要素が <svg> で、viewBox が正方形か。
fn square_svg(text: &str) -> Option<()> {
    let mut rest = text.trim_start_matches('\u{feff}');
    loop {
        rest = rest.trim_start();
        rest = if let Some(r) = rest.strip_prefix("<?") {
            r.split_once("?>")?.1
        } else if let Some(r) = rest.strip_prefix("<!--") {
            r.split_once("-->")?.1
        } else if let Some(r) = rest.strip_prefix("<!") {
            r.split_once('>')?.1
        } else {
            break;
        };
    }
    let tag = rest.strip_prefix("<svg")?;
    if !tag.starts_with(|c: char| c.is_whitespace() || c == '>' || c == '/') {
        return None;
    }
    let head = &tag[..tag.find('>')?];
    static VIEW_BOX: OnceLock<Regex> = OnceLock::new();
    let re = VIEW_BOX.get_or_init(|| {
        Regex::new(r#"(?:^|\s)viewBox\s*=\s*(?:"([^"]*)"|'([^']*)')"#).expect("viewBox の正規表現")
    });
    let c = re.captures(head)?;
    let v: Vec<f64> = c
        .get(1)
        .or_else(|| c.get(2))?
        .as_str()
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|s| !s.is_empty())
        .map(str::parse)
        .collect::<Result<_, _>>()
        .ok()?;
    let [_, _, w, h] = v[..] else { return None };
    (w > 0.0 && (w - h).abs() < 1e-9).then_some(())
}
