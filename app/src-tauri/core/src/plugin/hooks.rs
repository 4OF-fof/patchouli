//! フック。取り込んだり変えたりしたものを 1 つずつ裏で、形式に合うプラグインのフックへ、プラグインの一覧の順に渡す。
//! フックの中で書き換えたものは、ここへは入れない。

use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use serde::Serialize;

use crate::Core;
use crate::background::{self, Kind, Policy, Scene};
use crate::library::StoredItem;
use crate::plugin::api::menu::apply_ran;
use crate::plugin::api::{Target, env_of, info_of};
use crate::plugin::{HookEvent, Registry, Runner, TargetFile};
use crate::session::with_session;

struct Job {
    session: u64,
    id: String,
    event: HookEvent,
}

fn event_key(e: HookEvent) -> u8 {
    match e {
        HookEvent::Added => 0,
        HookEvent::Changed => 1,
        HookEvent::Edited => 2,
    }
}

struct Queue {
    order: VecDeque<Job>,
    keys: HashSet<(String, u8)>,
    stop: Arc<AtomicBool>,
}

impl Queue {
    fn new() -> Queue {
        Queue {
            order: VecDeque::new(),
            keys: HashSet::new(),
            stop: Arc::new(AtomicBool::new(false)),
        }
    }
}

static QUEUE: LazyLock<Mutex<Queue>> = LazyLock::new(|| Mutex::new(Queue::new()));
/// いまフックに渡しているものの ID。
static RUNNING: Mutex<Option<String>> = Mutex::new(None);
static WORKING: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HookFailed<'a> {
    plugin: &'a str,
    item: &'a str,
    message: &'a str,
}

pub fn queue_items(core: &Core, event: HookEvent, items: &[StoredItem]) {
    let ids: Vec<String> = items.iter().map(|it| it.id.clone()).collect();
    queue(core, event, &ids);
}

/// ids のうち、event のフックのあるものを待ち行列に入れる。同じものを同じときで待っていれば、足さない。
/// details と inspect にも渡す。ファイルかプラグインの版が変わったものと、read.metadata を持つ inspect は名前などが変わったものだけを作り直す。
pub fn queue(core: &Core, event: HookEvent, ids: &[String]) {
    super::inspect::plan_ids(core, ids);
    let Ok((session, jobs)) = with_session(core.current(), |s| {
        if !s.plugins.has_hooks() {
            return Ok((s.id, Vec::new()));
        }
        let mut jobs = Vec::new();
        for id in ids {
            if let Some(it) = s.lib.stored(id)?
                && !s.plugins.hooks_for(event, &it.ext, it.note).is_empty()
            {
                jobs.push(id.clone());
            }
        }
        Ok((s.id, jobs))
    }) else {
        return;
    };
    if jobs.is_empty() {
        return;
    }
    if let Ok(mut q) = QUEUE.lock() {
        if q.stop.load(Ordering::Acquire) {
            q.stop = Arc::new(AtomicBool::new(false));
        }
        let ek = event_key(event);
        for id in jobs {
            if q.keys.insert((id.clone(), ek)) {
                q.order.push_back(Job { session, id, event });
            }
        }
    }
    crate::news::work_changed();
    if !WORKING.swap(true, Ordering::AcqRel) {
        let core = core.clone();
        background::spawn(&WORK, move || work(&core));
    }
}

/// 待っているものと、いま渡しているものの ID。
pub fn pending() -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    if let Some(id) = RUNNING.lock().ok().and_then(|r| r.clone())
        && seen.insert(id.clone())
    {
        out.push(id);
    }
    if let Ok(q) = QUEUE.lock() {
        for j in &q.order {
            if seen.insert(j.id.clone()) {
                out.push(j.id.clone());
            }
        }
    }
    out
}

