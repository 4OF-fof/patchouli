use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::ai::content;
use crate::background::{self, Scene};
use crate::library::{self, StoredItem};
use crate::plugin::record::{self, Source};
use crate::plugin::{self, Part, Registry, Runner, hooks, install};
use crate::store::vault;
use crate::{settings, thumb};

use crate::Core;
use crate::plugin::api::{dev_places, make_plugin_dir, plugin_dir, remove_plugins};
use crate::session::{Current, root_of, with_session};
use crate::thumb::api::{make_thumbs, plan_thumbs, reads_now, spawn_thumbs, tell_thumb};
use crate::tidy::unused_plugins_of;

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
    let (plugins, problems) =
        Registry::open(&root, &plugin_dir(core, &root)?, dev_places(core).as_ref());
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

/// 裏で作っているか、作るのを待っているものの ID と、ライブラリを確かめ直しているか。変わったら news で知らせる。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    thumbnails: Vec<String>,
    /// 編集のたびに作り直しているサムネイル。thumbnails には入れない。
    quiet_thumbnails: Vec<String>,
    waveforms: Vec<String>,
    inspections: Vec<String>,
    /// フックを待っているものと、いま渡しているもの。
    hooks: Vec<String>,
    checking: bool,
}

pub fn plugin_work() -> Work {
    Work {
        thumbnails: thumb::pending_items(),
        quiet_thumbnails: thumb::pending_quiet(),
        waveforms: thumb::pending_waves(),
        inspections: plugin::inspect::pending(),
        hooks: hooks::pending(),
        checking: library::api::checking(),
    }
}

/// part がなければ、サムネイル・波形・inspect のすべてを止める。
pub fn stop_plugin_work(part: Option<Part>) {
    match part {
        Some(Part::Thumbnail) => thumb::stop_thumbs(),
        Some(Part::Waveform) => thumb::stop_waves(),
        Some(Part::Inspect) => plugin::inspect::stop(),
        _ => {
            thumb::stop();
            plugin::inspect::stop();
        }
    }
}

pub fn stop_hooks() {
    hooks::stop();
}

pub fn plugins(core: &Core) -> Result<plugin::PluginReport, String> {
    let (plugins, latest) = with_session(core.current(), |s| {
        Ok((Arc::clone(&s.plugins), s.latest.clone()))
    })?;
    let mut r = plugins.report();
    for p in &mut r.plugins {
        p.follow.latest = latest.get(&p.id).cloned();
    }
    Ok(r)
}

/// 取ってきて、入れるかを確かめてもらっているもの。
#[derive(Default)]
pub struct Staging(Mutex<HashMap<String, Pending>>);

struct Pending {
    root: PathBuf,
    staged: install::Staged,
    enable: bool,
}

/// 入れる前に見せるもの。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prepared {
    token: String,
    plugin: plugin::PluginStatus,
    /// 入っているものより増えたもの。初めて入れるときは全部。
    added: install::Risk,
    first: bool,
    /// いま使っているものと競合する値。
    clashes: Vec<plugin::Clash>,
}

impl Staging {
    fn keep(
        &self,
        root: &Path,
        staged: install::Staged,
        enable: bool,
        clashes: Vec<plugin::Clash>,
    ) -> Prepared {
        let mut plugin = staged.preview();
        plugin.source = Some(staged.source.clone());
        plugin.follow.tag = staged.tag.clone();
        let prepared = Prepared {
            token: uuid::Uuid::new_v4().simple().to_string(),
            plugin,
            added: staged.added.clone(),
            first: staged.first,
            clashes,
        };
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(
                prepared.token.clone(),
                Pending {
                    root: root.to_owned(),
                    staged,
                    enable,
                },
            );
        prepared
    }

    fn take(&self, token: &str) -> Option<Pending> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(token)
    }
}

