//! ライブラリを操作する口。権限を確かめてから、画面から操作したときと同じようにサムネイルとフックを用意し、画面に変わったものを知らせる。

pub mod list;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use serde_json::{Value, json};

use crate::ai::{embed, search};
use crate::archive::api as archive;
use crate::library::api::{import_paths, recheck, relinked};
use crate::library::merge::Writer;
use crate::library::trash::{self, Deleted};
use crate::library::{
    Changes, ItemPatch, Library, ListDiff, Place, StoredFolder, StoredItem, folder, shortcut,
};
use crate::net::{self, Url};
use crate::plugin::api::call;
use crate::plugin::{HookEvent, hooks};
use crate::session::{self, Current, Session};
use crate::thumb::api::{make_thumbs, plan_thumbs};
use crate::{Core, settings};
use list::{Op, Reach, permission_label};
use patchouli_proto::{RpcError, code};

const DOWNLOAD_LIMIT: u64 = 2 << 30;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);

/// 操作を頼んできたもの。届く範囲と使える権限が決まる。
pub enum Caller<'a> {
    /// CLI・拡張機能・ほかのアプリ。許した権限で、ライブラリ全体に届く。
    Remote(&'a [String]),
    /// プラグインの WASM。届くのは渡された項目だけで、作る・書き換える・外に出すのは右クリックメニュー・フック・call・job の中だけ。
    Plugin {
        permissions: &'a [String],
        scope: &'a [String],
        action: bool,
    },
    /// スクリプト。本体と同じ環境で動くので、すべての操作を使える。
    Script,
}

pub enum Refused {
    NotFound(String),
    Denied(String),
}

impl From<Refused> for String {
    fn from(r: Refused) -> String {
        match r {
            Refused::NotFound(s) | Refused::Denied(s) => s,
        }
    }
}

/// caller が method を p で呼べるか確かめる。
pub fn check(caller: &Caller, method: &str, p: &Value) -> Result<&'static Op, Refused> {
    let op = list::op(method)
        .ok_or_else(|| Refused::NotFound(format!("操作「{method}」は存在しません")))?;
    let label = permission_label(op.permission);
    if op.reach == Reach::Script && !matches!(caller, Caller::Script) {
        return Err(Refused::Denied(format!(
            "操作「{method}」はスクリプトからのみ利用できます"
        )));
    }
    match caller {
        Caller::Script => {}
        Caller::Remote(granted) => {
            if !granted.iter().any(|g| g == op.permission) {
                return Err(Refused::Denied(format!(
                    "権限「{label}」が許可されていません"
                )));
            }
        }
        Caller::Plugin {
            permissions,
            scope,
            action,
        } => {
            if !permissions.iter().any(|g| g == op.permission) {
                return Err(Refused::Denied(format!(
                    "plugin.json の permissions に「{}」が記載されていないため、「{label}」は利用できません",
                    op.permission
                )));
            }
            let changes = ["create.", "write.", "export."]
                .iter()
                .any(|x| op.permission.starts_with(x));
            if changes && !action {
                return Err(Refused::Denied(format!(
                    "「{label}」は右クリックメニュー・フック・call・job 内でのみ利用できます"
                )));
            }
            match op.reach {
                Reach::Item => {
                    let id = p.get("id").and_then(Value::as_str).unwrap_or_default();
                    if !scope.iter().any(|s| s == id) {
                        return Err(Refused::Denied("プラグインに渡されていない項目です".into()));
                    }
                }
                Reach::Library if op.permission != "search.similar" => {
                    return Err(Refused::Denied(format!(
                        "操作「{method}」はライブラリ全体を対象とするため、プラグインからは利用できません"
                    )));
                }
                Reach::Outside if op.permission == "app.window" => {
                    return Err(Refused::Denied(format!(
                        "操作「{method}」はプラグインからは利用できません"
                    )));
                }
                _ => {}
            }
        }
    }
    Ok(op)
}

/// 操作するライブラリ。途中でほかのライブラリに切り替わったら、そちらには触らずに失敗する。
#[derive(Clone, Copy)]
struct At<'a> {
    cur: &'a Current,
    root: &'a Path,
}

fn with_session<T>(at: At, f: impl FnOnce(&mut Session) -> Result<T, String>) -> Result<T, String> {
    session::with_session(at.cur, |s| {
        if s.lib.root() != at.root {
            return Err("操作中にライブラリが切り替わりました".into());
        }
        f(s)
    })
}

fn with<T>(at: At, f: impl FnOnce(&mut Library) -> Result<T, String>) -> Result<T, String> {
    with_session(at, |s| f(&mut s.lib))
}

/// すべての項目とフォルダ。多いと時間がかかるので、Session のロックの外で読む。
fn all(at: At) -> Result<(Vec<StoredItem>, Vec<StoredFolder>), String> {
    let cache = with(at, |l| Ok(l.cache()))?;
    Ok(cache.load()?.map_or_else(Default::default, |s| {
        (s.rows.into_iter().map(|r| r.item).collect(), s.folders)
    }))
}

fn failed(e: String) -> RpcError {
    RpcError::new(code::FAILED, e)
}

