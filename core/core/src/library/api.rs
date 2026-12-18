use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::Core;
use crate::ai::content;
use crate::archive;
use crate::background;
use crate::framed::Raw;
use crate::library::cache::{self, Cache};
use crate::library::merge::{Synced, Writer};
use crate::library::trash;
use crate::library::{self, ItemPatch, Library, Place, StoredFolder, StoredItem, import};
use crate::plugin::api::{dev_places, installed_dir, plugin_home};
use crate::plugin::{Registry, Runner};
use crate::search;
use crate::session::{Current, Session, cache_dir, next_session, root_of, with, with_session};
use crate::settings;
use crate::store::{self, seal, vault};
use crate::thumb;
use crate::thumb::api::{
    make_thumbs, plan_thumbs, spawn_thumbs, trashed_item, trashed_items,
};

/// 開いているライブラリのロック。ほかのアプリが同じライブラリを開いて、キャッシュやメタ情報を書き合わないようにする。
static LOCKED: Mutex<Vec<(PathBuf, std::fs::File)>> = Mutex::new(Vec::new());

/// root のロックを取る。もう取ってあれば None。
fn lock_library(root: &Path) -> Result<Option<std::fs::File>, String> {
    let held = LOCKED.lock().unwrap_or_else(|e| e.into_inner());
    if held.iter().any(|(r, _)| r == root) {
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
            "このライブラリ（{}）はほかのコアが開いています",
            root.display()
        )),
        Err(std::fs::TryLockError::Error(e)) => Err(format!("{}: {e}", path.display())),
    }
}

fn unlock_root(root: &Path) {
    LOCKED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|(r, _)| r != root);
}

/// 開く・閉じる・裏で開いたものを切り替えるあいだ持ち、1 つずつ行う。写しがないと読み終えるまで長くかかるので、
/// 一覧のようにすぐ返すものはこれを待たない。
static OPENING: Mutex<()> = Mutex::new(());

type Opening = std::sync::MutexGuard<'static, ()>;

fn opening() -> Opening {
    OPENING.lock().unwrap_or_else(|e| e.into_inner())
}

/// 開いている途中のライブラリ。
static LOADING: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn loading() -> std::sync::MutexGuard<'static, Vec<String>> {
    LOADING.lock().unwrap_or_else(|e| e.into_inner())
}

/// 開いているあいだ LOADING に入れておく。入れたときと外したときに、一覧が変わったと知らせる。
struct Loading {
    core: Core,
    id: String,
}

impl Loading {
    fn start(core: &Core, id: &str) -> Loading {
        loading().push(id.to_owned());
        let core = core.whole();
        core.emit(patchouli_proto::event::LIBRARIES_CHANGED, ());
        Loading {
            core,
            id: id.to_owned(),
        }
    }
}

impl Drop for Loading {
    fn drop(&mut self) {
        loading().retain(|l| *l != self.id);
        self.core
            .emit(patchouli_proto::event::LIBRARIES_CHANGED, ());
    }
}