/// 記録したプラグインを、記録した取得先から取ってくる。tag がなければ最新のリリースを取る。
fn stage_recorded(
    core: &Core,
    root: &Path,
    id: &str,
    tag: Option<String>,
) -> Result<install::Staged, String> {
    install::check_id(id)?;
    let r = record::Record::read(&record::path(root))?;
    let e = r
        .plugins
        .get(id)
        .ok_or_else(|| format!("プラグイン「{id}」はライブラリに記録されていません"))?;
    let source = e
        .source
        .clone()
        .ok_or_else(|| format!("プラグイン「{id}」の取得先が記録されていません"))?;
    let dir = make_plugin_dir(core, root)?;
    // 無効にしてあるものは読んでいないので、入っているかはフォルダで確かめる
    let installed = dir.join(id).join(plugin::MANIFEST).is_file();
    let (want, expect) = match (&source, tag) {
        (Source::Local(_), _) => (
            install::Want::Latest { prerelease: false },
            e.hash.as_deref().filter(|_| !installed),
        ),
        (Source::Github(_), Some(t)) => {
            let same = e.tag.as_deref() == Some(t.as_str());
            (install::Want::Tag(t), e.hash.as_deref().filter(|_| same))
        }
        (Source::Github(_), None) => (
            install::Want::Latest {
                prerelease: e.prerelease,
            },
            None,
        ),
    };
    install::stage(
        &source,
        &want,
        &dir,
        &plugin::builtin_ids(),
        expect,
        Some(id),
    )
}

fn place_staged(core: &Core, cur: &Current, p: &Pending) -> Result<(), String> {
    if root_of(cur)? != p.root {
        return Err("ライブラリが切り替わったため、インストールを中止しました".into());
    }
    let s = &p.staged;
    install::place(s, &plugin_dir(core, &p.root)?)?;
    record::update(&p.root, |r| {
        let e = r.plugins.entry(s.manifest.id.clone()).or_default();
        e.version = Some(s.manifest.version.clone());
        e.source = Some(s.source.clone());
        e.tag = s.tag.clone();
        e.hash = Some(s.hash.clone());
        if e.installed == 0 {
            e.installed = record::now_ms();
        }
        if p.enable {
            e.disabled = false;
        }
    })?;
    with_session(cur, |ss| {
        if ss.latest.get(&s.manifest.id) == s.tag.as_ref() {
            ss.latest.remove(&s.manifest.id);
        }
        Ok(())
    })
}

/// 新しく入れるものを取ってくる。GitHub は最新のリリースを取る。
pub fn prepare_plugin(core: &Core, source: Source) -> Result<Prepared, String> {
    let cur = core.current();
    let staging = core.staging();
    let source = match source {
        Source::Github(url) => Source::Github(plugin::github::repo_of(&url)?),
        s => s,
    };
    let root = root_of(cur)?;
    let dir = make_plugin_dir(core, &root)?;
    let staged = install::stage(
        &source,
        &install::Want::Latest { prerelease: false },
        &dir,
        &plugin::builtin_ids(),
        None,
        None,
    )?;
    let clashes = clashes_of(cur, &staged)?;
    Ok(staging.keep(&root, staged, true, clashes))
}

/// 記録したプラグインを、入れ直すか更新するために取ってくる。
pub fn prepare_update(core: &Core, id: String, tag: Option<String>) -> Result<Prepared, String> {
    let cur = core.current();
    let staging = core.staging();
    let root = root_of(cur)?;
    let staged = stage_recorded(core, &root, &id, tag)?;
    let clashes = clashes_of(cur, &staged)?;
    Ok(staging.keep(&root, staged, false, clashes))
}

fn clashes_of(cur: &Current, staged: &install::Staged) -> Result<Vec<plugin::Clash>, String> {
    with_session(cur, |s| Ok(s.plugins.clashes(&staged.manifest)))
}

pub fn commit_plugin(core: &Core, token: String) -> Result<(), String> {
    let cur = core.current();
    let staging = core.staging();
    let p = staging
        .take(&token)
        .ok_or("取得したプラグインが見つかりません")?;
    place_staged(core, cur, &p)
}

pub fn cancel_plugin(core: &Core, token: String) {
    let staging = core.staging();
    staging.take(&token);
}

fn remember_latest(
    cur: &Current,
    id: &str,
    recorded: Option<&String>,
    tag: &str,
) -> Result<(), String> {
    with_session(cur, |s| {
        if recorded.is_some_and(|r| r == tag) {
            s.latest.remove(id);
        } else {
            s.latest.insert(id.to_owned(), tag.to_owned());
        }
        Ok(())
    })
}

