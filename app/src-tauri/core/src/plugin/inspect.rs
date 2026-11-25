//! inspect。素材をプラグインの inspect に渡し、結果をライブラリの写しに残す。
//! 写しにないものと、ファイルかプラグインが変わったものを、裏で 1 つずつ作り直す。

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use serde::Serialize;

use crate::Core;
use crate::library::cache::{Cache, Row};
use crate::library::mtime_of;
use crate::plugin::{Inspected, Registry, Row as Detail, Runner};
use crate::session::with_session;

struct Task {
    session: u64,
    id: String,
    path: PathBuf,
    ext: String,
    plugin: String,
}

static QUEUE: Mutex<VecDeque<Task>> = Mutex::new(VecDeque::new());
/// いま渡しているものの ID。
static RUNNING: Mutex<Option<String>> = Mutex::new(None);
static WORKING: AtomicBool = AtomicBool::new(false);
static STOP: LazyLock<Arc<AtomicBool>> = LazyLock::new(|| Arc::new(AtomicBool::new(false)));

/// 写しに添える印。プラグインの印と、ファイルの更新日時をつなぐ。
fn sig_of(reg: &Registry, i: usize, file: f64) -> String {
    format!("{}|{file}", reg.inspect_sig(i))
}

/// 開いているライブラリのうち、inspect の結果がないか古いものを待ち行列に入れる。
pub fn plan(core: &Core) {
    plan_rows(core, |c| Ok(c.rows()?.into_values().collect()));
}

/// ids の素材のうち、inspect の結果がないか古いものを待ち行列に入れる。
pub fn plan_ids(core: &Core, ids: &[String]) {
    if !ids.is_empty() {
        plan_rows(core, |c| c.rows_by_id(ids));
    }
}

fn plan_rows(core: &Core, rows: impl FnOnce(&Cache) -> Result<Vec<Row>, String>) {
    let Ok((session, reg, cache)) = with_session(core.current(), |s| {
        Ok((s.id, Arc::clone(&s.plugins), s.lib.cache()))
    }) else {
        return;
    };
    if reg.inspect_names().is_empty() {
        return;
    }
    let found = rows(&cache).and_then(|rows| Ok((rows, cache.inspection_sigs()?)));
    let (rows, sigs) = match found {
        Ok(x) => x,
        Err(e) => {
            log::warn!("inspect するものを決められない: {e}");
            return;
        }
    };
    let mut tasks = Vec::new();
    for r in rows.into_iter().filter(|r| !r.item.note) {
        for i in reg.inspectors(&r.item.ext) {
            let plugin = reg.plugin_id(i).to_owned();
            let sig = sig_of(&reg, i, r.sig.file());
            if sigs.get(&(r.item.file.clone(), plugin.clone())) != Some(&sig) {
                tasks.push(Task {
                    session,
                    id: r.item.id.clone(),
                    path: r.item.file.clone(),
                    ext: r.item.ext.clone(),
                    plugin,
                });
            }
        }
    }
    if tasks.is_empty() {
        return;
    }
    STOP.store(false, Ordering::Relaxed);
    if let Ok(mut q) = QUEUE.lock() {
        for t in tasks {
            if !q.iter().any(|x| x.id == t.id && x.plugin == t.plugin) {
                q.push_back(t);
            }
        }
    }
    if !WORKING.swap(true, Ordering::AcqRel) {
        let core = core.clone();
        std::thread::spawn(move || work(&core));
    }
}

/// 待っているものと、いま渡しているものの ID。
pub fn pending() -> Vec<String> {
    let mut out: Vec<String> = RUNNING
        .lock()
        .ok()
        .and_then(|r| r.clone())
        .into_iter()
        .collect();
    if let Ok(q) = QUEUE.lock() {
        for t in q.iter() {
            if !out.contains(&t.id) {
                out.push(t.id.clone());
            }
        }
    }
    out
}

