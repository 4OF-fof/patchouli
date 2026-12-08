use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::Core;
use crate::ai::content;
use crate::archive;
use crate::background::{self, Scene};
use crate::framed::Raw;
use crate::library::cache::{self, Cache};
use crate::library::merge::{Synced, Writer};
use crate::library::trash::{self, Deleted, Trashed};
use crate::library::{
    self, ItemPatch, Library, LibraryState, Opened, Place, StoredFolder, StoredItem, import,
};
use crate::plugin::api::{dev_places, plugin_dir, plugin_ids};
use crate::plugin::{HookEvent, Registry, Runner, hooks};
use crate::search;
use crate::session::{
    Current, Session, cache_dir, library_root, next_session, root_of, with, with_session,
};
use crate::settings;
use crate::store::{self, seal, vault};
use crate::thumb;
use crate::thumb::api::{make_thumbs, plan_thumbs, spawn_thumbs};
use crate::workspace;

/// 開いているライブラリのロック。ほかのアプリが同じライブラリを開いて、キャッシュやメタ情報を書き合わないようにする。
static LOCKED: Mutex<Option<(PathBuf, std::fs::File)>> = Mutex::new(None);

/// 切り替える前の秘匿ライブラリの裏の処理を待つ長さ。
const SWITCH_WAIT: Duration = Duration::from_secs(10);

/// root のロックを取る。もう取ってあれば None。切り替える前のライブラリのロックは、切り替え終えるまで放さない。
fn lock_library(root: &Path) -> Result<Option<std::fs::File>, String> {
    let held = LOCKED.lock().unwrap_or_else(|e| e.into_inner());
    if held.as_ref().is_some_and(|(r, _)| r == root) {
        return Ok(None);
    }
    let dir = root.join(library::STATE_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = dir.join("lock");
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Err(format!(
            "このライブラリ（{}）は別のウィンドウで開いています",
            root.display()
        )),
        Err(std::fs::TryLockError::Error(e)) => Err(format!("{}: {e}", path.display())),
    }
}

/// 起動時に裏で開くのと、画面が開くのが重なっても、1 つずつ開く。
static OPENING: Mutex<()> = Mutex::new(());