/// GitHub の最新のリリースのタグ。
pub fn plugin_latest(core: &Core, id: String) -> Result<String, String> {
    let cur = core.current();
    let root = root_of(cur)?;
    let r = record::Record::read(&record::path(&root))?;
    let e = r
        .plugins
        .get(&id)
        .ok_or_else(|| format!("プラグイン「{id}」はライブラリに記録されていません"))?;
    let Some(Source::Github(repo)) = &e.source else {
        return Err(format!(
            "プラグイン「{id}」は GitHub からインストールしたものではありません"
        ));
    };
    let tag = plugin::github::latest(repo, e.prerelease)?.tag;
    remember_latest(cur, &id, e.tag.as_ref(), &tag)?;
    Ok(tag)
}

/// 更新を確認するときに、プレリリースも対象にするか。変えたら、調べた最新のタグは忘れる。
pub fn set_plugin_prerelease(core: &Core, id: String, prerelease: bool) -> Result<(), String> {
    let cur = core.current();
    install::check_id(&id)?;
    let root = root_of(cur)?;
    record::update(&root, |r| {
        if let Some(e) = r.plugins.get_mut(&id) {
            e.prerelease = prerelease;
        }
    })?;
    with_session(cur, |s| {
        s.latest.remove(&id);
        Ok(())
    })
}

pub fn set_plugin_enabled(core: &Core, id: String, dev: bool, enabled: bool) -> Result<(), String> {
    let cur = core.current();
    let root = root_of(cur)?;
    let builtin = !dev && plugin::builtin_ids().contains(&id);
    if !dev
        && !builtin
        && !record::Record::read(&record::path(&root))?
            .plugins
            .contains_key(&id)
    {
        return Err(format!(
            "プラグイン「{id}」はライブラリに記録されていません"
        ));
    }
    record::update(&root, |r| {
        if builtin {
            if enabled {
                r.plugins.remove(&id);
            } else {
                r.plugins.entry(id).or_default().disabled = true;
            }
        } else if !dev {
            if let Some(e) = r.plugins.get_mut(&id) {
                e.disabled = !enabled;
            }
        } else if enabled {
            r.dev.insert(id);
        } else {
            r.dev.remove(&id);
        }
    })
}

pub fn remove_plugin(core: &Core, id: String) -> Result<(), String> {
    let cur = core.current();
    install::check_id(&id)?;
    let root = root_of(cur)?;
    record::update(&root, |r| {
        r.plugins.remove(&id);
    })?;
    record::forget(&root, &id)?;
    let unused = unused_plugins_of(core)?;
    remove_plugins(
        core,
        unused.into_iter().filter(|(u, _)| u.id == id).collect(),
    )
}

/// 設定を変え、その設定を読んで作ったサムネイルを裏で作り直す。
pub fn set_plugin_setting(
    core: &Core,
    id: String,
    key: String,
    value: Value,
) -> Result<(), String> {
    let cur = core.current();
    let (plugins, thumbs, cache) = with_session(cur, |s| {
        Ok((Arc::clone(&s.plugins), s.thumbs.clone(), s.lib.cache()))
    })?;
    plugins.set_setting(&id, &key, &value)?;
    let reads = cache.thumb_reads()?;
    if !reads.values().any(|r| r.contains_key(&key)) {
        return Ok(());
    }
    let mut items: Vec<StoredItem> = cache
        .rows()?
        .into_values()
        .map(|r| r.item)
        .filter(|it| {
            plugins.thumb_owner(&it.ext) == Some(id.as_str())
                && reads.get(&it.id).is_some_and(|r| r.contains_key(&key))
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
        let core = core.clone();
        background::spawn(&crate::thumb::WORK, move || {
            make_thumbs(&core, &plugins, &cache, jobs)
        });
    }
    Ok(())
}

/// t の value を扱うプラグインのうち、使うものを選ぶ。plugin が None のときは選んだものを消し、既定の順に戻す。
pub fn set_plugin_choice(
    core: &Core,
    kind: plugin::Slot,
    value: String,
    plugin: Option<String>,
) -> Result<(), String> {
    let cur = core.current();
    let root = root_of(cur)?;
    if let Some(id) = &plugin {
        install::check_id(id)?;
    }
    record::update(&root, |r| {
        let m = r.choices.entry(kind.key().to_owned()).or_default();
        match plugin {
            Some(id) => {
                m.insert(value, id);
            }
            None => {
                m.remove(&value);
            }
        }
        if m.is_empty() {
            r.choices.remove(kind.key());
        }
    })
}