/// root のライブラリを開く。core は開くライブラリの ID に絞ったもの。もう開いていれば何もしない。
/// full でなければ書き込みのためだけに開き、監視・サムネイル・AI・確かめ直しは始めない。
fn open_at(_: &Opening, core: &Core, root: &Path, full: bool) -> Result<(), String> {
    if core.current().lock().is_some() {
        return Ok(());
    }
    let secret = seal::is_secret(root);
    if secret && !vault::mounted(root) && !seal::unlock_remembered(root)? {
        let name = library::identity::read(root).map_or_else(|| library::name_of(root), |i| i.name);
        return Err(format!("秘匿ライブラリ「{name}」はロックされています"));
    }
    library::identity::check_format(root)?;
    let identity = library::identity::ensure(root)?;
    if Some(identity.id.as_str()) != core.library_id() {
        return Err(format!(
            "{} の ID が覚えているものと違います",
            root.display()
        ));
    }
    let lock = lock_library(root)?;
    let root = root.to_owned();
    let (plugins, plugin_problems) = Registry::open(
        &plugin_home(core),
        &installed_dir(core),
        dev_places(core).as_ref(),
    );
    let plugins = Arc::new(plugins);
    let cache_dir = cache_dir(core, &root);
    let cache_path = cache::path_for(&cache_dir, &root);
    cache::touch(&cache_path);
    let cache = Arc::new(Cache::open(&cache_path, &root));
    if full && !secret {
        let (dir, root) = (cache_dir.clone(), root.clone());
        background::spawn(core, &library::WORK, move || cache::sweep(&dir, &root));
    }
    let thumbs = thumb::dir_for(&cache_dir, &root);
    store::create_dir_all(&thumbs).map_err(|e| format!("{}: {e}", thumbs.display()))?;
    let archives = archive::dir_for(&cache_dir, &root);
    store::create_dir_all(&archives).map_err(|e| format!("{}: {e}", archives.display()))?;
    archive::forget(&archives);
    let (lib, mut opened, checking) =
        match Library::cached(&root, Arc::clone(&plugins), Arc::clone(&cache)) {
            Some((lib, opened)) => (lib, opened, true),
            None => {
                let since = std::time::SystemTime::now();
                let (lib, mut scan) =
                    Library::scan(&root, Arc::clone(&plugins), Arc::clone(&cache), true)?;
                let thumbs_job = plan_thumbs(
                    &plugins,
                    &thumbs,
                    &cache,
                    scan.items.iter_mut().map(|r| &mut r.item),
                );
                let all_found = thumbs_job.2 && scan.problems.is_empty();
                let opened = lib.opened(scan);
                if full {
                    spawn_thumbs(
                        core, &plugins, &cache, &thumbs, thumbs_job, all_found, since,
                    );
                }
                (lib, opened, false)
            }
        };
    opened.problems.extend(plugin_problems);
    for p in &opened.problems {
        log::warn!("{p}");
    }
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
        rules: Default::default(),
        // 秘匿ライブラリは、置き場所の名前が暗号化してあるので見張らない
        watch: if secret || !full {
            None
        } else {
            library::watch::start(core, id, &root)
        },
    };
    *core.current().lock() = Some(session);
    if let Some(file) = lock {
        LOCKED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((root.clone(), file));
    }
    if !full {
        return Ok(());
    }
    // キャッシュから開いたときは、確かめ終えてから作る
    if !checking && settings::auto_tag(core).unwrap_or(false) {
        content::collect(core, &plugins, &opened.items, &thumbs);
    }
    if checking {
        start_check(core, id, root, plugins, cache, thumbs);
    } else {
        crate::plugin::inspect::plan(core);
        measure(core);
    }
    Ok(())
}

/// 確かめ直しているライブラリの ID。同じライブラリを重ねて確かめていれば、その数だけ入れる。
static CHECKING: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn checks() -> std::sync::MutexGuard<'static, Vec<String>> {
    CHECKING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// core のライブラリを確かめ直しているか。ライブラリに絞っていなければ、いずれかのライブラリを。
pub fn checking(core: &Core) -> bool {
    checks()
        .iter()
        .any(|l| core.library_id().is_none_or(|id| id == l))
}