/// 設定のライブラリを開く。同じライブラリをもう開いていれば、開き直さずにいまの中身を返す。
pub fn open(core: &Core) -> Result<Opened, String> {
    let _held = OPENING.lock().unwrap_or_else(|e| e.into_inner());
    let root = library::canonical(&library_root(core)?)?;
    if let Some(opened) = reopen(core, &root) {
        return opened;
    }
    let secret = seal::is_secret(&root);
    if secret && !vault::mounted(&root) && !seal::unlock_remembered(&root)? {
        let name =
            library::identity::read(&root).map_or_else(|| library::name_of(&root), |i| i.name);
        return Err(format!("秘匿ライブラリ「{name}」はロックされています"));
    }
    let lock = lock_library(&root)?;
    // 切り替える前のライブラリの裏の処理を止める。ここより前に開いていれば、それは別のライブラリ
    let stopping = {
        let g = core.current().lock();
        g.as_ref().map(|s| {
            s.plugins.stop();
            s.lib.root().to_owned()
        })
    };
    if let Some(prev) = stopping {
        background::stop(core, Scene::Library);
        // 秘匿ライブラリは、このあと鍵を手放すと読み書きできなくなる。新しいライブラリの処理を始める前に待つ
        if vault::mounted(&prev) && !background::wait(Scene::Library, SWITCH_WAIT) {
            log::warn!("裏の処理が終わらないまま、秘匿ライブラリを閉じる");
        }
    }
    let identity = library::identity::ensure(&root)?;
    let (plugins, plugin_problems) =
        Registry::open(&root, &plugin_dir(core, &root)?, dev_places(core).as_ref());
    let plugins = Arc::new(plugins);
    if let Err(e) = settings::remember(core, &root, plugin_ids(&root).unwrap_or_default()) {
        log::warn!("開いたライブラリを覚えられない: {e}");
    }
    let cache_dir = cache_dir(core, &root);
    let cache_path = cache::path_for(&cache_dir, &root);
    cache::touch(&cache_path);
    let cache = Arc::new(Cache::open(&cache_path, &root));
    if !secret {
        let (dir, root) = (cache_dir.clone(), root.clone());
        background::spawn(&library::WORK, move || cache::sweep(&dir, &root));
    }
    let thumbs = thumb::dir_for(&cache_dir, &root);
    store::create_dir_all(&thumbs).map_err(|e| format!("{}: {e}", thumbs.display()))?;
    let archives = archive::dir_for(&cache_dir, &root);
    store::create_dir_all(&archives).map_err(|e| format!("{}: {e}", archives.display()))?;
    // 秘匿ライブラリのファイルは、画面には専用の読み込み口から渡す
    if !secret {
        for dir in [&root, &thumbs, &archives] {
            core.host().allow_dir(dir)?;
        }
    }
    let (lib, mut opened, checking) =
        match Library::cached(&root, Arc::clone(&plugins), Arc::clone(&cache)) {
            Some((lib, opened)) => (lib, opened, true),
            None => {
                let since = std::time::SystemTime::now();
                let (lib, mut scan) =
                    Library::scan(&root, Arc::clone(&plugins), Arc::clone(&cache))?;
                let thumbs_job = plan_thumbs(
                    &plugins,
                    &thumbs,
                    &cache,
                    scan.items.iter_mut().map(|r| &mut r.item),
                );
                let all_found = thumbs_job.2 && scan.problems.is_empty();
                let opened = lib.opened(scan);
                spawn_thumbs(
                    core, &plugins, &cache, &thumbs, thumbs_job, all_found, since,
                );
                (lib, opened, false)
            }
        };
    opened.problems.extend(plugin_problems);
    opened.library = Some(identity.clone());
    opened.secret = secret;
    opened.tabs = workspace::tabs(core, &root, &identity.id).unwrap_or_else(|e| {
        opened.problems.push(e);
        None
    });
    let runner = Arc::new(Mutex::new(Runner::new(Arc::clone(&plugins))));
    let id = next_session();
    let session = Session {
        id,
        library: identity,
        lib,
        thumbs: thumbs.clone(),
        archives,
        plugins: Arc::clone(&plugins),
        runner,
        latest: HashMap::new(),
        problems: opened.problems.clone(),
        search: search::Shared::default(),
        edited: HashSet::new(),
        // 秘匿ライブラリは、置き場所の名前が暗号化してあるので見張らない
        watch: if secret {
            None
        } else {
            library::watch::start(core, id, &root)
        },
    };
    let prev = core.current().lock().replace(session).map(|s| {
        s.plugins.stop();
        s.lib.root().to_owned()
    });
    // 切り替える前の秘匿ライブラリは、鍵を手放して閉じる
    if let Some(prev) = prev.filter(|p| *p != root && vault::mounted(p)) {
        seal::lock(&prev);
    }
    if let Some(file) = lock {
        *LOCKED.lock().unwrap_or_else(|e| e.into_inner()) = Some((root.clone(), file));
    }
    // キャッシュから開いたときは、確かめ終えてから作る
    if !checking && settings::auto_tag(core).unwrap_or(false) {
        content::collect(core, &plugins, &opened.items, &thumbs);
    }
    if !checking {
        crate::plugin::inspect::plan(core);
    }
    if checking {
        start_check(core, id, root, plugins, cache, thumbs);
    }
    Ok(opened)
}