/// 口から受けた操作。権限とライブラリを見せてよいかは呼ぶ側が確かめる。
/// library は操作するライブラリの ID で、開いていなければ CLOSED で断る。conn は頼んできた接続、name はそのアプリの名前で、ノートの同時編集に使う。
pub fn run(
    core: &Core,
    library: Option<&str>,
    conn: u64,
    name: &str,
    method: &str,
    p: &Value,
) -> Result<Value, RpcError> {
    let op = patchouli_proto::ops::op(method)
        .ok_or_else(|| RpcError::new(code::NOT_FOUND, format!("操作「{method}」は存在しません")))?;
    if op.reach == patchouli_proto::ops::Reach::Outside {
        return match method {
            "libraries.list" => known_libraries(core).map_err(failed),
            "settings.get" => settings::core_settings(core)
                .and_then(|s| serde_json::to_value(s).map_err(|e| e.to_string()))
                .map_err(failed),
            "settings.set" => {
                settings::set_core_settings(core, p.get("patch").unwrap_or(&Value::Null))
                    .map(|()| Value::Null)
                    .map_err(failed)
            }
            _ => Err(RpcError::new(
                code::NOT_FOUND,
                format!("操作「{method}」は存在しません"),
            )),
        };
    }
    let id = library.ok_or_else(|| RpcError::new(code::INVALID, "ライブラリを指定してください"))?;
    let at = core.opened(id).ok_or_else(|| {
        RpcError::new(
            code::CLOSED,
            format!("ID「{id}」のライブラリは開かれていません"),
        )
    })?;
    match method {
        "notes.join" | "notes.update" | "notes.awareness" | "notes.leave" => {
            crate::notes::call(&at, conn, name, method, p)
        }
        "work.request" => {
            let high = opt_text(p, "priority").is_none_or(|x| x == "high");
            crate::work::request(&at, conn, &texts(p, "ids"), high);
            Ok(Value::Null)
        }
        _ => {
            let purge = p.get("purgeTrashed").and_then(Value::as_bool) == Some(true);
            let (r, names) = trash::asking(purge, || library_op(&at, method, p));
            match r {
                Err(e) if !names.is_empty() => Err(RpcError {
                    code: code::CONFIRM,
                    message: e,
                    data: Some(json!({ "kind": "trashed", "names": names })),
                }),
                r => r.map_err(failed),
            }
        }
    }
}

/// p の ids を 1 つずつ id にして f に渡し、結果を並べる。
fn each(p: &Value, mut f: impl FnMut(&Value) -> Result<Value, String>) -> Result<Value, String> {
    let ids = texts(p, "ids");
    if ids.is_empty() {
        return Err("「ids」を指定してください".into());
    }
    let mut out = Vec::new();
    for id in ids {
        let mut one = p.clone();
        if let Some(m) = one.as_object_mut() {
            m.remove("ids");
            m.insert("id".into(), json!(id));
        }
        out.push(f(&one)?);
    }
    Ok(json!(out))
}

/// 1 つのライブラリの操作。core はそのライブラリに絞ったもの。
fn library_op(core: &Core, method: &str, p: &Value) -> Result<Value, String> {
    use crate::library::api as lib;
    match method {
        "library.open" | "library.info" => library_info(core),
        "items.snapshot" => snapshot(core),
        "items.search" | "items.candidates" | "items.match" => crate::rules::call(core, method, p),
        "trash.list" => Ok(json!(lib::trash_list(core)?)),
        "trash.restore" => Ok(json!(lib::restore_trashed(core, texts(p, "ids"))?)),
        "trash.purge" => {
            let ids = p.get("ids").map(|_| texts(p, "ids"));
            lib::purge_trashed(core, ids).map(|()| Value::Null)
        }
        "search.near" => {
            let hits = crate::ai::api::near_items(core, text(p, "id")?)?;
            let limit = number(p, "limit").unwrap_or(20);
            Ok(json!(hits.into_iter().take(limit).collect::<Vec<_>>()))
        }
        "tags.suggest" => {
            let out: serde_json::Map<String, Value> = texts(p, "ids")
                .into_iter()
                .map(|id| {
                    let tags = crate::ai::api::suggest_tags(core, &id);
                    (id, json!(tags))
                })
                .collect();
            Ok(Value::Object(out))
        }
        "items.inspectDrop" => {
            let paths = texts(p, "paths").into_iter().map(PathBuf::from).collect();
            Ok(json!(lib::inspect_drop(core, paths)?))
        }
        "thumbs.custom" => {
            let id = text(p, "id")?;
            match (opt_text(p, "path"), opt_text(p, "data")) {
                (Some(path), _) => Ok(json!(crate::thumb::api::pick_custom_thumb(
                    core,
                    id,
                    Path::new(&path)
                )?)),
                (None, Some(_)) => {
                    let data = base64_of(p)?;
                    let tmp =
                        crate::store::work_dir(&format!("thumb-{}", uuid::Uuid::new_v4().simple()));
                    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
                    let file = tmp.join("thumb.png");
                    std::fs::write(&file, data).map_err(|e| e.to_string())?;
                    let r = crate::thumb::api::pick_custom_thumb(core, id, &file);
                    let _ = std::fs::remove_dir_all(&tmp);
                    Ok(json!(r?))
                }
                (None, None) => {
                    crate::thumb::api::clear_custom_thumb(core, id).map(|()| Value::Null)
                }
            }
        }
        "items.view" => Ok(json!(call::item_view(core, text(p, "id")?)?)),
        "items.details" => Ok(json!(call::item_details(core, text(p, "id")?)?)),
        "items.inspections" => Ok(json!(call::item_inspections(core, text(p, "id")?)?)),
        "items.filters" => Ok(json!(call::item_filters(core)?)),
        "items.decoded" => Ok(data(call::item_decoded(core, text(p, "id")?)?)),
        "items.waveform" => Ok(data(crate::thumb::api::waveform(core, text(p, "id")?)?)),
        "items.export" => {
            let linked = crate::library::export::Linked {
                assets: p.get("noteAssets").and_then(Value::as_bool).unwrap_or(true),
                notes: p.get("linkedNotes").and_then(Value::as_bool) == Some(true),
            };
            let to = PathBuf::from(text(p, "to")?);
            crate::library::export::export_items(core, &texts(p, "ids"), &to, linked)?;
            Ok(Value::Null)
        }
        "links.page" => Ok(json!(crate::thumb::api::link_page(text(p, "url")?)?)),
        "links.thumbnail" => Ok(data(crate::thumb::api::link_thumbnail(
            core,
            text(p, "url")?,
        )?)),
        "archive.entries" => Ok(json!(archive::archive_entries(
            core,
            text(p, "id")?,
            job(p)?
        )?)),
        "archive.extract" => Ok(json!(archive::archive_extract(
            core,
            text(p, "id")?,
            text(p, "path")?,
            job(p)?
        )?)),
        "archive.text" => Ok(json!(archive::archive_text(
            core,
            text(p, "id")?,
            text(p, "path")?
        )?)),
        "archive.waveform" => Ok(data(archive::archive_waveform(
            core,
            text(p, "id")?,
            text(p, "path")?,
        )?)),
        "archive.thumbnails" => {
            archive::archive_thumbs(core, text(p, "id")?, texts(p, "paths"), job(p)?)?;
            Ok(Value::Null)
        }
        "archive.stop" => {
            archive::archive_stop(job(p)?);
            Ok(Value::Null)
        }
        "orphans.relink" => {
            let meta = PathBuf::from(text(p, "meta")?);
            lib::relink_meta(core, meta, text(p, "to")?)?;
            Ok(Value::Null)
        }
        "orphans.discard" => {
            lib::discard_meta(core, PathBuf::from(text(p, "meta")?))?;
            Ok(Value::Null)
        }
        "items.update" | "items.move" | "items.delete" => each(p, |one| exec(core, method, one)),
        "folders.move" => {
            let id = text(p, "id")?;
            let to = place(p);
            with(At::of(core)?.as_ref(), |l| l.move_folder(&id, &to))?;
            lib::recheck(core)?;
            Ok(Value::Null)
        }
        "tags.cover" => {
            let tag = text(p, "tag")?;
            match p.get("cover").filter(|c| !c.is_null()) {
                Some(c) => lib::save_tag_cover(core, tag, c.clone())?,
                None => lib::delete_tag_cover(core, tag)?,
            }
            Ok(Value::Null)
        }
        _ => exec(core, method, p),
    }
}