/// 項目の数とフォルダの大きさを裏で数え、覚えているライブラリの一覧に書く。core は 1 つのライブラリに絞ったもの。
fn measure(core: &Core) {
    let Some(id) = core.library_id().map(str::to_owned) else {
        return;
    };
    let Ok((root, cache)) = with_session(core.current(), |s| {
        Ok((s.lib.root().to_owned(), s.lib.cache()))
    }) else {
        return;
    };
    let whole = core.whole();
    background::spawn(core, &library::WORK, move || {
        let count = cache.count().inspect_err(|e| log::warn!("{e}")).ok();
        let size = library::folder::stamp(&root).1;
        let r = settings::update_libraries(&whole, |list| {
            if let Some(k) = list.iter_mut().find(|k| k.id == id) {
                k.count = count;
                k.size = Some(size);
            }
        });
        match r {
            Ok(()) => whole.emit(patchouli_proto::event::LIBRARIES_CHANGED, ()),
            Err(e) => log::warn!("{e}"),
        }
    });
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
    let library = core.library_id().unwrap_or_default().to_owned();
    checks().push(library.clone());
    crate::news::work_changed();
    let at = core.clone();
    background::spawn(core, &library::WORK, move || {
        check(&at, id, &root, &plugins, &cache, &thumbs);
        measure(&at);
        let mut c = checks();
        if let Some(i) = c.iter().position(|l| *l == library) {
            c.remove(i);
        }
        drop(c);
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
    let (fresh, mut scan) = match Library::scan(root, Arc::clone(plugins), Arc::clone(cache), false)
    {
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
        core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
    }
    if changes.trash {
        core.emit(patchouli_proto::event::TRASH_CHANGED, ());
    }
    crate::notes::refresh(core, &changes.changed_files);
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
    core: &Core,
    cur: &Current,
    root: &Path,
    paths: &[PathBuf],
    place: &Place,
) -> Result<import::Imported, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let task = crate::work::begin(core, crate::work::Kind::Import, 0, Some(Arc::clone(&stop)));
    let found = import::gather(paths, root);
    let r = import_found(cur, root, found, place, &task, &stop);
    match &r {
        Ok(out) => {
            for e in &out.failed {
                task.fail(None, e);
            }
        }
        Err(e) => task.fail(None, e),
    }
    r
}

fn import_found(
    cur: &Current,
    root: &Path,
    found: import::Gathered,
    place: &Place,
    task: &crate::work::Task,
    stop: &AtomicBool,
) -> Result<import::Imported, String> {
    let mut plan = with_session(cur, |s| {
        if s.lib.root() != root {
            return Err("取り込み中にライブラリが切り替わりました".into());
        }
        s.lib.plan_import(found, place)
    })?;
    let mut staged = import::stage(&mut plan, task, stop);
    if !task.settle() {
        import::unstage(staged);
        return with_session(cur, |s| s.lib.undo_import(plan));
    }
    let r = with_session(cur, |s| s.lib.finish_import(plan, &mut staged));
    import::unstage(staged);
    r
}

pub fn import_files(
    core: &Core,
    paths: Vec<PathBuf>,
    place: Place,
) -> Result<import::Imported, String> {
    let cur = core.current();
    let mut out = import_paths(core, cur, &root_of(cur)?, &paths, &place)?;
    let (thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut out.items);
    if !jobs.is_empty() {
        make_thumbs(core, &plugins, &cache, jobs);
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
    if !jobs.is_empty() {
        make_thumbs(core, &plugins, &cache, jobs);
    }
    items.pop().ok_or_else(|| "取り込みに失敗しました".into())
}

/// コアが覚えているライブラリ。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownLibrary {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    /// 場所にフォルダがある
    pub exists: bool,
    pub secret: bool,
    pub open: bool,
    /// 開いている途中
    pub opening: bool,
    /// 秘匿ライブラリで、鍵を開いておらず、この PC にも覚えていない
    pub locked: bool,
    pub last_opened: f64,
    /// 最後に数えた項目の数と、フォルダの大きさ（バイト）。まだ数えていなければ None
    pub count: Option<usize>,
    pub size: Option<u64>,
}

/// 秘匿ライブラリの ID。口の許可を調べるときにコアを通さずに引けるよう、一覧を作るたびに書き直す。
static SECRET: RwLock<Vec<String>> = RwLock::new(Vec::new());

pub fn is_secret(id: &str) -> bool {
    SECRET
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|s| s == id)
}