/// 画面を作り直したとき。画面に頼む区間集めは、前の画面に頼んだまま終わっていないことがあるので、頼み直す。
fn reopen(core: &Core, root: &Path) -> Option<Result<Opened, String>> {
    let cur = core.current();
    let (opened, library, plugins, thumbs) = {
        let g = cur.lock();
        let s = g.as_ref().filter(|s| s.lib.root() == root)?;
        let opened = s.lib.snapshot().map(|mut o| {
            o.problems = s.problems.clone();
            o.library = Some(s.library.clone());
            o.secret = vault::mounted(root);
            o
        });
        let library = s.library.id.clone();
        (opened, library, Arc::clone(&s.plugins), s.thumbs.clone())
    };
    let opened = opened.map(|mut o| {
        o.tabs = workspace::tabs(core, root, &library).unwrap_or_else(|e| {
            o.problems.push(e);
            None
        });
        o
    });
    if let Ok(o) = &opened
        && settings::auto_tag(core).unwrap_or(false)
    {
        content::collect(core, &plugins, &o.items, &thumbs);
    }
    Some(opened)
}

static CHECKING: AtomicUsize = AtomicUsize::new(0);

pub fn checking() -> bool {
    CHECKING.load(Ordering::Relaxed) > 0
}

/// 裏でライブラリを確かめ直す。確かめているあいだは checking が true になる。
fn start_check(
    core: &Core,
    id: u64,
    root: PathBuf,
    plugins: Arc<Registry>,
    cache: Arc<Cache>,
    thumbs: PathBuf,
) {
    CHECKING.fetch_add(1, Ordering::Relaxed);
    crate::news::work_changed();
    let core = core.clone();
    background::spawn(&library::WORK, move || {
        check(&core, id, &root, &plugins, &cache, &thumbs);
        CHECKING.fetch_sub(1, Ordering::Relaxed);
        crate::news::work_changed();
    });
}

/// 突き合わせは 1 つずつ行う。重なると、あいだに書いたものの印（touched）を先に終えたほうが持っていき、
/// あとのほうは書く前に読んだ中身を当ててしまう。
static CHECKS: Mutex<()> = Mutex::new(());

pub(crate) fn check(
    core: &Core,
    id: u64,
    root: &Path,
    plugins: &Arc<Registry>,
    cache: &Arc<Cache>,
    thumbs: &Path,
) {
    let _one = CHECKS.lock().unwrap_or_else(|e| e.into_inner());
    let cur = core.current();
    let begun = with_session(cur, |s| {
        if s.id == id {
            s.lib.begin_check();
        }
        Ok(s.id == id)
    });
    if begun != Ok(true) {
        return;
    }
    let since = std::time::SystemTime::now();
    let (fresh, mut scan) = match Library::scan(root, Arc::clone(plugins), Arc::clone(cache)) {
        Ok(r) => r,
        Err(e) => {
            log::warn!("ライブラリを確かめられない: {e}");
            return;
        }
    };
    // サムネイルは取り込んだときに作る。アプリの外で足された画像は、見つけた時点で取り込んだものとみなす
    let job = plan_thumbs(
        plugins,
        thumbs,
        cache,
        scan.items.iter_mut().map(|r| &mut r.item),
    );
    let all_found = job.2 && scan.problems.is_empty();
    let changes = {
        let mut g = cur.lock();
        match g.as_mut() {
            Some(s) if s.id == id => {
                let mut changes = match s.lib.apply(fresh, scan) {
                    Ok(changes) => changes,
                    Err(e) => {
                        log::warn!("ライブラリを確かめられない: {e}");
                        return;
                    }
                };
                for it in s.lib.sync_link_names(&changes.renamed) {
                    changes.items.retain(|x| x.id != it.id);
                    changes.items.push(it);
                }
                changes
            }
            _ => return,
        }
    };
    // 何もないのに送ると、画面がライブラリを作り直してしまう
    if !changes.is_empty() {
        core.emit("library-changed", &changes);
    }
    hooks::queue(core, HookEvent::Changed, &changes.changed_files);
    let items = settings::auto_tag(core)
        .unwrap_or(false)
        .then(|| {
            with_session(cur, |s| {
                (s.id == id)
                    .then(|| s.lib.snapshot().map(|o| o.items))
                    .transpose()
            })
        })
        .and_then(Result::ok)
        .flatten();
    if let Some(items) = items {
        content::collect(core, plugins, &items, thumbs);
    }
    spawn_thumbs(core, plugins, cache, thumbs, job, all_found, since);
    crate::plugin::inspect::plan(core);
}

