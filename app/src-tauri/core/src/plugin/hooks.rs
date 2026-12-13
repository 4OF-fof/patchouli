//! フック。取り込んだり変えたりしたものを 1 つずつ裏で、形式に合うプラグインのフックへ、プラグインの一覧の順に渡す。
//! 待ち行列はライブラリごとに持ち、1 つの共有の係が順に渡す。フックの中で書き換えたものは、ここへは入れない。

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::Core;
use crate::background::{Kind, Policy, Scene};
use crate::library::StoredItem;
use crate::plugin::api::menu::apply_ran;
use crate::plugin::api::{Target, env_of, info_of};
use crate::plugin::{HookEvent, Registry, Runners, TargetFile};
use crate::pool::{self, Pool};
use crate::priority::{self, Priority, Shown};
use crate::session::with_session;

pub struct Job {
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

#[derive(Default)]
pub struct Queue {
    order: VecDeque<Job>,
    keys: HashSet<(String, u8)>,
    /// いまフックに渡しているものの ID。
    running: Option<String>,
}

struct Hooks;

static POOL: Pool<Hooks> = Pool::new(Hooks);

/// フックに渡す裏の処理。渡すたびにいまのプラグインを使うので、プラグインを読み直しても続ける。
/// アプリを終えるときは、待っているものを渡し終えるのを待つ。
pub static WORK: Kind = Kind {
    stop: |core, _| stop(core),
    policy: |s| match s {
        Scene::Plugins { .. } => Policy::Keep,
        Scene::Library => Policy::Stop,
        Scene::Exit => Policy::Wait,
    },
};

impl pool::Work for Hooks {
    type Queue = Queue;
    type Job = Job;
    type Hand = Runners;

    fn kind(&self) -> &'static Kind {
        &WORK
    }

    fn width(&self) -> usize {
        1
    }

    fn len(&self, q: &Queue) -> usize {
        q.order.len()
    }

    fn best(&self, q: &Queue, s: &Shown) -> Option<Priority> {
        priority::first(&q.order, s, |j| &j.id).map(|(_, p)| p)
    }

    fn take(&self, q: &mut Queue, s: &Shown) -> Option<Job> {
        let job = priority::take_first(&mut q.order, s, |j| &j.id)?;
        q.keys.remove(&(job.id.clone(), event_key(job.event)));
        q.running = Some(job.id.clone());
        crate::news::work_changed();
        Some(job)
    }

    fn clear(&self, q: &mut Queue) {
        q.order.clear();
        q.keys.clear();
        crate::news::work_changed();
    }

    fn run(&self, hand: &mut Runners, at: &Core, job: Job, stop: &Arc<AtomicBool>) {
        run(at, hand, &job, stop);
        POOL.edit(at, |q| q.running = None);
        crate::news::work_changed();
    }
}

pub fn queue_items(core: &Core, event: HookEvent, items: &[StoredItem]) {
    let ids: Vec<String> = items.iter().map(|it| it.id.clone()).collect();
    queue(core, event, &ids);
}

/// ids のうち、event のフックのあるものを core のライブラリの待ち行列に入れる。同じものを同じときで待っていれば、足さない。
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
    POOL.edit(core, |q| {
        let ek = event_key(event);
        for id in jobs {
            if q.keys.insert((id.clone(), ek)) {
                q.order.push_back(Job { session, id, event });
            }
        }
    });
    crate::news::work_changed();
}

/// core のライブラリで待っているものと、いま渡しているものの ID。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn pending(core: &Core) -> Vec<String> {
    let mut out = Vec::new();
    POOL.read(core, |q| {
        let mut seen = HashSet::new();
        for id in q.running.iter().chain(q.order.iter().map(|j| &j.id)) {
            if seen.insert(id) {
                out.push(id.clone());
            }
        }
    });
    out
}

/// core のライブラリで待っているものを捨て、動いているフックを止める。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn stop(core: &Core) {
    POOL.stop(core);
    crate::news::work_changed();
}

fn run(core: &Core, hand: &mut Runners, job: &Job, stop: &Arc<AtomicBool>) {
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
    let r = hand.of(&reg);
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
            crate::work::failed(
                core,
                crate::work::Kind::Hook,
                &job.id,
                &format!("{}：{e}", reg.plugin_name(i)),
            );
            tell_failed(core, &reg, i, &core.label(&job.id, &name), &e);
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
        patchouli_proto::event::NOTICE,
        serde_json::json!({
            "level": "error",
            "text": format!("プラグイン「{}」の処理に失敗しました（{message}）", reg.plugin_name(i)),
            "section": "plugins",
        }),
    );
}