/// 開いているライブラリの ID・名前・数。core はそのライブラリに絞ったもの。
pub fn library_info(core: &Core) -> Result<Value, String> {
    let at = At::of(core)?;
    let mut v = info(at.as_ref())?;
    if crate::store::vault::mounted(&at.root) {
        v["secret"] = json!(true);
        if let Some(m) = v.as_object_mut() {
            m.remove("root");
        }
    }
    Ok(v)
}

/// すべての項目とフォルダとタグの説明。
fn snapshot(core: &Core) -> Result<Value, String> {
    let at = At::of(core)?;
    let cur = at.as_ref();
    let (items, folders) = all(cur)?;
    let refs = Refs::new(&folders);
    let by = folders_by(&folders);
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for f in items.iter().filter_map(|i| i.folder.as_deref()) {
        *counts.entry(f).or_default() += 1;
    }
    let (covers, orphans) = with(cur, |l| Ok((l.cache().tag_covers()?, l.orphans().to_vec())))?;
    Ok(json!({
        "items": items.iter().map(|it| out(it, &refs)).collect::<Vec<_>>(),
        "folders": folders
            .iter()
            .map(|f| folder_out(&by, f, counts.get(f.id.as_str()).copied().unwrap_or(0)))
            .collect::<Vec<_>>(),
        "tagCovers": covers,
        "orphans": orphans,
    }))
}

/// 操作するライブラリの場所を持っておく At。
struct Owned<'a> {
    cur: &'a Current,
    root: PathBuf,
}

impl<'a> Owned<'a> {
    fn as_ref(&self) -> At<'_> {
        At {
            cur: self.cur,
            root: &self.root,
        }
    }
}

impl At<'_> {
    fn of(core: &Core) -> Result<Owned<'_>, String> {
        Ok(Owned {
            cur: core.current(),
            root: session::root_of(core.current())?,
        })
    }
}