pub fn inspect_drop(core: &Core, paths: Vec<PathBuf>) -> Result<import::DropInfo, String> {
    let cur = core.current();
    let root = with_session(cur, |s| Ok(s.lib.root().to_owned())).ok();
    Ok(import::inspect(&paths, root.as_deref()))
}

/// root のライブラリに取り込む。ファイルのコピーはロックの外で行い、ロックは置き場所を決めるときと、項目を覚えるときだけ取る。
pub fn import_paths(
    cur: &Current,
    root: &Path,
    paths: &[PathBuf],
    place: &Place,
    mv: bool,
) -> Result<import::Imported, String> {
    let found = import::gather(paths, root);
    let mut plan = with_session(cur, |s| {
        if s.lib.root() != root {
            return Err("取り込み中にライブラリが切り替わりました".into());
        }
        s.lib.plan_import(found, place)
    })?;
    let mut staged = import::stage(&mut plan, mv);
    let r = with_session(cur, |s| s.lib.finish_import(plan, &mut staged, mv));
    import::unstage(staged, mv);
    r
}

pub fn import_files(
    core: &Core,
    paths: Vec<PathBuf>,
    place: Place,
) -> Result<import::Imported, String> {
    let cur = core.current();
    let mv = settings::app_settings(core)?.import_mode == settings::ImportMode::Move;
    let mut out = import_paths(cur, &root_of(cur)?, &paths, &place, mv)?;
    let (thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut out.items);
    hooks::queue_items(core, HookEvent::Added, &out.items);
    if !jobs.is_empty() {
        let core = core.clone();
        background::spawn(&crate::thumb::WORK, move || {
            make_thumbs(&core, &plugins, &cache, jobs)
        });
    }
    Ok(out)
}

pub fn import_data(core: &Core, raw: Raw) -> Result<StoredItem, String> {
    let cur = core.current();
    let bytes = raw.body;
    let meta: (String, Place) = (raw.head)("meta")
        .map(serde_json::from_str)
        .ok_or("ファイル名が指定されていません")?
        .map_err(|e| format!("メタ情報の読み込みに失敗しました：{e}"))?;
    let (name, place) = meta;
    let (item, thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((
            s.lib.import_data(&name, bytes, &place)?,
            s.thumbs.clone(),
            Arc::clone(&s.plugins),
            s.lib.cache(),
        ))
    })?;
    let mut items = vec![item];
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    hooks::queue_items(core, HookEvent::Added, &items);
    if !jobs.is_empty() {
        let core = core.clone();
        background::spawn(&crate::thumb::WORK, move || {
            make_thumbs(&core, &plugins, &cache, jobs)
        });
    }
    items.pop().ok_or_else(|| "取り込みに失敗しました".into())
}

/// 画面で選んだフォルダを、開くライブラリにする。
pub fn choose_library(core: &Core, dir: &Path) -> Result<(), String> {
    if !dir.is_dir() {
        return Err(format!("{} はフォルダではありません", dir.display()));
    }
    settings::set_library(core, dir)
}

#[derive(Debug, Clone, Serialize)]
pub struct KnownLibrary {
    /// まだ開いていないなどで ID がないライブラリは None。ID がなければ外からは指定できない
    pub id: Option<String>,
    pub path: PathBuf,
    pub name: String,
    pub opened: f64,
    pub exists: bool,
    pub current: bool,
    /// 秘匿ライブラリ。CLI からは指定できない
    pub secret: bool,
    /// 秘匿ライブラリで、鍵を開いていない
    pub locked: bool,
}