fn known_of(core: &Core, k: &settings::KnownEntry) -> KnownLibrary {
    let at = core.opened(&k.id);
    let secret = seal::is_secret(&k.path);
    let open_name = at
        .as_ref()
        .and_then(|at| with_session(at.current(), |s| Ok(s.library.name.clone())).ok());
    let name = open_name.unwrap_or_else(|| {
        library::identity::read(&k.path).map_or_else(|| library::name_of(&k.path), |i| i.name)
    });
    let open = at.is_some() && !background_held().iter().any(|(l, _)| *l == k.id);
    KnownLibrary {
        id: k.id.clone(),
        name,
        exists: k.path.is_dir(),
        secret,
        open,
        opening: !open && loading().contains(&k.id),
        locked: secret && seal::locked(&k.path),
        last_opened: k.opened,
        count: k.count,
        size: k.size,
        path: k.path.clone(),
    }
}

/// 覚えているライブラリ。最後に開いた順。
pub fn known(core: &Core) -> Result<Vec<KnownLibrary>, String> {
    let list: Vec<KnownLibrary> = settings::libraries(core)?
        .iter()
        .map(|k| known_of(core, k))
        .collect();
    *SECRET.write().unwrap_or_else(|e| e.into_inner()) = list
        .iter()
        .filter(|l| l.secret)
        .map(|l| l.id.clone())
        .collect();
    Ok(list)
}

pub fn library_path(core: &Core, id: &str) -> Result<PathBuf, String> {
    settings::libraries(core)?
        .into_iter()
        .find(|k| k.id == id)
        .map(|k| k.path)
        .ok_or_else(|| format!("ID「{id}」のライブラリが見つかりません"))
}

pub fn is_open(core: &Core, id: &str) -> bool {
    core.opened(id).is_some()
}

pub fn is_locked(core: &Core, id: &str) -> bool {
    library_path(core, id).is_ok_and(|p| seal::locked(&p))
}

/// 覚えているものに足す。同じ ID のものがあれば場所を書き換える。
fn remember(core: &Core, root: &Path) -> Result<KnownLibrary, String> {
    let ident = library::identity::ensure(root)?;
    settings::update_libraries(core, |list| {
        match list.iter_mut().find(|k| k.id == ident.id) {
            Some(k) => k.path = root.to_owned(),
            None => list.push(settings::KnownEntry {
                id: ident.id.clone(),
                path: root.to_owned(),
                opened: 0.0,
                open: false,
                count: None,
                size: None,
            }),
        }
    })?;
    let list = known(core)?;
    list.into_iter()
        .find(|l| l.id == ident.id)
        .ok_or_else(|| "ライブラリを覚えられません".into())
}

/// ライブラリのフォルダを覚える。開くのは open_library。
pub fn add_library(core: &Core, dir: &Path) -> Result<KnownLibrary, String> {
    if !dir.is_dir() {
        return Err(format!("{} はフォルダではありません", dir.display()));
    }
    let root = library::canonical(dir)?;
    if !seal::is_secret(&root) && !root.join(library::STATE_DIR).is_dir() {
        return Err(format!(
            "{} はライブラリではありません。新しく作るときは「作成」を使用してください",
            root.display()
        ));
    }
    remember(core, &root)
}

/// 空のフォルダ dir にライブラリを作って覚える。
pub fn create_library(core: &Core, dir: &Path, name: &str) -> Result<KnownLibrary, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("名前を入力してください".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let root = library::canonical(dir)?;
    if std::fs::read_dir(&root).map_or(true, |mut rd| rd.next().is_some()) {
        return Err(format!("{} は空のフォルダではありません", root.display()));
    }
    library::identity::create(&root, name)?;
    remember(core, &root)
}

/// 空のフォルダ dir に秘匿ライブラリを作って覚える。
pub fn create_secret_library(
    core: &Core,
    dir: &Path,
    name: &str,
    password: &str,
    keep: bool,
) -> Result<KnownLibrary, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("名前を入力してください".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let root = library::canonical(dir)?;
    seal::create(&root, name, password, keep)?;
    remember(core, &root)
}