/// 操作する。core は 1 つのライブラリに絞ったもの。
fn exec(core: &Core, method: &str, p: &Value) -> Result<Value, String> {
    let owned = At::of(core)?;
    let cur = owned.as_ref();
    match method {
        "library.info" => info(cur),
        "items.list" => list(core, cur, p),
        "items.get" => {
            let id = text(p, "id")?;
            let it = stored(cur, &id)?;
            Ok(out(&it, &refs(cur)?))
        }
        "notes.read" => {
            let id = text(p, "id")?;
            let it = stored(cur, &id)?;
            if !it.note {
                return Err(format!("「{}」はノートではありません", it.name));
            }
            Ok(json!(with(cur, |l| l.note_body(&id))?))
        }
        "tags.list" => tags(cur),
        "search.content" => search_content(core, cur, p),
        "items.import" => import(core, cur, p),
        "items.importUrl" => import_url(core, cur, p),
        "items.addLink" => add_link(core, cur, p),
        "items.importData" => {
            let data = base64_of(p)?;
            import_bytes(core, cur, p, &text(p, "name")?, &data, opt_text(p, "url"))
        }
        "items.replace" => replace(core, cur, p),
        "items.setTags" => set_tags(core, cur, p),
        "notes.create" => create_note(core, cur, p),
        "notes.write" => write_note(core, cur, &text(p, "id")?, &text(p, "body")?),
        "notes.append" => {
            let id = text(p, "id")?;
            let it = stored(cur, &id)?;
            if !it.note {
                return Err(format!("「{}」はノートではありません", it.name));
            }
            let body = with(cur, |l| l.note_body(&id))?;
            let add = text(p, "text")?;
            let sep = if body.is_empty() || body.ends_with('\n') {
                ""
            } else {
                "\n"
            };
            write_note(core, cur, &id, &format!("{body}{sep}{add}"))
        }
        "items.update" => update(core, cur, p),
        "items.rename" => rename(core, cur, p),
        "items.move" => {
            let id = text(p, "id")?;
            let before = stored(cur, &id)?;
            let to = place(p);
            let it = with(cur, |l| l.move_item(&id, &to))?;
            if before.folder != it.folder {
                hooks::queue(core, HookEvent::Edited, std::slice::from_ref(&id));
                changed(core, vec![it.clone()], vec![]);
            }
            Ok(out(&it, &refs(cur)?))
        }
        "tags.rename" => rename_tag(core, cur, p),
        "items.delete" => {
            let id = text(p, "id")?;
            let done = with(cur, |l| Ok(l.delete_items(std::slice::from_ref(&id))))?;
            if let Some(Deleted::Failed { error, .. }) = done.into_iter().next() {
                return Err(error);
            }
            changed(core, vec![], vec![id]);
            core.emit(patchouli_proto::event::TRASH_CHANGED, ());
            Ok(Value::Null)
        }
        "items.create" => {
            let at = place(p);
            let it = with(cur, |l| {
                l.create_item(&text(p, "name")?, &at, &text(p, "kind")?)
            })?;
            let items = added(core, cur, vec![it], &texts(p, "tags"), None)?;
            let refs = refs(cur)?;
            items
                .first()
                .map(|it| out(it, &refs))
                .ok_or_else(|| "作成に失敗しました".into())
        }
        "items.files" => {
            let dir = with(cur, |l| l.unit_dir(&text(p, "id")?))?;
            Ok(json!({ "files": folder::files(&dir) }))
        }
        "items.readFile" => {
            let dir = with(cur, |l| l.unit_dir(&text(p, "id")?))?;
            let data = folder::read_file(&dir, &text(p, "path")?)?;
            Ok(json!({ "data": base64::engine::general_purpose::STANDARD.encode(data) }))
        }
        "items.readText" => {
            let dir = with(cur, |l| l.unit_dir(&text(p, "id")?))?;
            let path = text(p, "path")?;
            let text = String::from_utf8(folder::read_file(&dir, &path)?)
                .map_err(|_| format!("{path}: UTF-8 テキストとして読み込めません"))?;
            Ok(json!({ "text": text }))
        }
        "items.writeFile" => {
            let path = text(p, "path")?;
            let data = match opt_text(p, "text") {
                Some(t) => t.into_bytes(),
                None => base64_of(p)?,
            };
            write_inside(core, cur, p, |dir| folder::write_file(dir, &path, &data))
        }
        "items.removeFile" => {
            let path = text(p, "path")?;
            write_inside(core, cur, p, |dir| folder::remove_file(dir, &path))
        }
        m if m.starts_with("folders.") => folders(core, cur, m, p),
        _ => Err(format!("操作「{method}」は存在しません")),
    }
}

fn folders(core: &Core, cur: At, method: &str, p: &Value) -> Result<Value, String> {
    let emit_folders = |core: &Core| -> Result<(), String> {
        let folders = with(cur, |l| l.cache().folders())?;
        emit(
            core,
            Changes {
                folders: Some(folders),
                ..Changes::default()
            },
        );
        Ok(())
    };
    if method == "folders.list" {
        let (items, all) = all(cur)?;
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for f in items.iter().filter_map(|i| i.folder.as_deref()) {
            *counts.entry(f).or_default() += 1;
        }
        let by = folders_by(&all);
        let folders: Vec<Value> = all
            .iter()
            .map(|f| folder_out(&by, f, counts.get(f.id.as_str()).copied().unwrap_or(0)))
            .collect();
        return Ok(json!({ "folders": folders }));
    }
    if method == "folders.create" {
        let at = place(p);
        let (f, all) = with(cur, |l| {
            let f = l.create_folder(&text(p, "name")?, &at)?;
            Ok((f, l.cache().folders()?))
        })?;
        emit_folders(core)?;
        return Ok(folder_out(&folders_by(&all), &f, 0));
    }
    let id = text(p, "id")?;
    match method {
        "folders.rename" => {
            let name = text(p, "name")?;
            with(cur, |l| l.rename_folder(&id, &name))?;
            recheck(core)?;
            Ok(json!({ "name": name }))
        }
        "folders.delete" => {
            let keep = match text(p, "contents")?.as_str() {
                "keep" => true,
                "delete" => false,
                x => {
                    return Err(format!(
                        "contents は delete か keep を指定してください（指定：{x}）"
                    ));
                }
            };
            let removed = with(cur, |l| l.delete_folder(&id, keep))?;
            let folders = with(cur, |l| l.cache().folders())?;
            emit(
                core,
                Changes {
                    removed,
                    folders: Some(folders),
                    ..Changes::default()
                },
            );
            core.emit(patchouli_proto::event::TRASH_CHANGED, ());
            if keep {
                recheck(core)?;
            }
            Ok(Value::Null)
        }
        _ => Err(format!("操作「{method}」は存在しません")),
    }
}

fn base64_of(p: &Value) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD
        .decode(text(p, "data")?.trim())
        .map_err(|e| format!("data を Base64 として読み込めませんでした：{e}"))
}

fn set_tags(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let id = text(p, "id")?;
    let mut tags: Vec<String> = Vec::new();
    for t in texts(p, "tags").iter().map(|t| t.trim()) {
        if !t.is_empty() && !tags.iter().any(|x| x == t) {
            tags.push(t.to_owned());
        }
    }
    let it = with(cur, |l| {
        let old = l
            .stored(&id)?
            .ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))?
            .tags;
        let patch = ItemPatch {
            tags: Some(ListDiff {
                add: tags.iter().filter(|t| !old.contains(t)).cloned().collect(),
                remove: old.iter().filter(|t| !tags.contains(t)).cloned().collect(),
            }),
            ..ItemPatch::default()
        };
        l.save_item(&id, &patch)?;
        l.stored(&id)
    })?
    .ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))?;
    hooks::queue(core, HookEvent::Edited, std::slice::from_ref(&id));
    changed(core, vec![it.clone()], vec![]);
    Ok(out(&it, &refs(cur)?))
}