pub fn libraries(core: &Core) -> Result<Vec<KnownLibrary>, String> {
    let current = current_library(core);
    Ok(settings::recent(core)?
        .into_iter()
        .map(|r| {
            let is_current = current.as_ref().is_some_and(|(root, _)| *root == r.path);
            let ident = match &current {
                Some((_, ident)) if is_current => Some(ident.clone()),
                _ => library::identity::read(&r.path),
            };
            let secret = seal::is_secret(&r.path);
            KnownLibrary {
                id: ident.as_ref().map(|i| i.id.clone()),
                name: ident.map_or_else(|| library::name_of(&r.path), |i| i.name),
                exists: r.path.is_dir(),
                current: is_current,
                opened: r.opened,
                secret,
                locked: secret && !vault::mounted(&r.path),
                path: r.path,
            }
        })
        .collect())
}

/// 開いているライブラリ。場所・ID と名前。
pub fn current_library(core: &Core) -> Option<(PathBuf, library::identity::Identity)> {
    let g = core.current().lock();
    g.as_ref()
        .map(|s| (s.lib.root().to_owned(), s.library.clone()))
}

/// 画面が読む、秘匿ライブラリの中のファイル。uri_path はパスを URL に入れたもの。開いていて解錠したライブラリの中だけを返す。
pub fn sealed_file(core: &Core, uri_path: &str) -> Option<PathBuf> {
    let path = PathBuf::from(crate::plugin::files::percent_decode(
        uri_path.trim_start_matches('/'),
    ));
    if path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return None;
    }
    let root = current_library(core)?.0;
    (path.starts_with(&root) && vault::mounted(&root)).then_some(path)
}

/// CLI や外部アプリが指定したライブラリ。ID か名前で探す。secret でなければ、秘匿ライブラリはないものとして扱う。
pub fn find_library(core: &Core, spec: &str, secret: bool) -> Result<KnownLibrary, String> {
    let spec = spec.trim();
    let all: Vec<KnownLibrary> = libraries(core)?
        .into_iter()
        .filter(|l| secret || !l.secret)
        .collect();
    let by_id: Vec<&KnownLibrary> = all
        .iter()
        .filter(|l| l.id.as_deref() == Some(spec))
        .collect();
    let hits = if by_id.is_empty() {
        all.iter()
            .filter(|l| l.id.is_some() && l.name == spec)
            .collect()
    } else {
        by_id
    };
    match hits.as_slice() {
        [one] => Ok((*one).clone()),
        [] => Err(format!("ライブラリ「{spec}」が見つかりません")),
        many => Err(format!(
            "「{spec}」に該当するライブラリが複数あります。ID で指定するか、名前を変更してください（{}）。",
            many.iter()
                .map(|l| l.path.display().to_string())
                .collect::<Vec<_>>()
                .join("、")
        )),
    }
}

/// 開いているライブラリの名前を変える。
pub fn rename_library(core: &Core, name: &str) -> Result<library::identity::Identity, String> {
    with_session(core.current(), |s| {
        let ident = library::identity::rename(s.lib.root(), name)?;
        s.library = ident.clone();
        Ok(ident)
    })
}

pub fn switch_library(core: &Core, path: PathBuf) -> Result<(), String> {
    if !path.is_dir() {
        return Err(format!("{} が見つかりません", path.display()));
    }
    settings::set_library(core, &path)
}

/// 履歴から消す。秘匿ライブラリなら、この PC に保存した鍵も消す。
pub fn forget_library(core: &Core, path: PathBuf) -> Result<(), String> {
    seal::forget(&path)?;
    settings::forget(core, &path)
}

/// 空のフォルダ dir に秘匿ライブラリを作り、開くライブラリにする。
pub fn create_secret_library(
    core: &Core,
    dir: &Path,
    name: &str,
    password: &str,
    keep: bool,
) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("名前を入力してください".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let root = library::canonical(dir)?;
    seal::create(&root, name, password, keep)?;
    settings::set_library(core, &root)
}

