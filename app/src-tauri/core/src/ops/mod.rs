//! ライブラリを操作する口。権限を確かめてから、画面から操作したときと同じようにサムネイルとフックを用意し、画面に変わったものを知らせる。

pub mod list;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{Value, json};

use crate::ai::{embed, search};
use crate::library::api::{import_paths, recheck, relinked};
use crate::library::merge::Writer;
use crate::library::{
    Changes, ItemPatch, ListDiff, Place, StoredGroup, StoredItem, StoredProject, folder, shortcut,
};
use crate::net::{self, Url};
use crate::plugin::{HookEvent, hooks};
use crate::session::{Current, with, with_session};
use crate::thumb::api::{make_thumbs, plan_thumbs};
use crate::{Core, background, settings};
use list::{Op, Reach, permission_label};

/// ライブラリを開き終えるのを待つ長さ。CLI がアプリを起動した直後は、まだ開いていない。
const OPEN_WAIT: Duration = Duration::from_secs(60);
const DOWNLOAD_LIMIT: u64 = 2 << 30;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);

/// 操作を頼んできたもの。届く範囲と使える権限が決まる。
pub enum Caller<'a> {
    /// CLI・拡張機能・ほかのアプリ。許した権限で、ライブラリ全体に届く。
    Remote(&'a [String]),
    /// プラグインの WASM。届くのは渡された項目だけで、作る・書き換える・外に出すのは action と job の中だけ。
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
            if op.reach == Reach::Script {
                return Err(Refused::Denied(format!(
                    "操作「{method}」は、スクリプトからだけ使えます"
                )));
            }
            if !permissions.iter().any(|g| g == op.permission) {
                return Err(Refused::Denied(format!(
                    "plugin.json の permissions に「{}」が記載されていないため、「{label}」は使えません",
                    op.permission
                )));
            }
            let changes = ["create.", "write.", "export."]
                .iter()
                .any(|x| op.permission.starts_with(x));
            if changes && !action {
                return Err(Refused::Denied(format!(
                    "「{label}」は、右クリックメニュー・フック・job の中でだけ使えます"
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
                        "操作「{method}」はライブラリ全体を対象とするため、プラグインからは使えません"
                    )));
                }
                Reach::Outside if op.permission == "app.window" => {
                    return Err(Refused::Denied(format!(
                        "操作「{method}」は、プラグインからは使えません"
                    )));
                }
                _ => {}
            }
        }
    }
    Ok(op)
}

/// 権限を確かめてから操作する。
pub fn call(core: &Core, caller: &Caller, method: &str, p: &Value) -> Result<Value, String> {
    check(caller, method, p)?;
    run(core, method, p)
}

/// 権限を確かめずに操作する。確かめるのは呼ぶ側。
pub fn run(core: &Core, method: &str, p: &Value) -> Result<Value, String> {
    match method {
        "search.embed" => return embed_text(core, p),
        "export.clipboard" => {
            let s = text(p, "text")?;
            return arboard::Clipboard::new()
                .and_then(|mut c| c.set_text(s))
                .map(|()| Value::Null)
                .map_err(|e| format!("クリップボードにコピーできません：{e}"));
        }
        "export.file" => return export_file(core, p),
        "libraries.list" => return known_libraries(core),
        _ => {}
    }
    wait_open(core)?;
    let cur = core.current();
    match method {
        "library.info" => info(cur),
        "items.list" => list(cur, p),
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
        "projects.list" => projects(cur),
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
            let to = place(cur, p)?;
            let it = with(cur, |l| l.move_item(&id, &to))?;
            if (&before.project, &before.group) != (&it.project, &it.group) {
                hooks::queue(core, HookEvent::Edited, std::slice::from_ref(&id));
                changed(core, vec![it.clone()], vec![]);
            }
            Ok(out(&it, &refs(cur)?))
        }
        "projects.create" => {
            let p = with(cur, |l| l.create_project(&text(p, "name")?))?;
            let projects = with(cur, |l| l.cache().projects())?;
            emit(
                core,
                Changes {
                    projects: Some(projects),
                    ..Changes::default()
                },
            );
            Ok(json!({ "id": p.id, "name": p.name }))
        }
        "projects.rename" => {
            let from = project_name(cur, &text(p, "id")?)?;
            let to = text(p, "name")?;
            with(cur, |l| l.rename_project(&from, &to))?;
            recheck(core)?;
            Ok(Value::Null)
        }
        "projects.delete" => {
            let name = project_name(cur, &text(p, "id")?)?;
            let r = with(cur, |l| l.delete_project(&name));
            recheck(core)?;
            r.map(|()| Value::Null)
        }
        "groups.create" => {
            let at = place(cur, p)?;
            let g = with(cur, |l| l.create_group(&text(p, "name")?, &at))?;
            let groups = with(cur, |l| l.cache().groups())?;
            emit(
                core,
                Changes {
                    groups: Some(groups),
                    ..Changes::default()
                },
            );
            Ok(group_out(&g, &refs(cur)?))
        }
        "tags.rename" => rename_tag(core, cur, p),
        "items.delete" => {
            let id = text(p, "id")?;
            with(cur, |l| l.delete_item(&id))?;
            changed(core, vec![], vec![id]);
            Ok(Value::Null)
        }
        m if m.starts_with("folders.") => folders(core, cur, m, p),
        _ => Err(format!("操作「{method}」は存在しません")),
    }
}