/// フォルダの素材の中を書き換え、サムネイルを作り直す。
fn write_inside(
    core: &Core,
    cur: At,
    p: &Value,
    write: impl FnOnce(&std::path::Path) -> Result<(), String>,
) -> Result<Value, String> {
    let id = text(p, "id")?;
    let mut items = vec![with(cur, |l| l.write_inside(&id, write))?];
    let (thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    let (mut jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    if !jobs.is_empty() {
        for j in &mut jobs {
            j.quiet = true;
        }
        make_thumbs(core, &plugins, &cache, jobs);
    }
    hooks::queue(core, HookEvent::Changed, std::slice::from_ref(&id));
    changed(core, items, vec![]);
    Ok(Value::Null)
}

fn replace(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let id = text(p, "id")?;
    let it = stored(cur, &id)?;
    if it.note {
        return Err(format!("「{}」は素材ではありません", it.name));
    }
    let r = match opt_text(p, "path") {
        Some(from) => with(cur, |l| l.replace_file(&id, std::path::Path::new(&from))),
        None => {
            let dir = crate::store::work_dir(&format!("replace-{}", uuid::Uuid::new_v4().simple()));
            std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            let path = match it.ext.as_str() {
                "" => dir.join(&it.name),
                ext => dir.join(format!("{}.{ext}", it.name)),
            };
            let r = std::fs::write(&path, base64_of(p)?)
                .map_err(|e| format!("{}: {e}", path.display()))
                .and_then(|()| with(cur, |l| l.replace_file(&id, &path)));
            let _ = std::fs::remove_dir_all(&dir);
            r
        }
    };
    let mut items = vec![r?];
    let (thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    if !jobs.is_empty() {
        make_thumbs(core, &plugins, &cache, jobs);
    }
    hooks::queue(core, HookEvent::Changed, std::slice::from_ref(&id));
    changed(core, items.clone(), vec![]);
    Ok(out(&items[0], &refs(cur)?))
}

pub fn opt_text(p: &Value, key: &str) -> Option<String> {
    p.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn text(p: &Value, key: &str) -> Result<String, String> {
    opt_text(p, key).ok_or_else(|| format!("「{key}」を指定してください"))
}

fn texts(p: &Value, key: &str) -> Vec<String> {
    match p.get(key) {
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect(),
        Some(Value::String(s)) => vec![s.clone()],
        _ => Vec::new(),
    }
}

fn job(p: &Value) -> Result<u32, String> {
    p.get("job")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| "「job」を指定してください".to_owned())
}

/// バイト列を { data }（Base64）で返す。
fn data(bytes: Vec<u8>) -> Value {
    json!({ "data": base64::engine::general_purpose::STANDARD.encode(bytes) })
}

fn number(p: &Value, key: &str) -> Option<usize> {
    p.get(key)
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
}

fn place(p: &Value) -> Place {
    Place {
        folder: opt_text(p, "folder").filter(|s| !s.is_empty()),
    }
}

fn stored(cur: At, id: &str) -> Result<StoredItem, String> {
    with(cur, |l| l.stored(id))?.ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))
}

/// 項目のフォルダを { id, name, path } で返すための表。
pub struct Refs {
    /// フォルダの ID → 名前と親の ID
    folders: HashMap<String, (String, Option<String>)>,
}

impl Refs {
    pub fn new(folders: &[StoredFolder]) -> Refs {
        Refs {
            folders: folders
                .iter()
                .map(|f| (f.id.clone(), (f.name.clone(), f.parent.clone())))
                .collect(),
        }
    }

    pub fn name(&self, id: &str) -> Option<&str> {
        self.folders.get(id).map(|(n, _)| n.as_str())
    }

    /// フォルダの ID → いちばん外側のフォルダの ID。
    pub fn tops(&self) -> HashMap<String, String> {
        self.folders
            .keys()
            .map(|id| {
                let mut top = id;
                for _ in 0..self.folders.len() {
                    match self.folders.get(top).and_then(|(_, p)| p.as_ref()) {
                        Some(p) if self.folders.contains_key(p) => top = p,
                        _ => break,
                    }
                }
                (id.clone(), top.clone())
            })
            .collect()
    }

    /// 外側から順に並べたフォルダの名前を「 / 」でつないだもの。
    pub fn path(&self, id: &str) -> String {
        let mut names = Vec::new();
        let mut at = Some(id);
        while let Some(id) = at
            && let Some((name, parent)) = self.folders.get(id)
            && names.len() < self.folders.len()
        {
            names.push(name.as_str());
            at = parent.as_deref();
        }
        names.reverse();
        names.join(" / ")
    }

    pub fn folder(&self, id: Option<&str>) -> Value {
        id.map_or(
            Value::Null,
            |f| json!({ "id": f, "name": self.name(f), "path": self.path(f) }),
        )
    }

    /// id と、その中のフォルダの ID。
    pub fn within(&self, id: &str) -> HashSet<String> {
        let mut found = HashSet::from([id.to_owned()]);
        loop {
            let more: Vec<String> = self
                .folders
                .iter()
                .filter(|(k, (_, p))| {
                    !found.contains(*k) && p.as_ref().is_some_and(|p| found.contains(p))
                })
                .map(|(k, _)| k.clone())
                .collect();
            if more.is_empty() {
                return found;
            }
            found.extend(more);
        }
    }
}

fn refs(cur: At) -> Result<Refs, String> {
    with(cur, |l| Ok(Refs::new(&l.cache().folders()?)))
}

fn folders_by(all: &[StoredFolder]) -> HashMap<&str, &StoredFolder> {
    all.iter().map(|f| (f.id.as_str(), f)).collect()
}

/// フォルダの一覧と、作ったフォルダの返り値。by はライブラリのすべてのフォルダ。
fn folder_out(by: &HashMap<&str, &StoredFolder>, f: &StoredFolder, count: usize) -> Value {
    let mut path = vec![f.name.as_str()];
    let mut parent = f.parent.as_deref();
    while let Some(p) = parent.and_then(|id| by.get(id))
        && path.len() <= by.len()
    {
        path.push(&p.name);
        parent = p.parent.as_deref();
    }
    path.reverse();
    json!({
        "id": f.id,
        "name": f.name,
        "parent": f.parent,
        "path": path,
        "count": count,
    })
}

fn out(it: &StoredItem, refs: &Refs) -> Value {
    let mut v = json!({
        "id": it.id,
        "name": it.name,
        "ext": it.ext,
        "type": if it.note { "note" } else { "asset" },
        "folder": refs.folder(it.folder.as_deref()),
        "tags": it.tags,
        "aliases": it.aliases.clone().unwrap_or_default(),
        "memo": it.memo,
        "url": it.url,
        "file": it.file,
        "mtime": it.mtime,
    });
    if let (Some(w), Some(h)) = (it.width, it.height) {
        v["width"] = json!(w);
        v["height"] = json!(h);
    }
    v
}

fn emit(core: &Core, c: Changes) {
    if !c.is_empty() {
        core.emit(patchouli_proto::event::LIBRARY_CHANGED, &c);
    }
}

fn changed(core: &Core, items: Vec<StoredItem>, removed: Vec<String>) {
    emit(
        core,
        Changes {
            items,
            removed,
            ..Changes::default()
        },
    );
}

/// 覚えているライブラリ。許可で見せる範囲を絞るのは呼ぶ側。
fn known_libraries(core: &Core) -> Result<Value, String> {
    let default = settings::remote(core)?.library;
    let list: Vec<Value> = crate::library::api::known(core)?
        .into_iter()
        .map(|l| {
            json!({
                "default": default.as_deref() == Some(l.id.as_str()),
                "id": l.id,
                "name": l.name,
                "open": l.open,
                "secret": l.secret,
            })
        })
        .collect();
    Ok(json!(list))
}

fn info(cur: At) -> Result<Value, String> {
    let ident = with_session(cur, |s| Ok(s.library.clone()))?;
    let (items, folders) = all(cur)?;
    let notes = items.iter().filter(|i| i.note).count();
    let tags: HashSet<&String> = items.iter().flat_map(|i| &i.tags).collect();
    Ok(json!({
        "id": ident.id,
        "root": cur.root,
        "name": ident.name,
        "assets": items.len() - notes,
        "notes": notes,
        "folders": folders.len(),
        "tags": tags.len(),
    }))
}

/// 検索の語・条件・並べ方は検索バーとスマートフォルダと同じ規則（crate::rules）で扱い、ほかの引数でさらに絞る。
fn list(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let order = crate::rules::listed(core, p)?;
    let (items, folders) = all(cur)?;
    let refs = Refs::new(&folders);
    let by_id: HashMap<&str, &StoredItem> = items.iter().map(|it| (it.id.as_str(), it)).collect();
    let tags = texts(p, "tags");
    let exts: Vec<String> = texts(p, "exts")
        .into_iter()
        .map(|e| e.trim_start_matches('.').to_lowercase())
        .collect();
    // None は絞り込まない。空の集まりはフォルダなし
    let within: Option<HashSet<String>> = match opt_text(p, "folder") {
        Some(id) if !id.is_empty() => {
            if !folders.iter().any(|f| f.id == id) {
                return Err(format!("ID「{id}」のフォルダが見つかりません"));
            }
            if p.get("deep").and_then(Value::as_bool) == Some(true) {
                Some(refs.within(&id))
            } else {
                Some(HashSet::from([id]))
            }
        }
        Some(_) => Some(HashSet::new()),
        None => None,
    };
    let kind = opt_text(p, "type");
    if let Some(k) = &kind
        && k != "note"
        && k != "asset"
    {
        return Err(format!(
            "type は note か asset を指定してください（指定：{k}）"
        ));
    }
    let hits: Vec<&StoredItem> = order
        .iter()
        .filter_map(|id| by_id.get(id.as_str()).copied())
        .filter(|it| {
            if kind.as_deref().is_some_and(|k| (k == "note") != it.note) {
                return false;
            }
            if !exts.is_empty() && !exts.contains(&it.ext) {
                return false;
            }
            if let Some(w) = &within {
                let ok = match &it.folder {
                    Some(f) => w.contains(f),
                    None => w.is_empty(),
                };
                if !ok {
                    return false;
                }
            }
            tags.iter()
                .all(|t| patchouli_rules::tag::has_tag(&it.tags, t))
        })
        .collect();
    let total = hits.len();
    let offset = number(p, "offset").unwrap_or(0);
    let limit = number(p, "limit").unwrap_or(50);
    let items: Vec<Value> = hits
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|it| out(it, &refs))
        .collect();
    Ok(json!({ "total": total, "items": items }))
}