/// 開くライブラリが鍵のない秘匿ライブラリなら、その名前。
pub fn locked_library(core: &Core) -> Result<Option<String>, String> {
    let root = library::canonical(&library_root(core)?)?;
    if !seal::is_secret(&root) || vault::mounted(&root) {
        return Ok(None);
    }
    Ok(Some(
        seal::header(&root)?.map_or_else(|| library::name_of(&root), |h| h.name),
    ))
}

/// 開くライブラリの鍵を、パスワードで開く。keep なら鍵をこの PC に保存する。
pub fn unlock_library(core: &Core, password: &str, keep: bool) -> Result<(), String> {
    let root = library::canonical(&library_root(core)?)?;
    seal::unlock(&root, password, keep)
}

/// 書き終えた項目。external は、アプリの外で変わっていたため本文などを書かずに読み直したとき。
#[derive(Serialize)]
pub struct Saved {
    item: Option<StoredItem>,
    external: bool,
}

pub fn save_item(core: &Core, id: String, patch: ItemPatch) -> Result<Saved, String> {
    let cur = core.current();
    let read = with(cur, |l| {
        Ok(match l.save_item(&id, &patch)? {
            Some(item) => Saved {
                item: Some(item),
                external: true,
            },
            None => Saved {
                item: l.stored(&id)?,
                external: false,
            },
        })
    })?;
    if patch
        .tags
        .as_ref()
        .is_some_and(|d| !d.add.is_empty() || !d.remove.is_empty())
    {
        hooks::queue(core, HookEvent::Edited, std::slice::from_ref(&id));
    }
    if patch.url.is_some() {
        relinked(core, cur, &id)?;
    }
    Ok(read)
}

/// ショートカットのリンク先を変えたら、サムネイルを作り直して画面に知らせる。
pub fn relinked(core: &Core, cur: &Current, id: &str) -> Result<(), String> {
    let (item, thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((
            s.lib.stored(id)?,
            s.thumbs.clone(),
            Arc::clone(&s.plugins),
            s.lib.cache(),
        ))
    })?;
    let Some(item) = item.filter(|it| it.ext == library::shortcut::EXT) else {
        return Ok(());
    };
    let mut items = vec![item];
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    let changes = library::Changes {
        items,
        ..library::Changes::default()
    };
    core.emit("library-changed", &changes);
    if !jobs.is_empty() {
        let core = core.clone();
        let core = core.clone();
        background::spawn(&crate::thumb::WORK, move || {
            make_thumbs(&core, &plugins, &cache, jobs)
        });
    }
    Ok(())
}

pub fn move_item(core: &Core, id: String, place: Place) -> Result<StoredItem, String> {
    let cur = core.current();
    let (it, moved) = with(cur, |l| {
        let was = l.stored(&id)?.map(|it| it.folder);
        let it = l.move_item(&id, &place)?;
        let moved = was.is_none_or(|f| f != it.folder);
        Ok((it, moved))
    })?;
    if moved {
        hooks::queue(core, HookEvent::Edited, std::slice::from_ref(&id));
    }
    Ok(it)
}

pub fn rename_item(core: &Core, id: String, name: String) -> Result<StoredItem, String> {
    let cur = core.current();
    let (it, old, renamed) = with(cur, |l| {
        let old = l.stored(&id)?.map(|it| it.name).unwrap_or_default();
        let it = l.rename_item(&id, &name)?;
        let renamed = l.sync_link_names(&HashMap::from([(id.clone(), old.clone())]));
        Ok((it, old, renamed))
    })?;
    if !renamed.is_empty() {
        let changes = library::Changes {
            items: renamed,
            ..library::Changes::default()
        };
        core.emit("library-changed", &changes);
    }
    if old != it.name {
        hooks::queue(core, HookEvent::Edited, std::slice::from_ref(&id));
    }
    Ok(it)
}

/// ノートの本文をファイルから読む。
pub fn note_body(core: &Core, id: String) -> Result<String, String> {
    let cur = core.current();
    with(cur, |l| l.note_body(&id))
}

