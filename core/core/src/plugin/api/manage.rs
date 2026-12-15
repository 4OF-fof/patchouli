//! プラグインの管理。プラグインは PC ごとに入れ、記録・設定・データは全ライブラリで共通にする。
//! 変えたら、開いているライブラリのそれぞれでプラグインを読み直す。

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::ai::content;
use crate::background::{self, Scene};
use crate::library::{self, StoredItem};
use crate::plugin::record::{self, Source};
use crate::plugin::{self, Part, Registry, Runner, install};
use crate::store::vault;
use crate::{settings, thumb};

use crate::Core;
use crate::plugin::api::{dev_places, installed_dir, plugin_home};
use crate::session::with_session;
use crate::thumb::api::{make_thumbs, plan_thumbs, reads_now, spawn_thumbs, tell_thumb};

/// PC に入れたプラグインを読む。
fn open_registry(core: &Core) -> (Registry, Vec<String>) {
    Registry::open(
        &plugin_home(core),
        &installed_dir(core),
        dev_places(core).as_ref(),
    )
}

/// core のライブラリのプラグインを読み直す。core は 1 つのライブラリに絞ったもの。
pub fn reload_plugins(core: &Core, wait: bool) -> Result<library::Opened, String> {
    let cur = core.current();
    let (root, old) = with_session(cur, |s| {
        Ok((s.lib.root().to_owned(), Arc::clone(&s.plugins)))
    })?;
    // 待たないときは、動いているプラグインのコードも止める
    if !wait {
        old.stop();
    }
    background::halt(core, Scene::Plugins { wait }, Duration::MAX);
    old.stop();
    let (plugins, problems) = open_registry(core);
    let plugins = Arc::new(plugins);
    let since = std::time::SystemTime::now();
    let (mut opened, thumbs, cache) = with_session(cur, |s| {
        s.lib.set_plugins(Arc::clone(&plugins));
        let mut opened = s.lib.snapshot()?;
        opened.library = Some(s.library.clone());
        opened.secret = vault::mounted(&root);
        s.plugins = Arc::clone(&plugins);
        s.runner = Arc::new(Mutex::new(Runner::new(Arc::clone(&plugins))));
        s.problems.clone_from(&problems);
        Ok((opened, s.thumbs.clone(), s.lib.cache()))
    })?;
    let job = plan_thumbs(&plugins, &thumbs, &cache, &mut opened.items);
    let all_found = job.2;
    spawn_thumbs(core, &plugins, &cache, &thumbs, job, all_found, since);
    plugin::inspect::plan(core);
    if settings::auto_tag(core).unwrap_or(false) {
        content::collect(core, &plugins, &opened.items, &thumbs);
    }
    opened.problems.extend(problems);
    Ok(opened)
}

/// 開いているライブラリのすべてで、プラグインを読み直す。
pub(crate) fn reload_all(core: &Core) {
    for at in core.libraries() {
        if let Err(e) = reload_plugins(&at, false) {
            log::warn!("プラグインを読み直せない: {e}");
        }
        at.emit(
            patchouli_proto::event::LIBRARY_CHANGED,
            serde_json::json!({ "reset": true }),
        );
    }
}

/// 裏で作っているか、作るのを待っているものの ID と、ライブラリを確かめ直しているか。変わったら news で知らせる。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    pub(crate) thumbnails: Vec<String>,
    /// 編集のたびに作り直しているサムネイル。thumbnails には入れない。
    pub(crate) quiet_thumbnails: Vec<String>,
    pub(crate) waveforms: Vec<String>,
    pub(crate) inspections: Vec<String>,
    pub(crate) checking: bool,
}

/// core のライブラリの裏の処理。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn plugin_work(core: &Core) -> Work {
    Work {
        thumbnails: thumb::pending_items(core),
        quiet_thumbnails: thumb::pending_quiet(core),
        waveforms: thumb::pending_waves(core),
        inspections: plugin::inspect::pending(core),
        checking: library::api::checking(core),
    }
}

/// core のライブラリの裏の処理を止める。ライブラリに絞っていなければ、すべてのライブラリのもの。
/// part がなければ、サムネイル・波形・inspect のすべてを止める。
pub fn stop_plugin_work(core: &Core, part: Option<Part>) {
    match part {
        Some(Part::Thumbnail) => thumb::stop_thumbs(core),
        Some(Part::Waveform) => thumb::stop_waves(core),
        Some(Part::Inspect) => plugin::inspect::stop(core),
        _ => {
            thumb::stop_thumbs(core);
            thumb::stop_waves(core);
            plugin::inspect::stop(core);
        }
    }
}

pub fn plugins(core: &Core) -> Result<plugin::PluginReport, String> {
    let at = core.libraries().into_iter().next();
    let plugins = match &at {
        Some(at) => with_session(at.current(), |s| Ok(Arc::clone(&s.plugins)))?,
        None => Arc::new(open_registry(core).0),
    };
    Ok(plugins.report())
}

/// zip のプラグインを入れて有効にする。同じ ID のものが入っていれば置き換える。
pub fn install_zip(core: &Core, zip: &Path) -> Result<plugin::PluginStatus, String> {
    let dir = installed_dir(core);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let staged = install::stage(zip, &dir, &plugin::builtin_ids())?;
    let shown = staged.preview();
    install::place(&staged, &dir)?;
    record::update(&plugin_home(core), |r| {
        let e = r.plugins.entry(staged.manifest.id.clone()).or_default();
        e.version = Some(staged.manifest.version.clone());
        e.source = Some(Source::Local(zip.to_owned()));
        e.hash = Some(staged.hash.clone());
        if e.installed == 0 {
            e.installed = record::now_ms();
        }
        e.disabled = false;
    })?;
    reload_all(core);
    Ok(shown)
}