pub fn rename_library(
    core: &Core,
    id: &str,
    name: &str,
) -> Result<library::identity::Identity, String> {
    if let Some(at) = core.opened(id) {
        return with_session(at.current(), |s| {
            let ident = library::identity::rename(s.lib.root(), name)?;
            s.library = ident.clone();
            Ok(ident)
        });
    }
    library::identity::rename(&library_path(core, id)?, name)
}

/// 覚えているものから外す。秘匿ライブラリなら、この PC に保存した鍵も消す。
pub fn forget_library(core: &Core, id: &str) -> Result<(), String> {
    let path = library_path(core, id)?;
    if is_open(core, id) {
        close_library(core, id)?;
    }
    seal::forget(&path)?;
    settings::update_libraries(core, |list| list.retain(|k| k.id != id))?;
    known(core).map(drop)
}

/// 秘匿ライブラリの鍵を、パスワードで開く。keep なら鍵をこの PC に保存する。
pub fn unlock_library(core: &Core, id: &str, password: &str, keep: bool) -> Result<(), String> {
    seal::unlock(&library_path(core, id)?, password, keep)
}

/// 書き込みのためだけに裏で開いているライブラリと、それを使っている操作の数。0 は開いている途中か閉じている途中。
/// 足したり消したりするのは OPENING を持っているときだけ。一覧が待たないよう、ここは短いあいだしか持たない。
static BACKGROUND: Mutex<Vec<(String, usize)>> = Mutex::new(Vec::new());

fn background_held() -> std::sync::MutexGuard<'static, Vec<(String, usize)>> {
    BACKGROUND.lock().unwrap_or_else(|e| e.into_inner())
}

/// 操作のあいだ、ライブラリを開いておく。手放したとき、裏で開いたものを使う操作がなくなれば閉じる。
pub struct Hold {
    core: Core,
    id: Option<String>,
}

impl Drop for Hold {
    fn drop(&mut self) {
        let Some(id) = self.id.take() else {
            return;
        };
        let last = |held: &mut Vec<(String, usize)>| match held.iter_mut().find(|(l, _)| *l == id) {
            Some((_, n)) if *n > 1 => {
                *n -= 1;
                false
            }
            Some(_) => true,
            None => false,
        };
        if !last(&mut background_held()) {
            return;
        }
        let _opening = opening();
        {
            let mut held = background_held();
            if !last(&mut held) {
                return;
            }
            // 閉じ終えるまで 0 のまま残し、そのあいだに来た操作が閉じかけのものを使わないようにする
            if let Some((_, n)) = held.iter_mut().find(|(l, _)| *l == id) {
                *n = 0;
            }
        }
        if let Some(at) = self.core.opened(&id) {
            let root = root_of(at.current());
            crate::notes::flush(&at);
            if !crate::session::close(&at, CLOSE_WAIT) {
                log::warn!("裏で開いたライブラリの処理が終わらないまま閉じた");
            }
            if let Ok(root) = root {
                unlock_root(&root);
            }
            crate::priority::close(&id);
        }
        background_held().retain(|(l, _)| *l != id);
    }
}

/// 開いていなければ、書き込みのためだけに裏で開く。開いていたことは覚えない。
pub fn hold(core: &Core, id: &str) -> Result<Hold, String> {
    if let Some(h) = hold_opened(core, id) {
        return Ok(h);
    }
    let t = opening();
    if let Some(h) = hold_opened(core, id) {
        return Ok(h);
    }
    let root = library::canonical(&library_path(core, id)?)?;
    background_held().push((id.to_owned(), 0));
    let opened = open_at(&t, &core.at(id), &root, false);
    let mut held = background_held();
    if let Some(i) = held.iter().position(|(l, _)| l == id) {
        match opened {
            Ok(()) => held[i].1 = 1,
            Err(_) => {
                held.remove(i);
            }
        }
    }
    opened?;
    Ok(Hold {
        core: core.clone(),
        id: Some(id.to_owned()),
    })
}