/// 画面で書き換えた本文を、最後に読んだ本文 base とファイルの本文に合わせて書く。
pub fn sync_note(core: &Core, id: String, base: String, body: String) -> Result<Synced, String> {
    let cur = core.current();
    let synced = with_session(cur, |s| {
        let r = s.lib.sync_note(&id, Some(&base), &body, Writer::Screen)?;
        if r.written {
            s.edited.insert(id.clone());
        }
        Ok(r)
    })?;
    if let Some(copy) = &synced.copy {
        let changes = library::Changes {
            items: vec![copy.clone()],
            ..library::Changes::default()
        };
        core.emit("library-changed", &changes);
    }
    Ok(synced)
}

/// 検索バーに書いた言葉と絞り込みで探す。
pub fn search_items(
    core: &Core,
    query: String,
    chips: Vec<search::Chip>,
) -> Result<Vec<search::Hit>, String> {
    let cur = core.current();
    let (index, cache, plugins) = with_session(cur, |s| {
        Ok((Arc::clone(&s.search), s.lib.cache(), Arc::clone(&s.plugins)))
    })?;
    search::search(&index, &cache, &plugins, &query, &chips)
}

/// 本文を書き換えたノートから画面が離れたとき。中身が変わったときのフックを呼ぶ。
pub fn note_left(core: &Core, id: String) {
    let _ = with_session(core.current(), |s| Ok(s.edited.remove(&id)));
    hooks::queue(core, HookEvent::Changed, &[id]);
}

/// 画面を閉じたときとアプリを終えるとき。本文を書き換えたまま離れていないノートの、中身が変わったときのフックを呼ぶ。
pub fn close_notes(core: &Core) {
    let ids: Vec<String> =
        with_session(core.current(), |s| Ok(s.edited.drain().collect())).unwrap_or_default();
    hooks::queue(core, HookEvent::Changed, &ids);
}

/// まとめて削除済みに移し、ids の順に結果を返す。
pub fn delete_items(core: &Core, ids: Vec<String>) -> Result<Vec<Deleted>, String> {
    let cur = core.current();
    let done = with(cur, |l| Ok(l.delete_items(&ids)))?;
    if done.iter().any(|d| matches!(d, Deleted::Moved { .. })) {
        core.emit("trash-changed", ());
    }
    Ok(done)
}

pub fn trash_list(core: &Core) -> Result<Vec<Trashed>, String> {
    trash::list(&root_of(core.current())?)
}

/// 削除済みから戻し、画面に知らせる。戻せなかったものがあれば、ほかを戻してから失敗にする。
pub fn restore_trashed(core: &Core, keys: Vec<String>) -> Result<Vec<StoredItem>, String> {
    let cur = core.current();
    let (mut items, problems, thumbs, plugins, cache) = with_session(cur, |s| {
        let (mut items, mut problems) = (Vec::new(), Vec::new());
        for k in &keys {
            match s.lib.restore(k) {
                Ok(it) => items.push(it),
                Err(e) => problems.push(e),
            }
        }
        Ok((
            items,
            problems,
            s.thumbs.clone(),
            Arc::clone(&s.plugins),
            s.lib.cache(),
        ))
    })?;
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    for it in &items {
        if let Err(e) = cache.set_shown_thumb(it) {
            log::warn!("{e}");
        }
    }
    if !items.is_empty() {
        let changes = library::Changes {
            items: items.clone(),
            ..library::Changes::default()
        };
        core.emit("library-changed", &changes);
    }
    core.emit("trash-changed", ());
    if !jobs.is_empty() {
        let core = core.clone();
        background::spawn(&crate::thumb::WORK, move || {
            make_thumbs(&core, &plugins, &cache, jobs)
        });
    }
    if problems.is_empty() {
        Ok(items)
    } else {
        Err(problems.join("\n"))
    }
}