fn folders(core: &Core, cur: &Current, method: &str, p: &Value) -> Result<Value, String> {
    let emit_folders = |core: &Core, with_projects: bool| -> Result<(), String> {
        let (folders, projects) = with(cur, |l| {
            let projects = if with_projects {
                Some(l.cache().projects()?)
            } else {
                None
            };
            Ok((l.cache().folders()?, projects))
        })?;
        emit(
            core,
            Changes {
                folders: Some(folders),
                projects,
                ..Changes::default()
            },
        );
        Ok(())
    };
    if method == "folders.list" {
        let kind = opt_text(p, "type");
        let folders: Vec<Value> = with(cur, |l| l.cache().folders())?
            .into_iter()
            .filter(|f| kind.as_ref().is_none_or(|k| *k == f.kind))
            .map(|f| {
                json!({ "id": f.id, "name": f.name, "type": f.kind, "mtime": f.mtime, "assets": f.assets })
            })
            .collect();
        return Ok(json!({ "folders": folders }));
    }
    if method == "folders.create" {
        let kind = text(p, "type")?;
        let f = with(cur, |l| {
            let assets = l.plugins().folder_assets(&kind);
            l.create_folder(&kind, &text(p, "name")?, assets)
        })?;
        emit_folders(core, f.assets)?;
        return Ok(json!({ "id": f.id, "name": f.name, "assets": f.assets }));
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
            let r = with(cur, |l| l.delete_folder(&id));
            recheck(core)?;
            r.map(|()| Value::Null)
        }
        "folders.setCover" => {
            let cover = folder::FolderCover {
                image: opt_text(p, "image"),
                text: opt_text(p, "text"),
            };
            with(cur, |l| l.set_folder_cover(&id, cover))?;
            emit_folders(core, false)?;
            Ok(Value::Null)
        }
        _ => {
            let (f, dir) = with(cur, |l| l.folder(&id))?;
            if f.assets {
                return Err(format!(
                    "拡張フォルダ「{}」の中は素材として扱うため、items.* で読み書きしてください",
                    f.name
                ));
            }
            match method {
                "folders.files" => Ok(json!({ "files": folder::files(&dir) })),
                "folders.read" => {
                    let data = folder::read_file(&dir, &text(p, "path")?)?;
                    Ok(json!({ "data": base64::engine::general_purpose::STANDARD.encode(data) }))
                }
                "folders.readText" => {
                    let path = text(p, "path")?;
                    let text = String::from_utf8(folder::read_file(&dir, &path)?)
                        .map_err(|_| format!("{path}: UTF-8 の文字列として読めません"))?;
                    Ok(json!({ "text": text }))
                }
                "folders.write" => {
                    let data = match opt_text(p, "text") {
                        Some(t) => t.into_bytes(),
                        None => base64_of(p)?,
                    };
                    folder::write_file(&dir, &text(p, "path")?, &data)?;
                    Ok(Value::Null)
                }
                "folders.remove" => {
                    folder::remove_file(&dir, &text(p, "path")?)?;
                    Ok(Value::Null)
                }
                _ => Err(format!("操作「{method}」は存在しません")),
            }
        }
    }
}

fn base64_of(p: &Value) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD
        .decode(text(p, "data")?.trim())
        .map_err(|e| format!("data を Base64 として読み込めませんでした：{e}"))
}

fn embed_text(core: &Core, p: &Value) -> Result<Value, String> {
    if !settings::auto_tag(core)? {
        return Err("AI 機能が無効になっています".into());
    }
    embed::warm()?;
    Ok(json!(embed::text(
        "sentence similarity",
        &text(p, "text")?
    )?))
}

