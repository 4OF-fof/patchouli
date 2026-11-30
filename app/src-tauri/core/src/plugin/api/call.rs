use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::Core;
use crate::framed;
use crate::library::shortcut;
use crate::link;
use crate::net;
use crate::plugin::api::{Target, env_of};
use crate::plugin::{self, CodeOut, Part, Reads, Runner, UiOwner, ViewOut};
use crate::session::{with, with_session};
use crate::thumb;

pub fn item_view(core: &Core, id: String) -> Result<Option<ViewOut>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    if t.plugins.by_link(&t.ext, Part::View) {
        return Ok(shortcut::url_of(&t.path).map(|url| ViewOut::Link { url }));
    }
    let media = with_session(cur, |s| s.lib.thumb_info(&id))?.and_then(|i| i.media);
    Ok(t.plugins.view(&t.ext, media))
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
    /// ショートカットが指す URL。
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

pub fn rows_of(rows: Vec<(String, String)>) -> Vec<Detail> {
    rows.into_iter()
        .map(|(label, value)| Detail { label, value })
        .collect()
}

/// ショートカットの行は、URL を受け持つ link のプラグインの link-details か、本体がページの OGP から作る。
pub fn item_details(core: &Core, id: String) -> Result<Details, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let size = crate::store::metadata(&t.path)
        .map_err(|e| format!("{}: {e}", t.path.display()))?
        .len();
    if t.plugins.by_link(&t.ext, Part::Details) {
        let url = shortcut::url_of(&t.path);
        let rows = url.as_deref().map_or_else(Vec::new, |u| {
            link_rows(&t.plugins, u).unwrap_or_else(|e| {
                log::warn!("URL の詳細を足せない: {u}: {e}");
                Vec::new()
            })
        });
        return Ok(Details {
            size,
            rows: rows_of(rows),
            url,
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
        url: None,
    })
}

fn link_rows(plugins: &Arc<plugin::Registry>, url: &str) -> Result<Vec<(String, String)>, String> {
    match Runner::new(Arc::clone(plugins)).link_details(url) {
        Some(rows) => rows,
        None => Ok(link::rows(&link::page(url)?)),
    }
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
    if let Some(png) = keep.as_ref().and_then(|p| crate::store::read(p).ok()) {
        return Ok(png);
    }
    let png = t.run(|r, ext, path| r.decode(ext, path))?;
    if let Some(out) = keep {
        thumb::keep(&out, &png);
    }
    Ok(png)
}

/// スクリプトの fetch で送るもの。method を省略すると GET。
#[derive(Deserialize)]
struct FetchAsk {
    plugin: String,
    url: String,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    headers: Vec<(String, String)>,
    /// 打ち切るまでの時間（ミリ秒）。スクリプトからは小数や u32 の範囲の外の値も届くので、as で範囲に収める。
    #[serde(default)]
    timeout: Option<f64>,
}

#[derive(Serialize)]
struct FetchAnswer {
    #[serde(flatten)]
    head: net::Head,
    /// 名前は小文字。同じ名前が複数あれば「, 」でつなぐ。
    headers: BTreeMap<String, String>,
}

