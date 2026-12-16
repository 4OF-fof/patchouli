//! ライブラリを操作する口。画面から操作したときと同じようにサムネイルを用意し、画面に変わったものを知らせる。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use serde_json::{Map, Value, json};

use crate::ai::{embed, search};
use crate::archive::{Failed, api as archive};
use crate::library::api::{import_paths, recheck, relinked};
use crate::library::cache::Rows;
use crate::library::merge::Writer;
use crate::library::trash::{self, Deleted};
use crate::library::{
    Changes, CustomPatch, ItemPatch, Library, ListDiff, Place, StoredFolder, StoredItem, folder,
    shortcut,
};
use crate::net::{self, Url};
use crate::plugin::api::call;
use crate::session::{self, Current, Session};
use crate::thumb::api::{make_thumbs, plan_thumbs};
use crate::{Core, settings};
use patchouli_proto::{CUSTOM_KEY, RpcError, code};

const DOWNLOAD_LIMIT: u64 = 2 << 30;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);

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
fn all(at: At) -> Result<(Arc<Rows>, Vec<StoredFolder>), String> {
    let cache = with(at, |l| Ok(l.cache()))?;
    Ok(cache
        .load()?
        .map_or_else(Default::default, |s| (s.rows, s.folders)))
}

fn failed(e: String) -> RpcError {
    RpcError::new(code::FAILED, e)
}

/// 操作を頼んできた口。
#[derive(Clone, Copy)]
pub struct Caller<'a> {
    pub conn: u64,
    /// ノートの同時編集で、ほかの参加者に見せる名前
    pub name: &'a str,
    /// 項目の custom の名前空間
    pub space: &'a str,
}