/// 待っているものを捨て、動いている inspect を止める。
pub fn stop() {
    if let Ok(mut q) = QUEUE.lock() {
        q.clear();
    }
    STOP.store(true, Ordering::Relaxed);
}

fn work(core: &Core) {
    let mut runner: Option<Runner> = None;
    loop {
        let task = QUEUE.lock().ok().and_then(|mut q| q.pop_front());
        let Some(task) = task else {
            WORKING.store(false, Ordering::Release);
            let more = QUEUE.lock().is_ok_and(|q| !q.is_empty());
            if more && !WORKING.swap(true, Ordering::AcqRel) {
                continue;
            }
            return;
        };
        if let Ok(mut r) = RUNNING.lock() {
            *r = Some(task.id.clone());
        }
        run(core, &mut runner, &task);
        if let Ok(mut r) = RUNNING.lock() {
            *r = None;
        }
    }
}

fn run(core: &Core, runner: &mut Option<Runner>, task: &Task) {
    let Ok(Some((reg, cache))) = with_session(core.current(), |s| {
        Ok((s.id == task.session).then(|| (Arc::clone(&s.plugins), s.lib.cache())))
    }) else {
        return;
    };
    let Ok(i) = reg.index_of(&task.plugin) else {
        return;
    };
    if !reg.inspectors(&task.ext).contains(&i) {
        return;
    }
    let r = match runner {
        Some(r) if Arc::ptr_eq(r.registry(), &reg) => r,
        _ => {
            let mut r = Runner::new(Arc::clone(&reg));
            r.set_stop(Arc::clone(&STOP));
            runner.insert(r)
        }
    };
    if let Err(e) = inspect_one(r, &cache, i, &task.ext, &task.path)
        && !STOP.load(Ordering::Relaxed)
    {
        log::warn!(
            "inspect に失敗した（{}・{}）: {e}",
            reg.plugin_name(i),
            task.path.display()
        );
    }
}

/// plugins の i 番目の inspect に渡し、結果を写しに残す。
fn inspect_one(
    r: &mut Runner,
    cache: &Cache,
    i: usize,
    ext: &str,
    path: &Path,
) -> Result<Option<Inspected>, String> {
    let sig = sig_of(r.registry(), i, mtime_of(path));
    let out = r.inspect(i, ext, path)?;
    let json = serde_json::to_string(&out).map_err(|e| e.to_string())?;
    let text = out.as_ref().and_then(|x| x.text.as_deref());
    cache.put_inspection(path, r.registry().plugin_id(i), &sig, &json, text)?;
    Ok(out)
}

/// 詳細欄に出す節 1 つ。
#[derive(Serialize)]
pub struct Section {
    pub plugin: String,
    pub name: String,
    pub rows: Vec<Detail>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

/// 素材の詳細欄に出す節。写しにあればそれを使い、なければその場で作って残す。
pub fn sections(
    r: &mut Runner,
    cache: &Cache,
    ext: &str,
    path: &Path,
) -> Result<Vec<Section>, String> {
    let reg = Arc::clone(r.registry());
    let saved = cache.inspections(path)?;
    let file = mtime_of(path);
    let mut out = Vec::new();
    for i in reg.inspectors(ext) {
        let plugin = reg.plugin_id(i);
        let sig = sig_of(&reg, i, file);
        let kept = saved
            .iter()
            .find(|x| x.plugin == plugin && x.sig == sig)
            .and_then(|x| serde_json::from_str::<Option<Inspected>>(&x.json).ok());
        let got = match kept {
            Some(x) => x,
            None => match inspect_one(r, cache, i, ext, path) {
                Ok(x) => x,
                Err(e) => {
                    log::warn!(
                        "inspect に失敗した（{}・{}）: {e}",
                        reg.plugin_name(i),
                        path.display()
                    );
                    continue;
                }
            },
        };
        if let Some(x) = got {
            out.push(Section {
                plugin: plugin.to_owned(),
                name: reg.plugin_name(i).to_owned(),
                rows: x.rows,
                data: x.data,
            });
        }
    }
    Ok(out)
}