/// もう開いていれば、そのまま使う。開いている途中か閉じている途中なら None を返し、OPENING を待たせる。
fn hold_opened(core: &Core, id: &str) -> Option<Hold> {
    let mut held = background_held();
    let background = match held.iter_mut().find(|(l, _)| l == id) {
        Some((_, n)) if *n > 0 => {
            *n += 1;
            true
        }
        Some(_) => return None,
        None if core.opened(id).is_some() => false,
        None => return None,
    };
    Some(Hold {
        core: core.clone(),
        id: background.then(|| id.to_owned()),
    })
}

/// 裏で開いていたライブラリで、監視と確かめ直しを始める。サムネイルなどは確かめ直したあとに作る。
fn start_full(core: &Core) -> Result<(), String> {
    let cur = core.current();
    let (id, root) = with_session(cur, |s| Ok((s.id, s.lib.root().to_owned())))?;
    if !seal::is_secret(&root) {
        let (dir, r) = (cache_dir(core, &root), root.clone());
        background::spawn(core, &library::WORK, move || cache::sweep(&dir, &r));
        let watch = library::watch::start(core, id, &root);
        with_session(cur, |s| {
            s.watch = watch;
            Ok(())
        })?;
    }
    recheck(core)
}

/// 覚えているライブラリを開く。もう開いていれば何もしない。
pub fn open_library(core: &Core, id: &str) -> Result<(), String> {
    let root = library::canonical(&library_path(core, id)?)?;
    let at = core.at(id);
    let t = opening();
    let background = {
        let mut held = background_held();
        let i = held.iter().position(|(l, _)| l == id);
        i.map(|i| held.remove(i)).is_some()
    };
    if background {
        start_full(&at)?;
    } else {
        let _loading = Loading::start(core, id);
        open_at(&t, &at, &root, true)?;
    }
    drop(t);
    let opened = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64);
    settings::update_libraries(core, |list| {
        if let Some(k) = list.iter_mut().find(|k| k.id == id) {
            k.open = true;
            k.opened = opened;
        }
    })?;
    known(core).map(drop)
}

/// 閉じるときに裏の処理を待つ長さ。
const CLOSE_WAIT: Duration = Duration::from_secs(10);

/// 開いているライブラリを閉じる。秘匿ライブラリは鍵も手放す。
pub fn close_library(core: &Core, id: &str) -> Result<(), String> {
    let Some(at) = core.opened(id) else {
        return Ok(());
    };
    let root = root_of(at.current())?;
    crate::notes::flush(&at);
    if !crate::session::close(&at, CLOSE_WAIT) {
        return Err("実行中の処理が完了しないため、ライブラリを閉じられませんでした".into());
    }
    if vault::mounted(&root) {
        seal::lock(&root);
    }
    unlock_root(&root);
    crate::priority::close(id);
    settings::update_libraries(core, |list| {
        if let Some(k) = list.iter_mut().find(|k| k.id == id) {
            k.open = false;
        }
    })
}

/// 開いているライブラリの ID・名前・数。
pub fn info(core: &Core, id: &str) -> Result<Value, String> {
    let at = core
        .opened(id)
        .ok_or_else(|| format!("ID「{id}」のライブラリは開かれていません"))?;
    crate::ops::library_info(&at)
}

/// 口が中身を読む項目の部分。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Content {
    File,
    Thumb,
    StandardThumb,
}

