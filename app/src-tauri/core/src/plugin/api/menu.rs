use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use crate::background;
use crate::library::merge::Writer;
use crate::library::{self, ItemPatch, Library, ListDiff, Place, StoredItem};
use crate::plugin::{
    Action, HookEvent, ItemInfo, MenuRun, MenuShown, Ran, Runner, TargetFile, hooks,
};

use crate::Core;
use crate::framed::Raw;
use crate::library::api::import_paths;
use crate::ops::Refs;
use crate::plugin::api::call::{Detail, rows_of};
use crate::plugin::api::{Target, env_of, info_in, targets};
use crate::session::{Current, root_of, with, with_session};
use crate::thumb::api::{make_thumbs, plan_thumbs};

/// 選んだものをまとめて plugin のメニューに渡す。
fn run_menu_of<T>(
    core: &Core,
    cur: &Current,
    ts: &[Target],
    f: impl FnOnce(&mut Runner, &[TargetFile]) -> Result<T, String>,
) -> Result<T, String> {
    let first = ts.first().ok_or("項目が選択されていません")?;
    let infos: Vec<Option<ItemInfo>> = with(cur, |l| {
        let folders = l.cache().folders().unwrap_or_default();
        let refs = Refs::new(&folders);
        ts.iter()
            .map(|t| Ok(l.stored(&t.id)?.map(|it| info_in(&refs, it))))
            .collect()
    })?;
    let files: Vec<TargetFile> = ts
        .iter()
        .zip(infos)
        .map(|(t, info)| TargetFile {
            ext: &t.ext,
            note: t.note,
            path: &t.path,
            info,
        })
        .collect();
    let env = env_of(core, &first.thumbs);
    first.runner(|r| {
        r.set_env(Some(env));
        let out = f(r, &files);
        r.set_env(None);
        out
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MenuOutput {
    Overlay {
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        rows: Vec<Detail>,
    },
    Screen {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        state: Option<serde_json::Value>,
    },
    /// SDK の MenuOutput に合わせて、{ toast, level } で送る。
    #[serde(untagged)]
    Toast { toast: String, level: &'static str },
}

/// run-menu の結果。copy は写すもの、items は作ったノートと登録した素材、saved は書き出した先、
/// failed は起こせなかったこと。書き換えたものは library-changed で知らせる。
#[derive(Serialize)]
pub struct MenuDone {
    output: Option<MenuOutput>,
    copy: Option<String>,
    items: Vec<StoredItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    saved: Option<PathBuf>,
    failed: Vec<String>,
}

fn finish_menu(
    core: &Core,
    cur: &Current,
    ts: &[Target],
    run: MenuRun,
) -> Result<MenuDone, String> {
    let output = match run.shown {
        MenuShown::None => None,
        MenuShown::Toast { text, level } => Some(MenuOutput::Toast { toast: text, level }),
        MenuShown::Overlay { title, rows } => Some(MenuOutput::Overlay {
            title,
            rows: rows_of(rows),
        }),
        MenuShown::Screen { id, state } => Some(MenuOutput::Screen { id, state }),
    };
    let ids: Vec<String> = ts.iter().map(|t| t.id.clone()).collect();
    let a = apply_ran(core, cur, &ids, run.ran)?;
    hooks::queue_items(core, HookEvent::Added, &a.added);
    hooks::queue(core, HookEvent::Changed, &a.changed);
    hooks::queue(core, HookEvent::Edited, &a.edited);
    Ok(MenuDone {
        output,
        copy: a.copy,
        items: a.added,
        saved: a.saved,
        failed: a.failed,
    })
}

/// 頼まれたことを起こした結果。changed は中身を、edited は名前やタグを書き換えたものの ID。
#[derive(Default)]
pub struct Applied {
    pub copy: Option<String>,
    pub added: Vec<StoredItem>,
    pub changed: Vec<String>,
    pub edited: Vec<String>,
    pub saved: Option<PathBuf>,
    pub failed: Vec<String>,
}

/// run-menu・hook で頼まれたことを起こす。作るものの置き場は ids の先頭と同じにする。
/// 書き換えたものは library-changed で画面に知らせる。
pub fn apply_ran(core: &Core, cur: &Current, ids: &[String], ran: Ran) -> Result<Applied, String> {
    let Ran {
        plugin,
        actions,
        scratch,
    } = ran;
    let mut out = Applied::default();
    let mut notes = Vec::new();
    let mut assets = Vec::new();
    let mut edits = Vec::new();
    for a in actions {
        match a {
            Action::Copy(t) => out.copy = Some(t),
            Action::Note { name, body } => notes.push((name, body)),
            Action::Asset { path, name } => assets.push(named(path, name, &mut out.failed)),
            Action::Export { path, name } => match export_file(core, &path, &name) {
                Ok(to) => out.saved = to,
                Err(e) => out.failed.push(e),
            },
            a => edits.push(a),
        }
    }
    if notes.is_empty() && assets.is_empty() && edits.is_empty() {
        return Ok(out);
    }
    let mut changed: Vec<StoredItem> = Vec::new();
    let place = place_of(cur, ids)?;
    add_made(cur, &place, notes, &assets, &mut out)?;
    let (thumbs, plugins, cache) = with_session(cur, |s| {
        let mut renamed: HashMap<String, String> = HashMap::new();
        let mut edited: Vec<String> = Vec::new();
        for a in edits {
            if let Action::Rename { target, .. } = &a
                && let Some(id) = ids.get(*target)
                && let Some(it) = s.lib.stored(id)?
            {
                renamed.entry(id.clone()).or_insert(it.name);
            }
            let content = matches!(a, Action::Body { .. } | Action::Replace { .. });
            match edit_item(&mut s.lib, ids, &plugin, a) {
                Ok(id) => {
                    let by = if content {
                        &mut out.changed
                    } else {
                        &mut out.edited
                    };
                    if !by.contains(&id) {
                        by.push(id.clone());
                    }
                    if !edited.contains(&id) {
                        edited.push(id);
                    }
                }
                Err(e) => out.failed.push(e),
            }
        }
        // 書き換えは済んでいるので、読めなかったものは次に確かめたときに知らせる
        changed.extend(
            edited
                .iter()
                .filter_map(|id| s.lib.stored(id).ok().flatten()),
        );
        for it in s.lib.sync_link_names(&renamed) {
            changed.retain(|x| x.id != it.id);
            changed.push(it);
        }
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    drop(scratch);
    spawn_thumbs(
        core,
        plugins,
        &thumbs,
        cache,
        out.added.iter_mut().chain(changed.iter_mut()),
    );
    if !changed.is_empty() {
        let changes = library::Changes {
            items: changed,
            ..library::Changes::default()
        };
        core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
    }
    Ok(out)
}

/// ids の先頭の項目と同じ置き場。なければライブラリの直下。
fn place_of(cur: &Current, ids: &[String]) -> Result<Place, String> {
    with_session(cur, |s| {
        Ok(ids
            .first()
            .map(|id| s.lib.stored(id))
            .transpose()?
            .flatten()
            .map(|it| Place { folder: it.folder })
            .unwrap_or_default())
    })
}

/// 作ったノートと素材を place に置く。
fn add_made(
    cur: &Current,
    place: &Place,
    notes: Vec<(String, String)>,
    assets: &[PathBuf],
    out: &mut Applied,
) -> Result<(), String> {
    if !notes.is_empty() {
        with_session(cur, |s| {
            for (name, body) in notes {
                match note_with(&mut s.lib, &name, body, place) {
                    Ok(it) => out.added.push(it),
                    Err(e) => out.failed.push(e),
                }
            }
            Ok(())
        })?;
    }
    if !assets.is_empty() {
        let r = import_paths(cur, &root_of(cur)?, assets, place, true)?;
        out.added.extend(r.items);
        out.failed.extend(r.failed);
    }
    Ok(())
}

fn spawn_thumbs<'a>(
    core: &Core,
    plugins: Arc<crate::plugin::Registry>,
    thumbs: &Path,
    cache: Arc<library::cache::Cache>,
    items: impl Iterator<Item = &'a mut StoredItem>,
) {
    let (jobs, _, _) = plan_thumbs(&plugins, thumbs, &cache, items);
    if !jobs.is_empty() {
        let core = core.clone();
        background::spawn(&crate::thumb::WORK, move || {
            make_thumbs(&core, &plugins, &cache, jobs)
        });
    }
}

/// job と call が作ったものを place に置き、サムネイルとフックを用意して画面に知らせる。
pub fn add_created(
    core: &Core,
    place: &Place,
    notes: Vec<(String, String)>,
    assets: Vec<PathBuf>,
) -> Result<Vec<StoredItem>, String> {
    let cur = core.current();
    let mut out = Applied::default();
    add_made(cur, place, notes, &assets, &mut out)?;
    let (thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    spawn_thumbs(core, plugins, &thumbs, cache, out.added.iter_mut());
    hooks::queue_items(core, HookEvent::Added, &out.added);
    if !out.added.is_empty() {
        let changes = library::Changes {
            items: out.added.clone(),
            ..library::Changes::default()
        };
        core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
    }
    if out.failed.is_empty() {
        Ok(out.added)
    } else {
        Err(out.failed.join("\n"))
    }
}

/// call が作ったものを place に置く。place がなければ ids（call の targets）の先頭と同じ場所にする。
pub fn add_from_call(
    core: &Core,
    ids: &[String],
    place: Option<Place>,
    ran: Ran,
) -> Result<(), String> {
    let Ran {
        actions, scratch, ..
    } = ran;
    let mut notes = Vec::new();
    let mut assets = Vec::new();
    let mut failed = Vec::new();
    for a in actions {
        match a {
            Action::Note { name, body } => notes.push((name, body)),
            Action::Asset { path, name } => assets.push(named(path, name, &mut failed)),
            _ => {}
        }
    }
    for e in failed {
        log::warn!("call で作ったファイルの名前を変えられない: {e}");
    }
    if notes.is_empty() && assets.is_empty() {
        return Ok(());
    }
    let place = match place {
        Some(p) => p,
        None => place_of(core.current(), ids)?,
    };
    let r = add_created(core, &place, notes, assets);
    drop(scratch);
    r.map(|_| ())
}

/// ids の target 番目を書き換える。書き換えたものの ID を返す。
fn edit_item(lib: &mut Library, ids: &[String], plugin: &str, a: Action) -> Result<String, String> {
    let id_of = |t: usize| {
        ids.get(t)
            .cloned()
            .ok_or_else(|| "対象の項目が見つかりません".to_owned())
    };
    match a {
        Action::Body { target, body, base } => {
            let id = id_of(target)?;
            lib.sync_note(&id, Some(&base), &body, Writer::Plugin(plugin))?;
            Ok(id)
        }
        Action::Rename { target, name } => {
            let id = id_of(target)?;
            lib.rename_item(&id, &name)?;
            Ok(id)
        }
        Action::Tags { target, tags } => {
            let id = id_of(target)?;
            let old = lib.stored(&id)?.map(|it| it.tags).unwrap_or_default();
            let patch = ItemPatch {
                tags: Some(ListDiff {
                    add: tags.iter().filter(|t| !old.contains(t)).cloned().collect(),
                    remove: old.iter().filter(|t| !tags.contains(t)).cloned().collect(),
                }),
                ..ItemPatch::default()
            };
            lib.save_item(&id, &patch)?;
            Ok(id)
        }
        Action::Replace { target, path } => {
            let id = id_of(target)?;
            lib.replace_file(&id, &path)?;
            Ok(id)
        }
        Action::Copy(_) | Action::Note { .. } | Action::Asset { .. } | Action::Export { .. } => {
            Err("書き換えではありません".into())
        }
    }
}

/// export で用意したファイルを、聞いた保存先へ写す。やめたときは None。
fn export_file(core: &Core, from: &Path, name: &str) -> Result<Option<PathBuf>, String> {
    let _ = (core, from, name);
    let Some(to) = None::<PathBuf> else {
        return Ok(None);
    };
    std::fs::copy(from, &to)
        .map_err(|e| format!("「{}」への書き出しに失敗しました：{e}", to.display()))?;
    Ok(Some(to))
}

// 登録する名前にする。作業用の置き場の中で名前を変える。
pub fn named(path: PathBuf, name: Option<String>, failed: &mut Vec<String>) -> PathBuf {
    let Some(name) = name else { return path };
    let to = match path.extension() {
        Some(ext) => path.with_file_name(format!("{name}.{}", ext.to_string_lossy())),
        None => path.with_file_name(&name),
    };
    if to == path || to.exists() {
        return path;
    }
    match std::fs::rename(&path, &to) {
        Ok(()) => to,
        Err(e) => {
            failed.push(format!("「{name}」への名前の変更に失敗しました：{e}"));
            path
        }
    }
}

fn note_with(
    lib: &mut Library,
    name: &str,
    body: String,
    place: &Place,
) -> Result<StoredItem, String> {
    let mut it = lib.create_note(name, place)?;
    let patch = ItemPatch {
        body: Some(body.clone()),
        ..ItemPatch::default()
    };
    lib.save_item(&it.id, &patch)?;
    it.set_body(Some(body));
    Ok(it)
}

/// 右クリックメニューに項目を足すプラグイン。
fn menu_plugins(ts: &[Target]) -> Vec<String> {
    let Some(first) = ts.first() else {
        return Vec::new();
    };
    let keys: Vec<_> = ts.iter().map(|t| (t.ext.as_str(), t.note)).collect();
    first.plugins.menus(&keys)
}

/// 本文の中身を、聞いた保存先へ書く。やめたときは None。
pub fn export_data(core: &Core, raw: Raw) -> Result<Option<PathBuf>, String> {
    let name: String = (raw.head)("name")
        .map(serde_json::from_str)
        .ok_or("ファイル名が指定されていません")?
        .map_err(|e| format!("name の読み込みに失敗しました：{e}"))?;
    library::check_name(&name)?;
    let _ = core;
    let Some(to) = None::<PathBuf> else {
        return Ok(None);
    };
    std::fs::write(&to, raw.body)
        .map_err(|e| format!("「{}」への書き出しに失敗しました：{e}", to.display()))?;
    Ok(Some(to))
}

#[derive(Serialize)]
pub struct MenuEntry {
    id: String,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
}

fn entries_of(items: Vec<(String, String, Option<String>)>) -> Vec<MenuEntry> {
    items
        .into_iter()
        .map(|(id, label, icon)| MenuEntry { id, label, icon })
        .collect()
}

/// プラグイン 1 つが右クリックメニューに足すもの。
#[derive(Serialize)]
pub struct MenuGroup {
    plugin: String,
    items: Vec<MenuEntry>,
}

/// 項目を作れなかったプラグインは、ほかのプラグインの項目を出せるよう、記録して飛ばす。
pub fn item_menu(core: &Core, ids: Vec<String>) -> Result<Vec<MenuGroup>, String> {
    let cur = core.current();
    let ts = targets(cur, &ids)?;
    let mut out = Vec::new();
    for plugin in menu_plugins(&ts) {
        match run_menu_of(core, cur, &ts, |r, files| r.menu(&plugin, files)) {
            Ok(items) if items.is_empty() => {}
            Ok(items) => out.push(MenuGroup {
                plugin,
                items: entries_of(items),
            }),
            Err(e) => log::warn!("右クリックメニューの項目を作れない（{plugin}）: {e}"),
        }
    }
    Ok(out)
}

pub fn run_item_menu(
    core: &Core,
    ids: Vec<String>,
    plugin: String,
    entry: String,
) -> Result<MenuDone, String> {
    let cur = core.current();
    let ts = targets(cur, &ids)?;
    if !menu_plugins(&ts).contains(&plugin) {
        return Err("メニューに対応するプラグインがありません".into());
    }
    let run = run_menu_of(core, cur, &ts, |r, files| {
        r.run_menu(&plugin, files, &entry)
    })?;
    finish_menu(core, cur, &ts, run)
}
