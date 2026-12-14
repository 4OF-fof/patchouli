//! ライブラリごとの待ち行列と、それを回る共有の係。係の数は種類ごとに決め、開いているライブラリの数によらない。
//! 係は全ライブラリのうち順位（priority::Shown::rank）のいちばん高い仕事を取り、同じ順位ならライブラリを順に回る。
//! 係は仕事があるときだけ起こし、なくなったら終える。
//! map は、呼んだ処理の中で終える短い仕事を、その場でまとめて並べる。

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::Core;
use crate::background::{self, Kind, Running};
use crate::priority::{self, Priority, Shown};

/// 種類ごとの仕事の扱い。
pub trait Work: Sync + Send + 'static {
    /// ライブラリ 1 つ分の待ち行列。
    type Queue: Default + Send;
    type Job: Send;
    /// 係が 1 つのスレッドで持ち続けるもの。
    type Hand: Default;
    fn kind(&self) -> &'static Kind;
    /// 係の数の上限。
    fn width(&self) -> usize;
    /// 待っている数。
    fn len(&self, q: &Self::Queue) -> usize;
    /// 次に取るものの優先度。待っているものがなければ None。
    fn best(&self, q: &Self::Queue, s: &Shown) -> Option<Priority>;
    fn take(&self, q: &mut Self::Queue, s: &Shown) -> Option<Self::Job>;
    /// 待っているものを捨てる。
    fn clear(&self, q: &mut Self::Queue);
    /// job を処理する。at は job のライブラリに絞ったもの。
    fn run(&self, hand: &mut Self::Hand, at: &Core, job: Self::Job, stop: &Arc<AtomicBool>);
    /// ライブラリの仕事がなくなったときに、ロックを持ったまま呼ぶ。true なら、放してから drained を呼ぶ。
    fn settled(&self, _q: &mut Self::Queue) -> bool {
        false
    }
    fn drained(&self, _at: &Core) {}
}

struct Lib<W: Work> {
    id: String,
    at: Core,
    queue: W::Queue,
    running: usize,
    stop: Arc<AtomicBool>,
    /// 待っているか動いているものがある間、裏の処理として数える
    busy: Option<Running>,
}

struct State<W: Work> {
    libs: Vec<Lib<W>>,
    /// 同じ順位のときに先にするライブラリの位置。
    turn: usize,
    workers: usize,
}

/// items を width 本までのスレッドで f に渡し、結果を items と同じ順に返す。
pub fn map<T: Sync, R: Send>(items: &[T], width: usize, f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let width = width.min(items.len());
    if width <= 1 {
        return items.iter().map(f).collect();
    }
    let next = AtomicUsize::new(0);
    let mut out: Vec<Option<R>> = items.iter().map(|_| None).collect();
    std::thread::scope(|s| {
        let workers: Vec<_> = (0..width)
            .map(|_| {
                s.spawn(|| {
                    let mut done = Vec::new();
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        let Some(x) = items.get(i) else {
                            return done;
                        };
                        done.push((i, f(x)));
                    }
                })
            })
            .collect();
        for w in workers {
            let done = w.join().unwrap_or_else(|e| std::panic::resume_unwind(e));
            for (i, r) in done {
                out[i] = Some(r);
            }
        }
    });
    out.into_iter().flatten().collect()
}

/// 数が多いときだけ、items をスレッドに分けて f に渡す。少ないとスレッドを立てる手間のほうが大きい。
pub fn map_large<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    const SPLIT: usize = 4096;
    let width = if items.len() < SPLIT {
        1
    } else {
        std::thread::available_parallelism().map_or(1, std::num::NonZero::get)
    };
    map(items, width, f)
}

pub struct Pool<W: Work> {
    work: W,
    state: Mutex<State<W>>,
}

impl<W: Work> Pool<W> {
    pub const fn new(work: W) -> Pool<W> {
        Pool {
            work,
            state: Mutex::new(State {
                libs: Vec::new(),
                turn: 0,
                workers: 0,
            }),
        }
    }

    fn state(&self) -> MutexGuard<'_, State<W>> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// at のライブラリの待ち行列を f で書き換える。待っているものがあれば係を起こす。at は 1 つのライブラリに絞ったもの。
    pub fn edit<T>(&'static self, at: &Core, f: impl FnOnce(&mut W::Queue) -> T) -> Option<T> {
        let id = at.library_id()?;
        let mut st = self.state();
        let i = match st.libs.iter().position(|l| l.id == id) {
            Some(i) => i,
            None => {
                st.libs.push(Lib {
                    id: id.to_owned(),
                    at: at.clone(),
                    queue: W::Queue::default(),
                    running: 0,
                    stop: Arc::new(AtomicBool::new(false)),
                    busy: None,
                });
                st.libs.len() - 1
            }
        };
        let lib = &mut st.libs[i];
        if lib.stop.load(Ordering::Acquire) {
            lib.stop = Arc::new(AtomicBool::new(false));
        }
        let r = f(&mut lib.queue);
        let drained = self.settle(&mut st, i);
        self.wake(&mut st);
        drop(st);
        if let Some(at) = drained {
            self.work.drained(&at);
        }
        Some(r)
    }