/// 削除済みのものを OS のごみ箱へ移す。keys が None ならすべて移す。
pub fn purge_trashed(core: &Core, keys: Option<Vec<String>>) -> Result<(), String> {
    let purge = with(core.current(), |l| l.start_purge(keys.as_deref()))?;
    core.emit("trash-changed", ());
    let r = background::run(&trash::WORK, || purge.run());
    core.emit("trash-changed", ());
    r
}

pub fn save_state(core: &Core, state: LibraryState) -> Result<(), String> {
    let cur = core.current();
    with(cur, |l| l.save_state(&state))
}

pub fn tag_history(core: &Core) -> Result<Vec<String>, String> {
    let cur = core.current();
    with(cur, |l| l.tag_history())
}

pub fn save_tag_history(core: &Core, tags: Vec<String>) -> Result<(), String> {
    let cur = core.current();
    with(cur, |l| l.save_tag_history(&tags))
}

pub fn open_history(core: &Core) -> Result<Vec<String>, String> {
    let cur = core.current();
    with(cur, |l| l.open_history())
}

pub fn save_open_history(core: &Core, ids: Vec<String>) -> Result<(), String> {
    let cur = core.current();
    with(cur, |l| l.save_open_history(&ids))
}

pub fn save_tabs(core: &Core, tabs: serde_json::Map<String, Value>) -> Result<(), String> {
    let (root, library) = with_session(core.current(), |s| {
        Ok((s.lib.root().to_owned(), s.library.id.clone()))
    })?;
    workspace::save_tabs(core, &root, &library, &tabs)
}

pub fn create_note(core: &Core, name: String, place: Place) -> Result<StoredItem, String> {
    let cur = core.current();
    with(cur, |l| l.create_note(&name, &place))
}

/// 画面から作る印のないフォルダ。拡張フォルダはプラグインのスクリプトが作る。
pub fn create_folder(core: &Core, name: String, place: Place) -> Result<StoredFolder, String> {
    let cur = core.current();
    with(cur, |l| l.create_folder(&name, &place, None))
}

pub fn save_tag_cover(core: &Core, tag: String, cover: serde_json::Value) -> Result<(), String> {
    let cur = core.current();
    with(cur, |l| l.save_tag_cover(&tag, cover))
}

pub fn rename_tag(core: &Core, from: String, to: String, keep_from: bool) -> Result<(), String> {
    let cur = core.current();
    with(cur, |l| l.rename_tag(&from, &to, keep_from))
}

pub fn delete_tag_cover(core: &Core, tag: String) -> Result<(), String> {
    let cur = core.current();
    with(cur, |l| l.delete_tag_cover(&tag))
}

/// ファイルを動かしたあとで、ライブラリを突き合わせ直して画面に知らせる。
pub fn recheck(core: &Core) -> Result<(), String> {
    let cur = core.current();
    let (id, root, plugins, cache, thumbs) = with_session(cur, |s| {
        Ok((
            s.id,
            s.lib.root().to_owned(),
            Arc::clone(&s.plugins),
            s.lib.cache(),
            s.thumbs.clone(),
        ))
    })?;
    start_check(core, id, root, plugins, cache, thumbs);
    Ok(())
}

pub fn rename_folder(core: &Core, id: String, to: String) -> Result<(), String> {
    let cur = core.current();
    with(cur, |l| l.rename_folder(&id, &to))?;
    recheck(core)
}

pub fn delete_folder(core: &Core, id: String) -> Result<(), String> {
    let cur = core.current();
    let r = with(cur, |l| l.delete_folder(&id));
    recheck(core)?;
    r
}

pub fn relink_meta(core: &Core, meta: PathBuf, to: String) -> Result<(), String> {
    let cur = core.current();
    with(cur, |l| l.relink_meta(&meta, &to))?;
    recheck(core)
}

pub fn discard_meta(core: &Core, meta: PathBuf) -> Result<(), String> {
    let cur = core.current();
    with(cur, |l| l.discard_meta(&meta))?;
    recheck(core)
}