fn export_file(core: &Core, p: &Value) -> Result<Value, String> {
    let name = text(p, "name")?;
    crate::library::check_name(&name)?;
    let data = base64_of(p)?;
    let Some(to) = core.host().save_file(&name) else {
        return Ok(Value::Null);
    };
    std::fs::write(&to, data)
        .map_err(|e| format!("「{}」への書き出しに失敗しました：{e}", to.display()))?;
    Ok(json!(to))
}

fn set_tags(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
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

fn replace(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
    let id = text(p, "id")?;
    let it = stored(cur, &id)?;
    if it.note {
        return Err(format!("「{}」は素材ではありません", it.name));
    }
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
    let mut items = vec![r?];
    let (thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    if !jobs.is_empty() {
        let core = core.clone();
        background::spawn(move || make_thumbs(&core, &plugins, &cache, jobs));
    }
    hooks::queue(core, HookEvent::Changed, std::slice::from_ref(&id));
    changed(core, items.clone(), vec![]);
    Ok(out(&items[0], &refs(cur)?))
}

pub fn wait_open(core: &Core) -> Result<(), String> {
    let until = Instant::now() + OPEN_WAIT;
    while core.current().lock().is_none() {
        if Instant::now() >= until {
            return Err("ライブラリが開かれていません".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

/// 項目があるか確かめる。ライブラリを開き終えていなければ待つ。
pub fn exists(core: &Core, id: &str) -> Result<(), String> {
    wait_open(core)?;
    stored(core.current(), id).map(|_| ())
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

fn number(p: &Value, key: &str) -> Option<usize> {
    p.get(key)
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
}

fn place(cur: &Current, p: &Value) -> Result<Place, String> {
    place_by_id(
        cur,
        opt_text(p, "project").filter(|s| !s.is_empty()),
        opt_text(p, "group").filter(|s| !s.is_empty()),
    )
}

/// ID で指した置き場所を、ライブラリが持つ形（プロジェクトは名前）にする。
pub fn place_by_id(
    cur: &Current,
    project: Option<String>,
    group: Option<String>,
) -> Result<Place, String> {
    let project = match project {
        Some(id) => Some(project_name(cur, &id)?),
        None => None,
    };
    Ok(Place { project, group })
}

fn project_name(cur: &Current, id: &str) -> Result<String, String> {
    with(cur, |l| l.cache().projects())?
        .into_iter()
        .find(|p| p.id == id)
        .map(|p| p.name)
        .ok_or_else(|| format!("ID「{id}」のプロジェクトが見つかりません"))
}

fn stored(cur: &Current, id: &str) -> Result<StoredItem, String> {
    with(cur, |l| l.stored(id))?.ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))
}

/// 所属を { id, name } で返すための表。
pub struct Refs {
    /// プロジェクトの名前 → ID
    projects: HashMap<String, String>,
    /// グループの ID → 名前
    groups: HashMap<String, String>,
}

impl Refs {
    pub fn new(projects: &[StoredProject], groups: &[StoredGroup]) -> Refs {
        Refs {
            projects: projects
                .iter()
                .map(|p| (p.name.clone(), p.id.clone()))
                .collect(),
            groups: groups
                .iter()
                .map(|g| (g.id.clone(), g.name.clone()))
                .collect(),
        }
    }

    pub fn project(&self, name: Option<&str>) -> Value {
        name.map_or(
            Value::Null,
            |n| json!({ "id": self.projects.get(n), "name": n }),
        )
    }

    pub fn group(&self, id: Option<&str>) -> Value {
        id.map_or(
            Value::Null,
            |g| json!({ "id": g, "name": self.groups.get(g) }),
        )
    }
}

fn refs(cur: &Current) -> Result<Refs, String> {
    with(cur, |l| {
        let c = l.cache();
        Ok(Refs::new(&c.projects()?, &c.groups()?))
    })
}

fn group_out(g: &StoredGroup, refs: &Refs) -> Value {
    json!({
        "id": g.id,
        "name": g.name,
        "project": refs.project(g.project.as_deref()),
        "parent": refs.group(g.parent.as_deref()),
    })
}

fn out(it: &StoredItem, refs: &Refs) -> Value {
    let mut v = json!({
        "id": it.id,
        "name": it.name,
        "ext": it.ext,
        "type": if it.note { "note" } else { "asset" },
        "project": refs.project(it.project.as_deref()),
        "group": refs.group(it.group.as_deref()),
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
        core.emit("library-changed", &c);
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

/// 外から指定できるライブラリ。ID のないものは指定できないので除く。
fn known_libraries(core: &Core) -> Result<Value, String> {
    let default = settings::remote(core)?.library;
    let list: Vec<Value> = crate::library::api::libraries(core)?
        .into_iter()
        .filter_map(|l| {
            let id = l.id?;
            Some(json!({
                "default": default.as_deref() == Some(id.as_str()),
                "id": id,
                "name": l.name,
                "path": l.path,
                "current": l.current,
                "secret": l.secret,
            }))
        })
        .collect();
    Ok(json!(list))
}

fn info(cur: &Current) -> Result<Value, String> {
    let (s, ident) = with_session(cur, |s| Ok((s.lib.snapshot()?, s.library.clone())))?;
    let notes = s.items.iter().filter(|i| i.note).count();
    let tags: HashSet<&String> = s.items.iter().flat_map(|i| &i.tags).collect();
    Ok(json!({
        "id": ident.id,
        "root": s.root,
        "name": ident.name,
        "assets": s.items.len() - notes,
        "notes": notes,
        "projects": s.projects.len(),
        "groups": s.groups.len(),
        "tags": tags.len(),
    }))
}

fn has_tag(it: &StoredItem, tag: &str) -> bool {
    it.tags.iter().any(|t| {
        t == tag
            || t.strip_prefix(tag)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

fn list(cur: &Current, p: &Value) -> Result<Value, String> {
    let (s, cache, plugins) = with_session(cur, |s| {
        Ok((s.lib.snapshot()?, s.lib.cache(), Arc::clone(&s.plugins)))
    })?;
    let refs = Refs::new(&s.projects, &s.groups);
    let words: Vec<String> = opt_text(p, "query")
        .unwrap_or_default()
        .to_lowercase()
        .split_whitespace()
        .map(str::to_owned)
        .collect();
    // プラグインの inspect が返した文も照らし合わせる。いま使っているプラグインのものだけ
    let inspected = if words.is_empty() {
        HashMap::new()
    } else {
        let names = plugins.inspect_names();
        let mut texts = cache.inspect_texts(None)?;
        for v in texts.values_mut() {
            v.retain(|(plugin, _)| names.contains_key(plugin));
        }
        texts
    };
    let tags = texts(p, "tags");
    let exts: Vec<String> = texts(p, "exts")
        .into_iter()
        .map(|e| e.trim_start_matches('.').to_lowercase())
        .collect();
    // 空文字列は所属なし
    let project = match opt_text(p, "project") {
        Some(id) if !id.is_empty() => Some(
            s.projects
                .iter()
                .find(|x| x.id == id)
                .map(|x| x.name.clone())
                .ok_or_else(|| format!("ID「{id}」のプロジェクトが見つかりません"))?,
        ),
        other => other,
    };
    let group = opt_text(p, "group");
    let kind = opt_text(p, "type");
    if let Some(k) = &kind
        && k != "note"
        && k != "asset"
    {
        return Err(format!(
            "type は note か asset を指定してください（指定：{k}）"
        ));
    }
    let mut hits: Vec<&StoredItem> = s
        .items
        .iter()
        .filter(|it| {
            if kind.as_deref().is_some_and(|k| (k == "note") != it.note) {
                return false;
            }
            if !exts.is_empty() && !exts.contains(&it.ext) {
                return false;
            }
            if let Some(pr) = &project
                && it.project.as_deref().unwrap_or("") != pr
            {
                return false;
            }
            if group.is_some() && it.group != group {
                return false;
            }
            if !tags.iter().all(|t| has_tag(it, t)) {
                return false;
            }
            if words.is_empty() {
                return true;
            }
            let hay = [
                it.name.as_str(),
                it.memo.as_str(),
                it.body.as_deref().unwrap_or(""),
            ]
            .into_iter()
            .chain(it.aliases.iter().flatten().map(String::as_str))
            .chain(
                inspected
                    .get(&it.file)
                    .into_iter()
                    .flatten()
                    .map(|(_, t)| t.as_str()),
            )
            .collect::<Vec<_>>()
            .join("\n")
            .to_lowercase();
            words.iter().all(|w| hay.contains(w))
        })
        .collect();
    hits.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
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

fn tags(cur: &Current) -> Result<Value, String> {
    let s = with(cur, |l| l.snapshot())?;
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for t in s.items.iter().flat_map(|i| &i.tags) {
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

fn projects(cur: &Current) -> Result<Value, String> {
    let s = with(cur, |l| l.snapshot())?;
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for p in s.items.iter().filter_map(|i| i.project.as_deref()) {
        *counts.entry(p).or_default() += 1;
    }
    let projects: Vec<Value> = s
        .projects
        .iter()
        .map(|p| {
            json!({
                "id": p.id,
                "name": p.name,
                "type": p.kind,
                "count": counts.get(p.name.as_str()).copied().unwrap_or(0),
            })
        })
        .collect();
    let refs = Refs::new(&s.projects, &s.groups);
    let groups: Vec<Value> = s.groups.iter().map(|g| group_out(g, &refs)).collect();
    Ok(json!({ "projects": projects, "groups": groups }))
}

fn search_content(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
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
    let s = with(cur, |l| l.snapshot())?;
    let refs = Refs::new(&s.projects, &s.groups);
    let items: HashMap<&str, &StoredItem> = s.items.iter().map(|i| (i.id.as_str(), i)).collect();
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
    cur: &Current,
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
        let core = core.clone();
        background::spawn(move || make_thumbs(&core, &plugins, &cache, jobs));
    }
    changed(core, items.clone(), vec![]);
    Ok(items)
}

fn outs(cur: &Current, items: &[StoredItem]) -> Result<Value, String> {
    let refs = refs(cur)?;
    Ok(json!(
        items.iter().map(|it| out(it, &refs)).collect::<Vec<_>>()
    ))
}

fn import(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
    let paths: Vec<PathBuf> = texts(p, "paths").into_iter().map(PathBuf::from).collect();
    if paths.is_empty() {
        return Err("取り込むファイルかフォルダのパスを指定してください".into());
    }
    let mv = match p.get("move").and_then(Value::as_bool) {
        Some(m) => m,
        None => settings::app_settings(core)?.import_mode == settings::ImportMode::Move,
    };
    let r = import_paths(cur, &paths, &place(cur, p)?, mv)?;
    if !r.groups.is_empty() {
        let groups = with(cur, |l| l.cache().groups())?;
        emit(
            core,
            Changes {
                groups: Some(groups),
                ..Changes::default()
            },
        );
    }
    let items = added(core, cur, r.items, &texts(p, "tags"), opt_text(p, "url"))?;
    Ok(json!({
        "items": outs(cur, &items)?,
        "groups": r.groups.iter().map(|g| json!({ "id": g.id, "name": g.name })).collect::<Vec<_>>(),
        "skipped": r.skipped,
        "failed": r.failed,
    }))
}

fn import_bytes(
    core: &Core,
    cur: &Current,
    p: &Value,
    name: &str,
    bytes: &[u8],
    url: Option<String>,
) -> Result<Value, String> {
    let at = place(cur, p)?;
    let it = with(cur, |l| l.import_data(name, bytes, &at))?;
    let items = added(core, cur, vec![it], &texts(p, "tags"), url)?;
    let refs = refs(cur)?;
    items
        .first()
        .map(|it| out(it, &refs))
        .ok_or_else(|| "取り込みに失敗しました".into())
}

/// Windows でファイル名に使えない文字を「_」にする。
fn file_safe(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| {
            if c.is_control() || r#"\/:*?"<>|"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let s = s
        .trim()
        .trim_start_matches('.')
        .trim_end_matches(['.', ' ']);
    s.chars().take(120).collect()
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

fn import_url(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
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

fn add_link(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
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

fn create_note(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
    let at = place(cur, p)?;
    let it = with(cur, |l| l.create_note(&text(p, "name")?, &at))?;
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

fn write_note(core: &Core, cur: &Current, id: &str, body: &str) -> Result<Value, String> {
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
    Ok(out(&it, &refs(cur)?))
}

fn diff(p: &Value, add: &str, remove: &str) -> Option<ListDiff> {
    let (add, remove) = (texts(p, add), texts(p, remove));
    (!add.is_empty() || !remove.is_empty()).then_some(ListDiff { add, remove })
}

fn update(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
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
        relinked(core, cur, &id)?;
    }
    if conflict.is_some() && (patch.memo.is_some() || patch.url.is_some()) {
        return Err(format!(
            "「{}」がアプリの外で変更されていたため、書き換えずに読み込み直しました",
            it.name
        ));
    }
    Ok(out(&it, &refs(cur)?))
}

fn rename(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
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

fn rename_tag(core: &Core, cur: &Current, p: &Value) -> Result<Value, String> {
    let (from, to) = (text(p, "from")?, text(p, "to")?);
    if to.trim().is_empty() {
        return Err("新しい名前を指定してください".into());
    }
    let ids: Vec<String> = with(cur, |l| l.snapshot())?
        .items
        .into_iter()
        .filter(|it| has_tag(it, &from))
        .map(|it| it.id)
        .collect();
    let r = with(cur, |l| l.rename_tag(&from, &to, false));
    let (items, covers) = with(cur, |l| {
        let items: Vec<StoredItem> = ids
            .iter()
            .filter_map(|id| l.stored(id).ok().flatten())
            .collect();
        Ok((items, l.cache().tag_covers()?))
    })?;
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