    /// core のライブラリの待ち行列を f で書き換える。ライブラリに絞っていなければ、すべてのライブラリのもの。
    /// 待っているものを減らすときに使い、係は起こさない。
    pub fn each(&self, core: &Core, mut f: impl FnMut(&mut W::Queue)) {
        let mut drained = Vec::new();
        {
            let mut st = self.state();
            for i in (0..st.libs.len()).rev() {
                if core.library_id().is_some_and(|l| l != st.libs[i].id) {
                    continue;
                }
                f(&mut st.libs[i].queue);
                drained.extend(self.settle(&mut st, i));
            }
        }
        for at in drained {
            self.work.drained(&at);
        }
    }

    /// core のライブラリの待っているものを捨て、動いているものに止めるよう頼む。ライブラリに絞っていなければ、すべてのライブラリのもの。
    pub fn stop(&self, core: &Core) {
        let mut st = self.state();
        for i in (0..st.libs.len()).rev() {
            if core.library_id().is_some_and(|l| l != st.libs[i].id) {
                continue;
            }
            let lib = &mut st.libs[i];
            self.work.clear(&mut lib.queue);
            lib.stop.store(true, Ordering::Release);
            // 止めたあとは drained を呼ばない
            self.settle(&mut st, i);
        }
    }

    /// core のライブラリの待ち行列を見る。ライブラリに絞っていなければ、すべてのライブラリのもの。
    pub fn read(&self, core: &Core, mut f: impl FnMut(&W::Queue)) {
        let st = self.state();
        for l in &st.libs {
            if core.library_id().is_none_or(|id| id == l.id) {
                f(&l.queue);
            }
        }
    }

    /// i のライブラリの仕事がなくなっていれば、数えるのをやめて外す。仕事が残っていれば数える。
    /// 仕事がなくなって drained を呼ぶときは、そのライブラリを返す。
    fn settle(&self, st: &mut State<W>, i: usize) -> Option<Core> {
        let lib = &mut st.libs[i];
        if self.work.len(&lib.queue) > 0 || lib.running > 0 {
            if lib.busy.is_none() {
                lib.busy = Some(background::hold(&lib.at, self.work.kind()));
            }
            return None;
        }
        let drained = self.work.settled(&mut lib.queue);
        let lib = st.libs.remove(i);
        if st.turn > i {
            st.turn -= 1;
        }
        drained.then_some(lib.at)
    }

    /// 待っているものの数に合わせて、上限まで係を起こす。
    fn wake(&'static self, st: &mut State<W>) {
        let want: usize = st
            .libs
            .iter()
            .map(|l| self.work.len(&l.queue) + l.running)
            .sum();
        let want = want.min(self.work.width().max(1));
        while st.workers < want {
            st.workers += 1;
            let spawned = std::thread::Builder::new()
                .name("patchouli-pool".into())
                .spawn(move || self.serve());
            if let Err(e) = spawned {
                st.workers -= 1;
                log::warn!("裏の処理の係を起こせない: {e}");
                break;
            }
        }
    }

    fn serve(&'static self) {
        let mut hand = W::Hand::default();
        loop {
            let picked = {
                let mut st = self.state();
                let picked = self.pick(&mut st);
                if picked.is_none() {
                    st.workers -= 1;
                }
                picked
            };
            let Some((job, at, stop)) = picked else {
                return;
            };
            let ran = catch_unwind(AssertUnwindSafe(|| {
                self.work.run(&mut hand, &at, job, &stop);
            }));
            if ran.is_err() {
                log::error!("裏の処理が落ちた");
                hand = W::Hand::default();
            }
            let drained = {
                let mut st = self.state();
                let id = at.library_id().unwrap_or_default();
                st.libs.iter().position(|l| l.id == id).and_then(|i| {
                    st.libs[i].running -= 1;
                    self.settle(&mut st, i)
                })
            };
            if let Some(at) = drained {
                self.work.drained(&at);
            }
        }
    }

    /// 全ライブラリのうち順位のいちばん高いものを取り出す。同じ順位なら turn から順に見て最初のもの。
    fn pick(&self, st: &mut State<W>) -> Option<(W::Job, Core, Arc<AtomicBool>)> {
        let n = st.libs.len();
        let mut best: Option<((Priority, bool), usize, Arc<Shown>)> = None;
        for k in 0..n {
            let i = (st.turn + k) % n;
            let lib = &st.libs[i];
            let s = priority::shown(Some(&lib.id));
            if let Some(p) = self.work.best(&lib.queue, &s) {
                let r = s.rank(p);
                if best.as_ref().is_none_or(|(b, _, _)| r < *b) {
                    best = Some((r, i, s));
                }
            }
        }
        let (_, i, s) = best?;
        st.turn = (i + 1) % n;
        let lib = &mut st.libs[i];
        let job = self.work.take(&mut lib.queue, &s)?;
        lib.running += 1;
        Some((job, lib.at.clone(), Arc::clone(&lib.stop)))
    }
}