/// スクリプトの fetch。framed の形で、頭の FetchAsk と本文を受け取り、頭の FetchAnswer と本文を返す。
pub fn plugin_fetch(core: &Core, body: &[u8]) -> Result<Vec<u8>, String> {
    let (ask, sent): (FetchAsk, &[u8]) = framed::split(body)?;
    let method = match ask
        .method
        .as_deref()
        .unwrap_or("GET")
        .to_ascii_uppercase()
        .as_str()
    {
        "GET" => net::Method::Get,
        "POST" => net::Method::Post,
        "PUT" => net::Method::Put,
        "PATCH" => net::Method::Patch,
        "DELETE" => net::Method::Delete,
        m => return Err(format!("メソッド「{m}」は使えません")),
    };
    if method == net::Method::Get && !sent.is_empty() {
        return Err("GET では本文を送れません".into());
    }
    let cur = core.current();
    let url = net::parse(&ask.url)?;
    let plugins = with_session(cur, |s| Ok(Arc::clone(&s.plugins)))?;
    let allow = |u: &net::Url| plugins.may_fetch(&ask.plugin, u.host_str().unwrap_or_default());
    allow(&url)?;
    let r = net::send(
        &net::Request {
            method,
            url: &url,
            headers: &ask.headers,
            body: (method != net::Method::Get).then_some(sent),
            timeout: net::timeout_of(ask.timeout.map(|t| t as u32)),
        },
        allow,
    )?;
    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in r.headers {
        headers
            .entry(k.to_ascii_lowercase())
            .and_modify(|x| {
                x.push_str(", ");
                x.push_str(&v);
            })
            .or_insert(v);
    }
    framed::join(
        &FetchAnswer {
            head: r.head,
            headers,
        },
        &r.body,
    )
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
    t.run(|r, ext, path| {
        let owner = match menu.as_deref() {
            Some(plugin) => UiOwner::Menu { plugin, note },
            None => UiOwner::Format,
        };
        r.call_ui(ext, owner, path, plugin.as_deref(), &method, &args)
    })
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

/// page の画面と inspect の節のスクリプトから、WASM の page-call を呼ぶ。
pub fn page_call(
    core: &Core,
    plugin: String,
    method: String,
    args: String,
) -> Result<String, String> {
    let cur = core.current();
    let (runner, plugins, thumbs) = with_session(cur, |s| {
        Ok((
            Arc::clone(&s.runner),
            Arc::clone(&s.plugins),
            s.thumbs.clone(),
        ))
    })?;
    let env = env_of(core, &thumbs);
    let call = |r: &mut Runner| {
        r.set_env(Some(Arc::clone(&env)));
        let out = r.page_call(&plugin, &method, &args);
        r.set_env(None);
        out
    };
    match runner.try_lock() {
        Ok(mut r) => call(&mut r),
        Err(_) => call(&mut Runner::new(plugins)),
    }
}

/// 素材の詳細欄に足す、プラグインの inspect の節。
pub fn item_inspections(core: &Core, id: String) -> Result<Vec<plugin::inspect::Section>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let cache = with_session(cur, |s| Ok(s.lib.cache()))?;
    t.runner(|r| plugin::inspect::sections(r, &cache, &t.ext, &t.path))
}

pub fn start_job(
    core: &Core,
    plugin: String,
    name: String,
    args: String,
    place: crate::library::Place,
    lane: Option<String>,
    targets: Vec<String>,
) -> Result<u64, String> {
    if let Some(id) = &place.project {
        with(core.current(), |l| l.project(id).map(drop))?;
    }
    plugin::jobs::start(core, plugin, name, args, place, lane, targets)
}

pub fn stop_job(core: &Core, id: u64) -> Result<(), String> {
    plugin::jobs::stop(core, id)
}

pub fn jobs() -> Vec<plugin::jobs::JobStatus> {
    plugin::jobs::list()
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

fn models_of(core: &Core, plugin: &str) -> Result<Vec<plugin::models::ModelDecl>, String> {
    with_session(core.current(), |s| {
        s.plugins
            .models_of(plugin)
            .ok_or_else(|| format!("プラグイン「{plugin}」は有効ではありません"))
    })
}

pub fn plugin_models(core: &Core, plugin: String) -> Result<plugin::models::State, String> {
    Ok(plugin::models::state(&plugin, &models_of(core, &plugin)?))
}

pub fn download_plugin_models(core: &Core, plugin: String) -> Result<(), String> {
    let decls = models_of(core, &plugin)?;
    plugin::models::download(core, &plugin, &decls)
}

pub fn cancel_plugin_models(plugin: String) {
    plugin::models::cancel(&plugin);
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
