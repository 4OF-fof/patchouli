//! サムネイルと波形の待ち行列。ライブラリごとに持ち、共有の係が作る。係の数は設定のスレッド数で、0 なら CPU の半分。

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use super::{Job, THREADS, Work, end_making, make, make_link, make_wave_job};
use crate::Core;
use crate::background::{Kind, Policy, Scene};
use crate::library::cache::Cache;
use crate::plugin::{Registry, Runners};
use crate::pool::{self, Pool};
use crate::priority::{self, Priority, Shown};

/// 待っているものの分け方。サムネイルは形式とショートカットのもので、Quiet は画面の実行中の処理に出さないもの。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Lane {
    Thumbs,
    Quiet,
    Waves,
}

impl Lane {
    fn of(job: &Job) -> Lane {
        match job.work {
            Work::Wave => Lane::Waves,
            _ if job.quiet => Lane::Quiet,
            _ => Lane::Thumbs,
        }
    }

    fn at(self) -> usize {
        self as usize
    }
}

pub struct Task {
    job: Job,
    plugins: Arc<Registry>,
    cache: Arc<Cache>,
    /// 波形 1 つにかける時間の上限（秒）。0 なら上限なし。
    wave_limit: u32,
}

#[derive(Default)]
pub struct Queue {
    tasks: VecDeque<Task>,
    /// 作っている途中か、作るのを待っている項目の ID。Lane ごと。
    pending: [HashSet<String>; 3],
    /// サムネイルを作ったか。作り終えたら、自動分類のベクトルを作り直す。
    thumbed: bool,
}

impl Queue {
    fn unpend(&mut self, job: &Job) {
        if self.pending[Lane::of(job).at()].remove(&job.id) {
            crate::news::work_changed();
        }
    }

    /// 作らずに終えたもの。
    fn drop_task(&mut self, t: &Task) {
        if t.job.work == Work::Thumbnail {
            end_making(&t.job.src);
        }
        self.unpend(&t.job);
    }

    fn retain(&mut self, keep: impl Fn(&Job) -> bool) {
        let (kept, gone): (Vec<Task>, Vec<Task>) = self.tasks.drain(..).partition(|t| keep(&t.job));
        self.tasks = kept.into();
        for t in &gone {
            self.drop_task(t);
        }
    }
}

struct Thumbs;

static POOL: Pool<Thumbs> = Pool::new(Thumbs);

/// サムネイルと波形を作る裏の処理。プラグインを読み直すときは、頼まれたら作り終えるのを待つ。
pub static WORK: Kind = Kind {
    stop: |core, _| POOL.stop(core),
    policy: |s| match s {
        Scene::Plugins { wait: true } => Policy::Wait,
        Scene::Plugins { wait: false } | Scene::Library => Policy::Stop,
        Scene::Exit => Policy::Keep,
    },
};

impl pool::Work for Thumbs {
    type Queue = Queue;
    type Job = Task;
    type Hand = Runners;

    fn kind(&self) -> &'static Kind {
        &WORK
    }

    fn width(&self) -> usize {
        match THREADS.load(Ordering::Relaxed) {
            0 => std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).max(1)),
            n => n as usize,
        }
    }

    fn len(&self, q: &Queue) -> usize {
        q.tasks.len()
    }

    fn best(&self, q: &Queue, s: &Shown) -> Option<Priority> {
        priority::first(&q.tasks, s, |t| &t.job.id).map(|(_, p)| p)
    }

    fn take(&self, q: &mut Queue, s: &Shown) -> Option<Task> {
        priority::take_first(&mut q.tasks, s, |t| &t.job.id)
    }

    fn clear(&self, q: &mut Queue) {
        q.retain(|_| false);
    }

    fn run(&self, hand: &mut Runners, at: &Core, t: Task, stop: &Arc<AtomicBool>) {
        if t.plugins.stopped() || stop.load(Ordering::Acquire) {
            POOL.edit(at, |q| q.drop_task(&t));
            return;
        }
        let runner = hand.of(&t.plugins);
        runner.set_stop(Arc::clone(stop));
        let placed = match t.job.work {
            Work::Thumbnail => make(runner, &t.job),
            Work::Link => make_link(runner, &t.job),
            Work::Wave => {
                make_wave_job(runner, &t.job, t.wave_limit);
                Ok(None)
            }
        };
        super::api::made(at, &t.plugins, &t.cache, &t.job, placed);
        POOL.edit(at, |q| {
            q.thumbed |= t.job.work != Work::Wave;
            q.unpend(&t.job);
        });
    }

    fn settled(&self, q: &mut Queue) -> bool {
        std::mem::take(&mut q.thumbed)
    }

    fn drained(&self, at: &Core) {
        crate::ai::api::collect_current(at);
    }
}

/// at のライブラリで jobs を作る。波形は時間がかかり、サムネイルがなければ波形から描くので、サムネイルのあとにする。
/// 同じ項目の波形を待っていれば足さない。
pub fn queue(
    at: &Core,
    plugins: &Arc<Registry>,
    cache: &Arc<Cache>,
    mut jobs: Vec<Job>,
    wave_limit: u32,
) {
    if jobs.is_empty() {
        return;
    }
    jobs.sort_by(|a, b| {
        (a.work == Work::Wave)
            .cmp(&(b.work == Work::Wave))
            .then(b.mtime.total_cmp(&a.mtime))
    });
    POOL.edit(at, |q| {
        let mut changed = false;
        for job in jobs {
            let lane = Lane::of(&job).at();
            if !q.pending[lane].insert(job.id.clone()) && lane == Lane::Waves.at() {
                continue;
            }
            changed = true;
            q.tasks.push_back(Task {
                job,
                plugins: Arc::clone(plugins),
                cache: Arc::clone(cache),
                wave_limit,
            });
        }
        if changed {
            crate::news::work_changed();
        }
    });
}

fn items_of(core: &Core, lane: Lane) -> Vec<String> {
    let mut out = Vec::new();
    POOL.read(core, |q| out.extend(q.pending[lane.at()].iter().cloned()));
    out
}

/// core のライブラリで作っている途中か、作るのを待っているサムネイルの項目の ID。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn pending_items(core: &Core) -> Vec<String> {
    items_of(core, Lane::Thumbs)
}

pub fn pending_quiet(core: &Core) -> Vec<String> {
    items_of(core, Lane::Quiet)
}

pub fn pending_waves(core: &Core) -> Vec<String> {
    items_of(core, Lane::Waves)
}

/// core のライブラリで待っているサムネイルを捨てる。作っている途中のものは作り終える。
pub fn stop_thumbs(core: &Core) {
    POOL.each(core, |q| q.retain(|j| j.work == Work::Wave));
}

/// core のライブラリで待っている波形を捨てる。作っている途中のものは作り終える。
pub fn stop_waves(core: &Core) {
    POOL.each(core, |q| q.retain(|j| j.work != Work::Wave));
}