fn tags(cur: At) -> Result<Value, String> {
    let (items, _) = all(cur)?;
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for t in items.iter().flat_map(|i| &i.tags) {
        *counts.entry(t).or_default() += 1;
    }
    let mut list: Vec<(&str, usize)> = counts.into_iter().collect();
    list.sort_by(|a, b| a.0.cmp(b.0));
    Ok(json!(
        list.into_iter()
            .map(|(tag, count)| json!({ "tag": tag, "count": count }))
            .collect::<Vec<_>>()
    ))
}

fn search_content(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    if !settings::auto_tag(core)? {
        return Err("AI 機能が無効になっています".into());
    }
    if !settings::content_search(core)? {
        return Err("AI 検索が無効になっています".into());
    }
    let query = text(p, "query")?;
    embed::warm()?;
    let thumbs = with_session(cur, |s| Ok(s.thumbs.clone()))?;
    let hits = serde_json::to_value(search::search(&thumbs, &query)?).map_err(|e| e.to_string())?;
    let (items, folders) = all(cur)?;
    let refs = Refs::new(&folders);
    let items: HashMap<&str, &StoredItem> = items.iter().map(|i| (i.id.as_str(), i)).collect();
    let limit = number(p, "limit").unwrap_or(20);
    let found: Vec<Value> = hits
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|h| {
            let it = items.get(h.get("id")?.as_str()?)?;
            let mut v = out(it, &refs);
            v["score"] = h["score"].clone();
            if let Some(at) = h.get("at") {
                v["at"] = at.clone();
            }
            Some(v)
        })
        .take(limit)
        .collect();
    Ok(json!(found))
}