/// 口から受けた操作。権限とライブラリを見せてよいかは呼ぶ側が確かめる。
/// library は操作するライブラリの ID で、開いていなければ CLOSED で断る。
pub fn run(
    core: &Core,
    library: Option<&str>,
    by: Caller,
    method: &str,
    p: &Value,
) -> Result<Value, RpcError> {
    let op = patchouli_proto::ops::op(method)
        .ok_or_else(|| RpcError::new(code::NOT_FOUND, format!("操作「{method}」は存在しません")))?;
    if op.reach == patchouli_proto::ops::Reach::Outside {
        return match method {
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
            crate::notes::call(&at, by.conn, by.name, method, p)
        }
        "work.request" => {
            let high = opt_text(p, "priority").is_none_or(|x| x == "high");
            crate::work::request(&at, by.conn, &texts(p, "ids"), high);
            Ok(Value::Null)
        }
        "work.snapshot" => Ok(crate::work::snapshot(&at)),
        m if m.starts_with("archive.") => archive_op(&at, m, p).map_err(|e| match e {
            Failed::Password { wrong } => RpcError {
                code: code::PASSWORD,
                message: if wrong {
                    "パスワードが正しくありません".into()
                } else {
                    "パスワードが必要です".into()
                },
                data: Some(json!({ "wrong": wrong })),
            },
            Failed::Other(e) => failed(e),
        }),
        _ => {
            let purge = p.get("purgeTrashed").and_then(Value::as_bool) == Some(true);
            let (r, names) = trash::asking(purge, || library_op(&at, by.space, method, p));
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

fn archive_op(core: &Core, method: &str, p: &Value) -> Result<Value, Failed> {
    let password = opt_text(p, "password").filter(|w| !w.is_empty());
    match method {
        "archive.entries" => Ok(json!(archive::archive_entries(
            core,
            text(p, "id")?,
            password,
            job(p)?
        )?)),
        "archive.extract" => Ok(json!(archive::archive_extract(
            core,
            text(p, "id")?,
            text(p, "path")?,
            password,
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
            let paths = texts(p, "paths");
            archive::archive_thumbs(core, text(p, "id")?, paths, password, job(p)?)?;
            Ok(Value::Null)
        }
        "archive.stop" => {
            archive::archive_stop(job(p)?);
            Ok(Value::Null)
        }
        _ => Err(format!("操作「{method}」は存在しません").into()),
    }
}

/// 1 つのライブラリの操作。core はそのライブラリに絞ったもの。space は頼んできた口の、項目の custom の名前空間。
fn library_op(core: &Core, space: &str, method: &str, p: &Value) -> Result<Value, String> {
    use crate::library::api as lib;
    match method {
        "library.open" | "library.info" => library_info(core),
        "library.seal" | "library.unseal" => {
            let at = At::of(core)?;
            let vault = crate::store::vault::find(&at.root)
                .ok_or("秘匿ライブラリではないため、暗号化できません")?;
            let t = text(p, "text")?;
            let out = if method == "library.seal" {
                vault.seal_text(space, &t)
            } else {
                vault.open_text(space, &t)
            };
            Ok(json!({ "text": out.map_err(|e| e.to_string())? }))
        }
        "items.snapshot" => snapshot(core),
        "items.search" | "items.candidates" | "items.match" => crate::rules::call(core, method, p),
        "trash.list" => {
            let query = opt_text(p, "query").unwrap_or_default();
            let mut list = json!(lib::trash_list(core, &query)?);
            for t in list.as_array_mut().into_iter().flatten() {
                if let Some(m) = t.as_object_mut()
                    && let Some(f) = m.remove("file")
                {
                    m.insert("filePath".into(), f);
                }
            }
            Ok(list)
        }
        "trash.restore" => {
            let items = lib::restore_trashed(core, texts(p, "ids"))?;
            Ok(outs(&items))
        }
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
            let jacket = p.get("jacket").and_then(Value::as_bool) == Some(true);
            match (opt_text(p, "path"), opt_text(p, "data")) {
                (Some(path), _) => Ok(json!(crate::thumb::api::pick_custom_thumb(
                    core,
                    id,
                    Path::new(&path),
                    jacket
                )?)),
                (None, Some(_)) => {
                    let data = base64_of(p)?;
                    let tmp =
                        crate::store::work_dir(&format!("thumb-{}", uuid::Uuid::new_v4().simple()));
                    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
                    let file = tmp.join("thumb.png");
                    std::fs::write(&file, data).map_err(|e| e.to_string())?;
                    let r = crate::thumb::api::pick_custom_thumb(core, id, &file, jacket);
                    let _ = std::fs::remove_dir_all(&tmp);
                    Ok(json!(r?))
                }
                (None, None) => {
                    crate::thumb::api::clear_custom_thumb(core, id).map(|()| Value::Null)
                }
            }
        }
        "items.view" => Ok(json!(call::item_view(core, text(p, "id")?)?)),
        "items.details" => Ok(json!(call::item_details(core, texts(p, "ids"))?)),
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
        "orphans.relink" => {
            let meta = PathBuf::from(text(p, "meta")?);
            lib::relink_meta(core, meta, text(p, "to")?)?;
            Ok(Value::Null)
        }
        "orphans.discard" => {
            lib::discard_meta(core, PathBuf::from(text(p, "meta")?))?;
            Ok(Value::Null)
        }
        "items.update" | "items.move" | "items.delete" => {
            // 1 件ずつ書くので、途中で断ると前の項目だけが書き換わる。メモを付けられない項目は先に断る
            if method == "items.update" && opt_text(p, "memo").is_some() {
                let at = At::of(core)?;
                for id in texts(p, "ids") {
                    let it = stored(at.as_ref(), &id)?;
                    if it.note {
                        return Err(format!(
                            "「{}」はノートのため、メモを付けられません",
                            it.name
                        ));
                    }
                }
            }
            each(p, |one| exec(core, space, method, one))
        }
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
        _ => exec(core, space, method, p),
    }
}

/// 開いているライブラリの ID・名前・数。core はそのライブラリに絞ったもの。
pub fn library_info(core: &Core) -> Result<Value, String> {
    let at = At::of(core)?;
    let mut v = info(at.as_ref())?;
    if crate::store::vault::mounted(&at.root) {
        v["secret"] = json!(true);
    }
    Ok(v)
}

/// すべての項目とフォルダとタグの説明。
fn snapshot(core: &Core) -> Result<Value, String> {
    let at = At::of(core)?;
    let cur = at.as_ref();
    let (items, folders) = all(cur)?;
    let (covers, orphans) = with(cur, |l| Ok((l.cache().tag_covers()?, l.orphans().to_vec())))?;
    let mut m = Map::new();
    m.insert("items".into(), outs(items.items()));
    m.insert("folders".into(), json!(folders));
    m.insert("tagCovers".into(), Value::Object(covers));
    m.insert("orphans".into(), json!(orphans));
    Ok(Value::Object(m))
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
fn exec(core: &Core, space: &str, method: &str, p: &Value) -> Result<Value, String> {
    let owned = At::of(core)?;
    let cur = owned.as_ref();
    match method {
        "library.info" => info(cur),
        "items.list" => list(core, cur, p),
        "items.get" => {
            let id = text(p, "id")?;
            let it = stored(cur, &id)?;
            Ok(it.outgoing())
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
        "items.update" => update(core, cur, space, p),
        "items.rename" => rename(core, cur, p),
        "items.move" => {
            let id = text(p, "id")?;
            let before = stored(cur, &id)?;
            let to = place(p);
            let it = with(cur, |l| l.move_item(&id, &to))?;
            if before.folder != it.folder {
                changed(core, vec![it.clone()], vec![]);
            }
            Ok(it.outgoing())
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
            items
                .first()
                .map(|it| it.outgoing())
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
        let folders = with(cur, |l| l.cache().folders())?;
        return Ok(json!({ "folders": folders }));
    }
    if method == "folders.create" {
        let at = place(p);
        let f = with(cur, |l| l.create_folder(&text(p, "name")?, &at))?;
        emit_folders(core)?;
        return Ok(json!(f));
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
    changed(core, vec![it.clone()], vec![]);
    Ok(it.outgoing())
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
    changed(core, items.clone(), vec![]);
    Ok(items[0].outgoing())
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

/// フォルダの親子をたどる表。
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

fn info(cur: At) -> Result<Value, String> {
    let ident = with_session(cur, |s| Ok(s.library.clone()))?;
    let (items, folders) = all(cur)?;
    let notes = items.items().filter(|i| i.note).count();
    let tags: HashSet<&String> = items.items().flat_map(|i| &i.tags).collect();
    Ok(json!({
        "id": ident.id,
        "rootPath": cur.root,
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
    let by_id: HashMap<&str, &StoredItem> = items.items().map(|it| (it.id.as_str(), it)).collect();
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
        .map(|it| it.outgoing())
        .collect();
    Ok(json!({ "total": total, "items": items }))
}

fn tags(cur: At) -> Result<Value, String> {
    let (items, _) = all(cur)?;
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for t in items.items().flat_map(|i| &i.tags) {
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
    let (items, _) = all(cur)?;
    let items: HashMap<&str, &StoredItem> = items.items().map(|i| (i.id.as_str(), i)).collect();
    let only: Option<HashSet<String>> = p.get("ids").map(|_| texts(p, "ids").into_iter().collect());
    let limit = number(p, "limit").unwrap_or(search::MAX_HITS);
    let hits = search::search(&thumbs, &query, limit, |id| {
        items.contains_key(id) && only.as_ref().is_none_or(|o| o.contains(id))
    })?;
    let hits = serde_json::to_value(hits).map_err(|e| e.to_string())?;
    let found: Vec<Value> = hits
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|h| {
            let it = items.get(h.get("id")?.as_str()?)?;
            let mut v = it.outgoing();
            v["score"] = h["score"].clone();
            if let Some(at) = h.get("at") {
                v["at"] = at.clone();
            }
            Some(v)
        })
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
    if !jobs.is_empty() {
        make_thumbs(core, &plugins, &cache, jobs);
    }
    changed(core, items.clone(), vec![]);
    Ok(items)
}

/// json! に Value を入れると丸ごと作り直すので、大きな一覧は Value のまま組み立てる。
fn outs<'a>(items: impl IntoIterator<Item = &'a StoredItem>) -> Value {
    let items: Vec<&StoredItem> = items.into_iter().collect();
    Value::Array(crate::pool::map_large(&items, |it| it.outgoing()))
}

fn import(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let paths: Vec<PathBuf> = texts(p, "paths").into_iter().map(PathBuf::from).collect();
    if paths.is_empty() {
        return Err("取り込むファイルかフォルダのパスを指定してください".into());
    }
    let r = import_paths(core, cur.cur, cur.root, &paths, &place(p))?;
    if !r.folders.is_empty() || r.canceled {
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
        "items": outs(&items),
        "folders": r.folders.iter().map(|f| json!({ "id": f.id, "name": f.name })).collect::<Vec<_>>(),
        "skipped": r.skipped,
        "failed": r.failed,
        "canceled": r.canceled,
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
    items
        .first()
        .map(|it| it.outgoing())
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
        "image/heic" => "heic",
        "image/tiff" => "tiff",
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
    items
        .first()
        .map(|it| it.outgoing())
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
    crate::notes::refresh(core, &[id.to_owned()]);
    Ok(it.outgoing())
}

fn diff(p: &Value, add: &str, remove: &str) -> Option<ListDiff> {
    let (add, remove) = (texts(p, add), texts(p, remove));
    (!add.is_empty() || !remove.is_empty()).then_some(ListDiff { add, remove })
}

fn custom(p: &Value, space: &str) -> Result<Option<CustomPatch>, String> {
    match p.get(CUSTOM_KEY) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Object(m)) => Ok(Some(CustomPatch {
            space: space.to_owned(),
            values: m.clone(),
        })),
        Some(_) => Err("「custom」にはオブジェクトを指定してください".into()),
    }
}

fn update(core: &Core, cur: At, space: &str, p: &Value) -> Result<Value, String> {
    let id = text(p, "id")?;
    let patch = ItemPatch {
        tags: diff(p, "addTags", "removeTags"),
        aliases: diff(p, "addAliases", "removeAliases"),
        memo: opt_text(p, "memo"),
        url: opt_text(p, "url"),
        body: None,
        custom: custom(p, space)?,
    };
    let (conflict, it) = with(cur, |l| {
        let conflict = l.save_item(&id, &patch)?;
        Ok((conflict, l.stored(&id)?))
    })?;
    let it = it.ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))?;
    changed(core, vec![it.clone()], vec![]);
    if patch.url.is_some() {
        relinked(core, cur.cur, &id)?;
    }
    if conflict.is_some() && (patch.memo.is_some() || patch.url.is_some()) {
        return Err(format!(
            "「{}」が外部で変更されていたため、書き換えずに再読み込みしました",
            it.name
        ));
    }
    Ok(it.outgoing())
}

fn rename(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let id = text(p, "id")?;
    let name = text(p, "name")?;
    let (it, mut renamed) = with(cur, |l| {
        let old = l.stored(&id)?.map(|it| it.name).unwrap_or_default();
        let it = l.rename_item(&id, &name)?;
        let renamed = l.sync_link_names(&HashMap::from([(id.clone(), old)]));
        Ok((it, renamed))
    })?;
    renamed.retain(|x| x.id != it.id);
    renamed.push(it.clone());
    changed(core, renamed, vec![]);
    Ok(it.outgoing())
}

fn rename_tag(core: &Core, cur: At, p: &Value) -> Result<Value, String> {
    let (from, to) = (text(p, "from")?, text(p, "to")?);
    if to.trim().is_empty() {
        return Err("新しい名前を指定してください".into());
    }
    let ids: Vec<String> = all(cur)?
        .0
        .items()
        .filter(|it| patchouli_rules::tag::has_tag(&it.tags, &from))
        .map(|it| it.id.clone())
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