pub fn set_plugin_enabled(core: &Core, id: &str, enabled: bool) -> Result<(), String> {
    let home = plugin_home(core);
    let builtin = plugin::builtin_ids().iter().any(|b| b == id);
    let record = record::Record::read(&record::path(&home))?;
    let dev = !builtin && !record.plugins.contains_key(id);
    record::update(&home, |r| {
        if builtin {
            if enabled {
                r.plugins.remove(id);
            } else {
                r.plugins.entry(id.to_owned()).or_default().disabled = true;
            }
        } else if !dev {
            if let Some(e) = r.plugins.get_mut(id) {
                e.disabled = !enabled;
            }
        } else if enabled {
            r.dev.insert(id.to_owned());
        } else {
            r.dev.remove(id);
        }
    })?;
    reload_all(core);
    Ok(())
}

pub fn remove_plugin(core: &Core, id: &str) -> Result<(), String> {
    install::check_id(id)?;
    if plugin::builtin_ids().iter().any(|b| b == id) {
        return Err(format!("プラグイン「{id}」は本体の機能なので外せません"));
    }
    let home = plugin_home(core);
    record::update(&home, |r| {
        r.plugins.remove(id);
        r.dev.remove(id);
    })?;
    record::forget(&home, id)?;
    for at in core.libraries() {
        if let Ok(old) = with_session(at.current(), |s| Ok(Arc::clone(&s.plugins))) {
            old.stop();
        }
    }
    let dir = installed_dir(core).join(id);
    if dir.exists() {
        crate::store::remove_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    reload_all(core);
    Ok(())
}

/// 外部ツールの場所を指定する。path がなければ指定を消し、PATH から探す。
pub fn set_command(core: &Core, name: &str, path: Option<&Path>) -> Result<(), String> {
    if !plugin::commands::valid(name) {
        return Err(format!("外部ツール名「{name}」の形式が正しくありません"));
    }
    if let Some(p) = path.filter(|p| !p.is_file()) {
        return Err(format!("ファイル「{}」が見つかりません", p.display()));
    }
    let mut paths = settings::core_settings(core)?.command_paths;
    match path {
        Some(p) => paths.insert(name.to_owned(), p.to_owned()),
        None => paths.remove(name),
    };
    settings::set_core_settings(core, &serde_json::json!({ "commandPaths": paths }))
}

/// 設定を変え、その設定を読んで作ったサムネイルを、開いているライブラリのそれぞれで作り直す。
pub fn set_plugin_setting(core: &Core, id: &str, key: &str, value: Value) -> Result<(), String> {
    let libraries = core.libraries();
    if libraries.is_empty() {
        let (r, _) = open_registry(core);
        return r.set_setting(id, key, &value);
    }
    for at in libraries {
        set_setting_at(&at, id, key, &value)?;
    }
    Ok(())
}

fn set_setting_at(core: &Core, id: &str, key: &str, value: &Value) -> Result<(), String> {
    let cur = core.current();
    let (plugins, thumbs, cache) = with_session(cur, |s| {
        Ok((Arc::clone(&s.plugins), s.thumbs.clone(), s.lib.cache()))
    })?;
    plugins.set_setting(id, key, value)?;
    let reads = cache.thumb_reads()?;
    if !reads.values().any(|r| r.contains_key(key)) {
        return Ok(());
    }
    let mut items: Vec<StoredItem> = cache
        .rows()?
        .into_values()
        .map(|r| r.item)
        .filter(|it| {
            plugins.thumb_owner(&it.ext) == Some(id)
                && reads.get(&it.id).is_some_and(|r| r.contains_key(key))
        })
        .collect();
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    // 前の値に戻したときなど、いまの値で作ったものが残っていれば、作り直さずにそれへ切り替える
    for it in &items {
        if let (Some(file), Some(size)) = (&it.thumb, it.width.zip(it.height)) {
            let now = reads_now(&plugins, reads.get(&it.id), &it.ext);
            tell_thumb(core, &cache, &it.id, &it.file, file, size, &now);
        }
    }
    if !jobs.is_empty() {
        make_thumbs(core, &plugins, &cache, jobs);
    }
    Ok(())
}

/// 重なったときに使うプラグインを選ぶ。key は「種類:値」（files:png など）。plugin が空なら選んだものを消し、既定の順に戻す。
pub fn choose(core: &Core, key: &str, plugin: &str) -> Result<(), String> {
    let (kind, value) = key
        .split_once(':')
        .ok_or_else(|| format!("「{key}」は「種類:値」の形で指定してください"))?;
    let slot = plugin::SLOTS
        .iter()
        .find(|s| s.key() == kind)
        .ok_or_else(|| format!("種類「{kind}」はありません"))?;
    if !plugin.is_empty() {
        install::check_id(plugin)?;
    }
    record::update(&plugin_home(core), |r| {
        let m = r.choices.entry(slot.key().to_owned()).or_default();
        if plugin.is_empty() {
            m.remove(value);
        } else {
            m.insert(value.to_owned(), plugin.to_owned());
        }
        if m.is_empty() {
            r.choices.remove(slot.key());
        }
    })?;
    reload_all(core);
    Ok(())
}