/// 取り込んだものにタグと URL を付け、サムネイルとフックを用意して画面に知らせる。
fn added(
    core: &Core,
    cur: At,
    items: Vec<StoredItem>,
    tags: &[String],
    url: Option<String>,
) -> Result<Vec<StoredItem>, String> {
    let url = url.filter(|u| !u.trim().is_empty());
    let mut items = if tags.is_empty() && url.is_none() {
        items
    } else {
        let patch = ItemPatch {
            tags: (!tags.is_empty()).then(|| ListDiff {
                add: tags.to_vec(),
                remove: vec![],
            }),
            url,
            ..ItemPatch::default()
        };
        with(cur, |l| {
            items
                .into_iter()
                .map(|it| {
                    l.save_item(&it.id, &patch)?;
                    Ok(l.stored(&it.id)?.unwrap_or(it))
                })
                .collect()
        })?
    };
    let (thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    hooks::queue_items(core, HookEvent::Added, &items);
    if !jobs.is_empty() {
        make_thumbs(core, &plugins, &cache, jobs);
    }
    changed(core, items.clone(), vec![]);
    Ok(items)
}

fn outs(cur: At, items: &[StoredItem]) -> Result<Value, String> {
    let refs = refs(cur)?;
    Ok(json!(
        items.iter().map(|it| out(it, &refs)).collect::<Vec<_>>()
    ))
}

fn import(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let paths: Vec<PathBuf> = texts(p, "paths").into_iter().map(PathBuf::from).collect();
    if paths.is_empty() {
        return Err("取り込むファイルかフォルダのパスを指定してください".into());
    }
    let mv = match p.get("move").and_then(Value::as_bool) {
        Some(m) => m,
        None => settings::core_settings(core)?.import_mode == settings::ImportMode::Move,
    };
    let r = import_paths(core, cur.cur, cur.root, &paths, &place(p), mv)?;
    if !r.folders.is_empty() {
        let folders = with(cur, |l| l.cache().folders())?;
        emit(
            core,
            Changes {
                folders: Some(folders),
                ..Changes::default()
            },
        );
    }
    let items = added(core, cur, r.items, &texts(p, "tags"), opt_text(p, "url"))?;
    Ok(json!({
        "items": outs(cur, &items)?,
        "folders": r.folders.iter().map(|f| json!({ "id": f.id, "name": f.name })).collect::<Vec<_>>(),
        "skipped": r.skipped,
        "failed": r.failed,
    }))
}

fn import_bytes(
    core: &Core,
    cur: At,
    p: &Value,
    name: &str,
    bytes: &[u8],
    url: Option<String>,
) -> Result<Value, String> {
    let at = place(p);
    let it = with(cur, |l| l.import_data(name, bytes, &at))?;
    let items = added(core, cur, vec![it], &texts(p, "tags"), url)?;
    let refs = refs(cur)?;
    items
        .first()
        .map(|it| out(it, &refs))
        .ok_or_else(|| "取り込みに失敗しました".into())
}

/// URL などから作ったファイル名を、規則でファイル名に使える形にする。隠しファイルにならないよう先頭の . を外し、長さを 120 文字までにする。
fn file_safe(name: &str) -> String {
    let s = patchouli_rules::note::file_safe(name);
    let s = s.trim_start_matches('.');
    patchouli_rules::note::file_safe(&s.chars().take(120).collect::<String>())
}

fn ext_of_type(kind: &str) -> Option<&'static str> {
    let kind = kind.split(';').next()?.trim().to_ascii_lowercase();
    Some(match kind.as_str() {
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/avif" => "avif",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "audio/mpeg" => "mp3",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/ogg" => "ogg",
        "audio/flac" => "flac",
        "application/pdf" => "pdf",
        "text/plain" => "txt",
        _ => return None,
    })
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && let Some(v) = s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn import_url(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let url = net::parse(&text(p, "url")?)?;
    let referer = opt_text(p, "referer").filter(|r| !r.is_empty());
    let cookie = opt_text(p, "cookie").filter(|c| !c.is_empty());
    let sent = net::Sent {
        referer: referer.as_deref(),
        cookie: cookie.as_deref(),
    };
    let (head, body) = net::get_within(&url, |_| Ok(()), &sent, DOWNLOAD_LIMIT, DOWNLOAD_TIMEOUT)?;
    if !(200..300).contains(&head.status) {
        return Err(format!("{url}: 取得に失敗しました（{}）", head.status));
    }
    let from_url = || {
        Url::parse(&head.url)
            .ok()
            .and_then(|u| {
                u.path_segments()
                    .and_then(|mut s| s.next_back().map(percent_decode))
            })
            .filter(|n| !n.is_empty())
    };
    let base = file_safe(
        &opt_text(p, "name")
            .or_else(from_url)
            .unwrap_or_else(|| "download".into()),
    );
    let has_ext = std::path::Path::new(&base)
        .extension()
        .is_some_and(|e| !e.is_empty());
    let name = match head.kind.as_deref().and_then(ext_of_type) {
        Some(ext) if !has_ext => format!("{base}.{ext}"),
        _ => base,
    };
    import_bytes(core, cur, p, &name, &body, Some(url.to_string()))
}

fn decode_entities(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

fn page_title(url: &Url) -> Option<String> {
    let (head, body) = net::get(url, |_| Ok(())).ok()?;
    if !(200..300).contains(&head.status) {
        return None;
    }
    let html = String::from_utf8_lossy(&body);
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open = start + lower[start..].find('>')? + 1;
    let close = open + lower[open..].find("</title")?;
    let t = decode_entities(html[open..close].trim());
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    (!t.is_empty()).then_some(t)
}

fn add_link(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let url = net::parse(&text(p, "url")?)?;
    let name = opt_text(p, "name")
        .or_else(|| page_title(&url))
        .unwrap_or_else(|| url.host_str().unwrap_or("link").to_owned());
    let name = file_safe(&name);
    let body = shortcut::content(url.as_str());
    import_bytes(
        core,
        cur,
        p,
        &format!("{name}.{}", shortcut::EXT),
        body.as_bytes(),
        None,
    )
}

fn create_note(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let at = place(p);
    let name = crate::rules::note_name(core, p, opt_text(p, "name").as_deref())?;
    let it = with(cur, |l| l.create_note(&name, &at))?;
    let it = match opt_text(p, "body") {
        Some(body) => with(cur, |l| {
            l.save_item(
                &it.id,
                &ItemPatch {
                    body: Some(body),
                    ..ItemPatch::default()
                },
            )?;
            Ok(l.stored(&it.id)?.unwrap_or(it))
        })?,
        None => it,
    };
    let items = added(core, cur, vec![it], &texts(p, "tags"), opt_text(p, "url"))?;
    let refs = refs(cur)?;
    items
        .first()
        .map(|it| out(it, &refs))
        .ok_or_else(|| "ノートの作成に失敗しました".into())
}

fn write_note(core: &Core, cur: At, id: &str, body: &str) -> Result<Value, String> {
    let it = stored(cur, id)?;
    if !it.note {
        return Err(format!("「{}」はノートではありません", it.name));
    }
    let it = with(cur, |l| {
        l.sync_note(id, None, body, Writer::Outside)?;
        l.stored(id)
    })?;
    let it = it.ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))?;
    changed(core, vec![it.clone()], vec![]);
    hooks::queue(core, HookEvent::Changed, &[id.to_owned()]);
    crate::notes::refresh(core, &[id.to_owned()]);
    Ok(out(&it, &refs(cur)?))
}