/// 項目 id の kind の場所。サムネイルがまだなければ None。
pub fn content_path(
    core: &Core,
    lib: &str,
    id: &str,
    kind: Content,
) -> Result<Option<PathBuf>, String> {
    let at = core
        .opened(lib)
        .ok_or_else(|| format!("ID「{lib}」のライブラリは開かれていません"))?;
    if matches!(kind, Content::File) {
        return with_session(at.current(), |s| Ok(Some(s.lib.file(id)?.0.to_owned())));
    }
    let (stored, thumbs, plugins, cache) = with_session(at.current(), |s| {
        Ok((
            s.lib.stored(id)?,
            s.thumbs.clone(),
            Arc::clone(&s.plugins),
            s.lib.cache(),
        ))
    })?;
    let item = match stored {
        Some(it) => Some(it),
        None => trashed_item(&plugins, &thumbs, &cache, id)?,
    };
    Ok(item.and_then(|it| match kind {
        Content::StandardThumb => it.standard_thumb,
        _ => it.thumb,
    }))
}

/// アーカイブ id の中の path のサムネイルの場所。
pub fn entry_thumb_path(
    core: &Core,
    lib: &str,
    id: &str,
    path: &str,
) -> Result<Option<PathBuf>, String> {
    let at = core
        .opened(lib)
        .ok_or_else(|| format!("ID「{lib}」のライブラリは開かれていません"))?;
    crate::archive::api::entry_thumb(&at, id, path)
}

/// 前に終えたときに開いていたライブラリを開き直す。鍵のない秘匿ライブラリは開かない。
pub fn reopen_remembered(core: &Core) {
    #[cfg(debug_assertions)]
    if settings::libraries(core).is_ok_and(|l| l.is_empty())
        || std::env::var_os("PATCHOULI_LIBRARY").is_some()
    {
        let dir = crate::session::dev_path("PATCHOULI_LIBRARY", "dev-library");
        match add_library(core, &dir) {
            Ok(l) => {
                let _ = settings::update_libraries(core, |list| {
                    if let Some(k) = list.iter_mut().find(|k| k.id == l.id) {
                        k.open = true;
                    }
                });
            }
            Err(e) => log::warn!("開発用のライブラリを覚えられない: {e}"),
        }
    }
    let list = match known(core) {
        Ok(l) => l,
        Err(e) => {
            log::warn!("覚えているライブラリを読めない: {e}");
            return;
        }
    };
    let remembered: Vec<String> = settings::libraries(core)
        .unwrap_or_default()
        .into_iter()
        .filter(|k| k.open)
        .map(|k| k.id)
        .collect();
    for l in list.iter().filter(|l| remembered.contains(&l.id)) {
        if !l.exists || l.locked {
            continue;
        }
        if let Err(e) = open_library(core, &l.id) {
            log::warn!("ライブラリ「{}」を開けない: {e}", l.name);
        }
    }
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
    core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
    if !jobs.is_empty() {
        make_thumbs(core, &plugins, &cache, jobs);
    }
    Ok(())
}

pub fn move_item(core: &Core, id: String, place: Place) -> Result<StoredItem, String> {
    let cur = core.current();
    with(cur, |l| l.move_item(&id, &place))
}