/// 待っているものを捨て、動いているフックを止める。
pub fn stop() {
    if let Ok(mut q) = QUEUE.lock() {
        q.order.clear();
        q.keys.clear();
        q.stop.store(true, Ordering::Release);
    }
    crate::news::work_changed();
}

/// フックに渡す裏の処理。渡すたびにいまのプラグインを使うので、プラグインを読み直しても続ける。
/// アプリを終えるときは、待っているものを渡し終えるのを待つ。
pub static WORK: Kind = Kind {
    stop: |_| stop(),
    policy: |s| match s {
        Scene::Plugins { .. } => Policy::Keep,
        Scene::Library => Policy::Stop,
        Scene::Exit => Policy::Wait,
    },
};

fn work(core: &Core) {
    let mut runner: Option<Runner> = None;
    loop {
        let next = QUEUE.lock().ok().and_then(|mut q| {
            let job = crate::priority::take_first(&mut q.order, |j| &j.id)?;
            q.keys.remove(&(job.id.clone(), event_key(job.event)));
            Some((job, Arc::clone(&q.stop)))
        });
        let Some((job, stop)) = next else {
            WORKING.store(false, Ordering::Release);
            // 止めたあとに入ったものは、ここで拾う
            let more = QUEUE.lock().is_ok_and(|q| !q.order.is_empty());
            if more && !WORKING.swap(true, Ordering::AcqRel) {
                continue;
            }
            return;
        };
        if let Ok(mut r) = RUNNING.lock() {
            *r = Some(job.id.clone());
        }
        crate::news::work_changed();
        run(core, &mut runner, &job, &stop);
        if let Ok(mut r) = RUNNING.lock() {
            *r = None;
        }
        crate::news::work_changed();
    }
}

fn run(core: &Core, runner: &mut Option<Runner>, job: &Job, stop: &Arc<AtomicBool>) {
    let cur = core.current();
    let Ok(Some((reg, thumbs))) = with_session(cur, |s| {
        Ok((s.id == job.session).then(|| (Arc::clone(&s.plugins), s.thumbs.clone())))
    }) else {
        return;
    };
    // 形式を変えたあとも、待ち行列に入れたときの形式のフックだけを続ける
    let Ok(first) = Target::any(cur, &job.id) else {
        return;
    };
    let hooks = reg.hooks_for(job.event, &first.ext, first.note);
    let r = match runner {
        Some(r) if Arc::ptr_eq(r.registry(), &reg) => r,
        _ => runner.insert(Runner::new(Arc::clone(&reg))),
    };
    r.set_stop(Arc::clone(stop));
    r.set_env(Some(env_of(core, &thumbs)));
    for i in hooks {
        if stop.load(Ordering::Acquire) {
            break;
        }
        let Ok(t) = Target::any(cur, &job.id) else {
            break;
        };
        let info = with_session(cur, |s| {
            Ok(s.lib.stored(&job.id)?.map(|it| info_of(&s.lib, it)))
        })
        .ok()
        .flatten();
        let name = info.as_ref().map_or_else(String::new, |x| x.name.clone());
        let file = TargetFile {
            ext: &t.ext,
            note: t.note,
            path: &t.path,
            info,
        };
        let failed = match r.hook(i, job.event, &file) {
            Ok(ran) => match apply_ran(core, cur, std::slice::from_ref(&job.id), ran) {
                Ok(a) => a.failed,
                Err(e) => vec![e],
            },
            Err(_) if stop.load(Ordering::Acquire) => break,
            Err(e) => vec![e],
        };
        for e in failed {
            tell_failed(core, &reg, i, &name, &e);
        }
    }
    r.set_env(None);
}

fn tell_failed(core: &Core, reg: &Registry, i: usize, item: &str, message: &str) {
    log::warn!(
        "フックに失敗した（{}・{item}）: {message}",
        reg.plugin_name(i)
    );
    core.emit(
        "hook-failed",
        HookFailed {
            plugin: reg.plugin_name(i),
            item,
            message,
        },
    );
}