fn diff(p: &Value, add: &str, remove: &str) -> Option<ListDiff> {
    let (add, remove) = (texts(p, add), texts(p, remove));
    (!add.is_empty() || !remove.is_empty()).then_some(ListDiff { add, remove })
}

fn update(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let id = text(p, "id")?;
    let patch = ItemPatch {
        tags: diff(p, "addTags", "removeTags"),
        aliases: diff(p, "addAliases", "removeAliases"),
        memo: opt_text(p, "memo"),
        url: opt_text(p, "url"),
        body: None,
    };
    let retag = patch.tags.is_some();
    let (conflict, it) = with(cur, |l| {
        let conflict = l.save_item(&id, &patch)?;
        Ok((conflict, l.stored(&id)?))
    })?;
    let it = it.ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))?;
    changed(core, vec![it.clone()], vec![]);
    if retag {
        hooks::queue(core, HookEvent::Edited, std::slice::from_ref(&id));
    }
    if patch.url.is_some() {
        relinked(core, cur.cur, &id)?;
    }
    if conflict.is_some() && (patch.memo.is_some() || patch.url.is_some()) {
        return Err(format!(
            "「{}」が外部で変更されていたため、書き換えずに再読み込みしました",
            it.name
        ));
    }
    Ok(out(&it, &refs(cur)?))
}

fn rename(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let id = text(p, "id")?;
    let name = text(p, "name")?;
    let (it, old, mut renamed) = with(cur, |l| {
        let old = l.stored(&id)?.map(|it| it.name).unwrap_or_default();
        let it = l.rename_item(&id, &name)?;
        let renamed = l.sync_link_names(&HashMap::from([(id.clone(), old.clone())]));
        Ok((it, old, renamed))
    })?;
    if old != it.name {
        hooks::queue(core, HookEvent::Edited, std::slice::from_ref(&id));
    }
    renamed.retain(|x| x.id != it.id);
    renamed.push(it.clone());
    changed(core, renamed, vec![]);
    Ok(out(&it, &refs(cur)?))
}

fn rename_tag(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let (from, to) = (text(p, "from")?, text(p, "to")?);
    if to.trim().is_empty() {
        return Err("新しい名前を指定してください".into());
    }
    let ids: Vec<String> = all(cur)?
        .0
        .into_iter()
        .filter(|it| patchouli_rules::tag::has_tag(&it.tags, &from))
        .map(|it| it.id)
        .collect();
    let keep = p.get("keepFrom").and_then(Value::as_bool).unwrap_or(false);
    let r = with(cur, |l| l.rename_tag(&from, &to, keep));
    let cache = with(cur, |l| Ok(l.cache()))?;
    let items: Vec<StoredItem> = cache
        .rows_by_id(&ids)?
        .into_iter()
        .map(|r| r.item)
        .collect();
    let covers = cache.tag_covers()?;
    hooks::queue(core, HookEvent::Edited, &ids);
    emit(
        core,
        Changes {
            items,
            tag_covers: Some(covers),
            ..Changes::default()
        },
    );
    r.map(|()| json!({ "items": ids.len() }))
}