pub fn rename_item(core: &Core, id: String, name: String) -> Result<StoredItem, String> {
    let cur = core.current();
    let (it, renamed) = with(cur, |l| {
        let old = l.stored(&id)?.map(|it| it.name).unwrap_or_default();
        let it = l.rename_item(&id, &name)?;
        let renamed = l.sync_link_names(&HashMap::from([(id.clone(), old)]));
        Ok((it, renamed))
    })?;
    if !renamed.is_empty() {
        let changes = library::Changes {
            items: renamed,
            ..library::Changes::default()
        };
        core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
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
        s.lib.sync_note(&id, Some(&base), &body, Writer::Screen)
    })?;
    if let Some(copy) = &synced.copy {
        let changes = library::Changes {
            items: vec![copy.clone()],
            ..library::Changes::default()
        };
        core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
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

/// まとめて削除済みにし、画面に 1 回で知らせる。1 件ずつ知らせると、画面がそのたびに並べ直す。
/// 削除できなかったものがあれば、ほかを削除してから失敗にする。
pub fn delete_items(core: &Core, ids: &[String]) -> Result<(), String> {
    let (removed, problems) = with(core.current(), |l| Ok(l.delete_items(ids)))?;
    if !removed.is_empty() {
        let changes = library::Changes {
            removed,
            ..library::Changes::default()
        };
        core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
        core.emit(patchouli_proto::event::TRASH_CHANGED, ());
    }
    if problems.is_empty() {
        Ok(())
    } else {
        Err(problems.join("\n"))
    }
}

/// 削除済みを、削除した日時の新しい順に口へ出す形で返す。query があれば、検索バーと同じ当たりで絞る。
pub fn trash_list(core: &Core, query: &str) -> Result<Vec<Value>, String> {
    let (index, cache, plugins, thumbs) = with_session(core.current(), |s| {
        Ok((
            Arc::clone(&s.search),
            s.lib.cache(),
            Arc::clone(&s.plugins),
            s.thumbs.clone(),
        ))
    })?;
    let mut list = trash::list(&cache)?;
    if !query.trim().is_empty() {
        let hits = search::search_trash(&index, &cache, &plugins, query, &list)?;
        list.retain(|t| hits.contains(&t.id));
    }
    let shown: HashMap<String, StoredItem> = match trashed_items(&plugins, &thumbs, &cache, &list)
    {
        Ok((items, _)) => items.into_iter().map(|it| (it.id.clone(), it)).collect(),
        Err(e) => {
            log::warn!("{e}");
            HashMap::new()
        }
    };
    Ok(list.iter().map(|t| t.outgoing(shown.get(&t.id))).collect())
}

/// 削除済みから戻し、画面に知らせる。戻せなかったものがあれば、ほかを戻してから失敗にする。
/// フォルダを戻したときは、中を突き合わせで読む。
pub fn restore_trashed(core: &Core, ids: Vec<String>) -> Result<Vec<StoredItem>, String> {
    let cur = core.current();
    let (mut items, folders, problems, thumbs, plugins, cache) = with_session(cur, |s| {
        let (mut items, mut folders, mut problems) = (Vec::new(), false, Vec::new());
        for id in &ids {
            match s.lib.restore(id) {
                Ok(Some(it)) => items.push(it),
                Ok(None) => folders = true,
                Err(e) => problems.push(e),
            }
        }
        Ok((
            items,
            folders,
            problems,
            s.thumbs.clone(),
            Arc::clone(&s.plugins),
            s.lib.cache(),
        ))
    })?;
    if folders {
        recheck(core)?;
    }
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
        core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
    }
    core.emit(patchouli_proto::event::TRASH_CHANGED, ());
    if !jobs.is_empty() {
        make_thumbs(core, &plugins, &cache, jobs);
    }
    if problems.is_empty() {
        Ok(items)
    } else {
        Err(problems.join("\n"))
    }
}

/// 削除済みのものを OS のごみ箱へ移す。ids が None ならすべて移す。移せなかったものは突き合わせで一覧に戻す。
pub fn purge_trashed(core: &Core, ids: Option<Vec<String>>) -> Result<(), String> {
    let purge = with(core.current(), |l| l.start_purge(ids.as_deref()))?;
    core.emit(patchouli_proto::event::TRASH_CHANGED, ());
    let stop = Arc::new(AtomicBool::new(false));
    let task = crate::work::begin(
        core,
        crate::work::Kind::Trash,
        purge.count(),
        Some(Arc::clone(&stop)),
    );
    let r = background::run(core, &trash::WORK, || purge.run(&task, &stop));
    drop(purge);
    drop(task);
    if r.is_err() || stop.load(Ordering::Relaxed) {
        recheck(core)?;
    }
    r
}

pub fn create_note(core: &Core, name: String, place: Place) -> Result<StoredItem, String> {
    let cur = core.current();
    with(cur, |l| l.create_note(&name, &place))
}

/// 画面から作るフォルダ。
pub fn create_folder(core: &Core, name: String, place: Place) -> Result<StoredFolder, String> {
    let cur = core.current();
    with(cur, |l| l.create_folder(&name, &place))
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
