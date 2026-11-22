use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;

use crate::Core;
use crate::library::shortcut;
use crate::net;
use crate::plugin::api::{ScriptCall, Target};
use crate::plugin::{self, CodeOut, Part, Reads, Runner, UiOwner, ViewOut};
use crate::session::{with, with_session};
use crate::thumb;

pub fn item_view(core: &Core, id: String) -> Result<Option<ViewOut>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    if t.plugins.by_link(&t.ext, Part::View) {
        return Ok(shortcut::url_of(&t.path).map(|url| ViewOut::Link { url }));
    }
    Ok(t.plugins.view(&t.ext))
}

#[derive(Serialize)]
pub struct Detail {
    label: String,
    value: String,
}

#[derive(Serialize)]
pub struct Details {
    size: u64,
    rows: Vec<Detail>,
    #[serde(skip_serializing_if = "Option::is_none")]
    script: Option<ScriptCall>,
    /// ショートカットが指す URL。URL ごとに受け持つものが行を作る。
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

pub fn rows_of(rows: Vec<(String, String)>) -> Vec<Detail> {
    rows.into_iter()
        .map(|(label, value)| Detail { label, value })
        .collect()
}

/// スクリプトが受け持つときは、行を作らずに script を返す（画面が作る）。
pub fn item_details(core: &Core, id: String) -> Result<Details, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let size = std::fs::metadata(&t.path)
        .map_err(|e| format!("{}: {e}", t.path.display()))?
        .len();
    if t.plugins.by_link(&t.ext, Part::Details) {
        return Ok(Details {
            size,
            rows: Vec::new(),
            script: None,
            url: shortcut::url_of(&t.path),
        });
    }
    if let Some(ui) = t.plugins.ui_of(&t.ext, Part::Details) {
        return Ok(Details {
            size,
            rows: Vec::new(),
            script: Some(ScriptCall {
                ui,
                items: vec![t.item()],
            }),
            url: None,
        });
    }
    let rows = t
        .run(|r, ext, path| r.details(ext, path))
        .unwrap_or_else(|e| {
            log::warn!("ファイルの詳細を足せない: {}: {e}", t.path.display());
            Vec::new()
        });
    Ok(Details {
        size,
        rows: rows_of(rows),
        script: None,
        url: None,
    })
}

pub fn item_decoded(core: &Core, id: String) -> Result<Vec<u8>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let keep = t
        .plugins
        .keeps_decoded(&t.ext)
        .and_then(|(plugin, format)| {
            let dir = thumb::decoded_dir(&t.thumbs, plugin, format);
            thumb::path_for(&dir, &t.id, &t.path, &Reads::new())
        });
    if let Some(png) = keep.as_ref().and_then(|p| std::fs::read(p).ok()) {
        return Ok(png);
    }
    let png = t.run(|r, ext, path| r.decode(ext, path))?;
    if let Some(out) = keep {
        thumb::keep(&out, &png);
    }
    Ok(png)
}

/// plugin が None のときは、本体（どの links にも当てはまらない URL の OGP など）が取りに行く。
pub fn plugin_fetch(core: &Core, plugin: Option<String>, url: String) -> Result<Vec<u8>, String> {
    let cur = core.current();
    let url = net::parse(&url)?;
    let plugins = with_session(cur, |s| Ok(Arc::clone(&s.plugins)))?;
    let allow =
        move |u: &net::Url| plugins.may_fetch(plugin.as_deref(), u.host_str().unwrap_or_default());
    allow(&url)?;
    net::fetch(&url, allow)
}

pub fn wasm_details(core: &Core, id: String) -> Result<Vec<Detail>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    Ok(rows_of(t.run(|r, ext, path| r.details(ext, path))?))
}

pub fn plugin_read(core: &Core, id: String, offset: u64, length: u32) -> Result<Vec<u8>, String> {
    let cur = core.current();
    let path = with(cur, |l| Ok(l.file(&id)?.0.to_owned()))?;
    plugin::read(&path, offset, length)
}

pub fn plugin_call(
    core: &Core,
    id: String,
    part: Part,
    plugin: Option<String>,
    method: String,
    args: String,
    owner: Option<String>,
) -> Result<String, String> {
    let cur = core.current();
    // 右クリックメニューは拡張子の担当と別に決まるので、受け持つプラグインを画面から受け取る
    let menu = (part == Part::Menu)
        .then(|| owner.ok_or("右クリックメニューのプラグインが指定されていません"))
        .transpose()?;
    let t = if menu.is_some() {
        Target::any(cur, &id)?
    } else {
        Target::of(cur, &id)?
    };
    let note = t.note;
    let (r, reads) = t.run(|r, ext, path| {
        r.reading(|r| {
            let owner = match menu.as_deref() {
                Some(plugin) => UiOwner::Menu { plugin, note },
                None => UiOwner::Format(part),
            };
            r.call_ui(ext, owner, path, plugin.as_deref(), &method, &args)
        })
    });
    // 呼んでいるあいだにライブラリを開き直していたら、読んだ設定は残さない
    if part == Part::Thumbnail
        && let Some(s) = cur.lock().as_mut()
        && Arc::ptr_eq(&s.plugins, &t.plugins)
    {
        s.ui_reads.entry(id).or_default().extend(reads);
    }
    r
}

/// ノートのコードブロックを WASM で描く。SVG は UTF-8 の文字、PNG はそのままで返し、画面は先頭のバイトで見分ける
/// （PNG の先頭の 0x89 は、UTF-8 の文字の先頭にならない）。
pub fn render_code(
    core: &Core,
    plugin: String,
    lang: String,
    source: String,
) -> Result<Vec<u8>, String> {
    let cur = core.current();
    let (runner, plugins) =
        with_session(cur, |s| Ok((Arc::clone(&s.runner), Arc::clone(&s.plugins))))?;
    let render = |r: &mut Runner| r.render_code(&plugin, &lang, &source);
    let out = match runner.try_lock() {
        Ok(mut r) => render(&mut r),
        Err(_) => render(&mut Runner::new(plugins)),
    }?;
    Ok(match out {
        CodeOut::Svg(s) => s.into_bytes(),
        CodeOut::Png(b) => b,
    })
}

pub fn plugin_data(core: &Core, plugin: String, key: String) -> Result<Option<String>, String> {
    let cur = core.current();
    with_session(cur, |s| s.plugins.data_of(&plugin, &key))
}

pub fn set_plugin_data(
    core: &Core,
    plugin: String,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    let cur = core.current();
    with_session(cur, |s| s.plugins.set_data_of(&plugin, &key, value))
}

pub fn plugin_settings(
    core: &Core,
    plugin: String,
) -> Result<serde_json::Map<String, Value>, String> {
    let cur = core.current();
    with_session(cur, |s| {
        s.plugins
            .settings_of(&plugin)
            .ok_or_else(|| format!("プラグイン「{plugin}」は有効ではありません"))
    })
}

/// plugin: の URL のパスが指すファイルの中身と種類。ないものは None。
pub fn plugin_file(core: &Core, uri_path: &str) -> Option<(Vec<u8>, &'static str)> {
    let (id, rest) = plugin::files::split(uri_path)?;
    let body = core
        .current()
        .0
        .lock()
        .ok()
        .and_then(|g| g.as_ref()?.plugins.file(&id, &rest))?;
    Some((body, plugin::files::mime_of(std::path::Path::new(&rest))))
}
