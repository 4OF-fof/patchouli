use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::Core;
use crate::framed;
use crate::library::cache::ItemFilter;
use crate::library::{Place, shortcut};
use crate::net;
use crate::plugin::api::menu::add_from_call;
use crate::plugin::api::{Found, Target, env_of, found};
use crate::plugin::{self, CodeOut, Part, Reads, Runner, TargetFile, ViewOut, inspect};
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

pub fn rows_of(rows: Vec<(String, String)>) -> Vec<Detail> {
    rows.into_iter()
        .map(|(label, value)| Detail { label, value })
        .collect()
}

#[derive(Serialize)]
pub struct Details {
    size: u64,
    rows: Vec<plugin::Row>,
    /// ショートカットが指す URL。
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

/// プラグインの details の行。写しにあればそれを使う。
/// ショートカットの行は、URL を受け持つ link のプラグインの link-details か、本体がページの OGP から作り、開くたびに裏で取り直す。
pub fn item_details(core: &Core, id: String) -> Result<Details, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let m = crate::store::metadata(&t.path).map_err(|e| format!("{}: {e}", t.path.display()))?;
    let size = if m.is_dir() {
        crate::library::folder::stamp(&t.path).1
    } else {
        m.len()
    };
    let url = t
        .plugins
        .by_link(&t.ext, Part::Details)
        .then(|| shortcut::url_of(&t.path))
        .flatten();
    let (cache, it) = with_session(cur, |s| {
        let it = s
            .lib
            .stored(&id)?
            .map(|it| inspect::Subject::of(&s.lib, it));
        Ok((s.lib.cache(), it))
    })?;
    let rows = it.map_or_else(
        || Ok(Vec::new()),
        |it| t.runner(|r| inspect::details_rows(core, r, &cache, &it)),
    );
    Ok(Details {
        size,
        rows: rows.unwrap_or_else(|e| {
            log::warn!("詳細を足せない: {}: {e}", t.path.display());
            Vec::new()
        }),
        url,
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

/// 素材の画面のスクリプトから、WASM の call を呼ぶ。id は開いている素材、plugin は依存先を呼ぶときのプラグイン。
/// 作ったものは開いている素材と同じ場所に置く。
pub fn plugin_call(
    core: &Core,
    id: String,
    plugin: Option<String>,
    method: String,
    args: String,
) -> Result<String, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let found = with(cur, |l| found(l, std::slice::from_ref(&id)))?;
    let env = env_of(core, &t.thumbs);
    let (out, ran) = t.runner(|r| {
        r.set_env(Some(env));
        let res = r.format_call(&found[0].file(), plugin.as_deref(), &method, &args);
        r.set_env(None);
        res
    })?;
    add_from_call(core, std::slice::from_ref(&id), None, ran)?;
    Ok(out)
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

/// 画面と詳細欄の節のスクリプトから、WASM の call を呼ぶ。items は targets に渡す項目。
/// 作ったものは place に置き、なければ items の先頭と同じ場所に置く。
pub fn page_call(
    core: &Core,
    plugin: String,
    method: String,
    args: String,
    items: Vec<String>,
    place: Option<Place>,
) -> Result<String, String> {
    let cur = core.current();
    let (runner, plugins, thumbs, found) = with_session(cur, |s| {
        Ok((
            Arc::clone(&s.runner),
            Arc::clone(&s.plugins),
            s.thumbs.clone(),
            found(&s.lib, &items)?,
        ))
    })?;
    let files: Vec<TargetFile> = found.iter().map(Found::file).collect();
    let env = env_of(core, &thumbs);
    let call = |r: &mut Runner| {
        r.set_env(Some(Arc::clone(&env)));
        let out = r.page_call(&plugin, &files, &method, &args);
        r.set_env(None);
        out
    };
    let (out, ran) = match runner.try_lock() {
        Ok(mut r) => call(&mut r),
        Err(_) => call(&mut Runner::new(plugins)),
    }?;
    add_from_call(core, &items, place, ran)?;
    Ok(out)
}

/// 素材の詳細欄に足す、プラグインの inspect の節。
pub fn item_inspections(core: &Core, id: String) -> Result<Vec<inspect::Section>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let (cache, it) = with_session(cur, |s| {
        let it = s
            .lib
            .stored(&id)?
            .map(|it| inspect::Subject::of(&s.lib, it));
        Ok((s.lib.cache(), it))
    })?;
    let it = it.ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))?;
    t.runner(|r| inspect::sections(r, &cache, &it))
}

/// 素材の ID ごとの、プラグインの details と inspect が詳細欄の行に付けた絞り込みの値。
pub fn item_filters(core: &Core) -> Result<HashMap<String, Vec<ItemFilter>>, String> {
    with_session(core.current(), |s| Ok(s.lib.cache()))?.item_filters(None)
}

pub fn start_job(
    core: &Core,
    plugin: String,
    name: String,
    args: String,
    place: crate::library::Place,
    opts: plugin::jobs::JobOptions,
) -> Result<u64, String> {
    if place.folder.is_some() {
        with(core.current(), |l| l.place_dir(&place).map(drop))?;
    }
    plugin::jobs::start(core, plugin, name, args, place, opts)
}

pub fn stop_job(core: &Core, id: u64) -> Result<(), String> {
    plugin::jobs::stop(core, id)
}

pub fn jobs() -> Vec<plugin::jobs::JobStatus> {
    plugin::jobs::list()
}

pub fn plugin_data(core: &Core, plugin: String, key: String) -> Result<Option<String>, String> {
    let plugins = with_session(core.current(), |s| Ok(Arc::clone(&s.plugins)))?;
    plugins.data_of(&plugin, &key)
}

pub fn set_plugin_data(
    core: &Core,
    plugin: String,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    let plugins = with_session(core.current(), |s| Ok(Arc::clone(&s.plugins)))?;
    plugins.set_data_of(&plugin, &key, value)
}

pub fn plugin_settings(
    core: &Core,
    plugin: String,
) -> Result<serde_json::Map<String, Value>, String> {
    let plugins = with_session(core.current(), |s| Ok(Arc::clone(&s.plugins)))?;
    plugins
        .settings_of(&plugin)
        .ok_or_else(|| format!("プラグイン「{plugin}」は有効ではありません"))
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
    let plugins = core
        .current()
        .0
        .lock()
        .ok()
        .and_then(|g| Some(Arc::clone(&g.as_ref()?.plugins)))?;
    let body = plugins.file(&id, &rest)?;
    Some((body, plugin::files::mime_of(std::path::Path::new(&rest))))
}
