//! 裏の処理。始めるときは spawn を通し、プラグインの読み直し・ライブラリを閉じるとき・アプリの終了では
//! halt でまとめて止めて、終わるのを待つ。場面ごとにどうするかは、処理の種類（Kind）ごとにその置き場で決める。
//! 処理はライブラリごとに数える。1 つのライブラリに絞った core で halt すると、そのライブラリの処理だけを止めて待つ。
//! 裏の処理がすべて終わってしばらくたったら、処理中に使って空いたメモリを OS に返す。

use std::sync::{Condvar, Mutex, MutexGuard, Once, PoisonError};
use std::time::{Duration, Instant};

use crate::Core;

/// 裏の処理を止める場面。
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Scene {
    /// プラグインを読み直す。wait なら、終わるのを待てるものは止めずに待つ
    Plugins { wait: bool },
    /// ライブラリを閉じる（切り替え・キャッシュの削除）
    Library,
    /// アプリを終える
    Exit,
}

/// 場面での扱い。
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Policy {
    /// 止めず、終わるのも待たない
    Keep,
    /// 止めて、終わるのを待つ
    Stop,
    /// 止めずに、終わるのを待つ
    Wait,
}

/// 裏の処理の種類。
pub struct Kind {
    /// 待っているものを捨て、動いているものに止めるよう頼む。core が 1 つのライブラリに絞ったものなら、そのライブラリの分だけ
    pub stop: fn(&Core, Scene),
    pub policy: fn(Scene) -> Policy,
}

/// 種類とライブラリごとの、動いている処理の数。
struct Count {
    kind: &'static Kind,
    library: Option<String>,
    n: usize,
}

static RUNNING: Mutex<Vec<Count>> = Mutex::new(Vec::new());
static ENDED: Condvar = Condvar::new();

fn running() -> MutexGuard<'static, Vec<Count>> {
    RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

fn count<'a>(all: &'a mut Vec<Count>, kind: &'static Kind, library: Option<&str>) -> &'a mut usize {
    let i = all
        .iter()
        .position(|c| std::ptr::eq(c.kind, kind) && c.library.as_deref() == library)
        .unwrap_or_else(|| {
            all.push(Count {
                kind,
                library: library.map(str::to_owned),
                n: 0,
            });
            all.len() - 1
        });
    &mut all[i].n
}

/// halt で扱うよう登録する。spawn は自動で登録するので、スレッドを持たない処理（常駐させたコマンドなど）に使う。
pub fn register(kind: &'static Kind) {
    count(&mut running(), kind, None);
}

/// 持っている間、core のライブラリの kind の処理が動いているものとして数える。
pub struct Running {
    kind: &'static Kind,
    library: Option<String>,
}

impl Drop for Running {
    fn drop(&mut self) {
        let idle = {
            let mut all = running();
            *count(&mut all, self.kind, self.library.as_deref()) -= 1;
            all.iter().all(|c| c.n == 0)
        };
        ENDED.notify_all();
        if idle {
            give_back_later();
        }
    }
}

/// 裏の処理がすべて終わってから、空いたメモリを返すまで待つ長さ。続けて始まる処理のたびに返さないよう間を空ける。
const GIVE_BACK_AFTER: Duration = Duration::from_secs(10);

/// 空いたメモリを返す時刻。
static GIVE_BACK: Mutex<Option<Instant>> = Mutex::new(None);
static GIVE_BACK_WAKE: Condvar = Condvar::new();

fn give_back_later() {
    static STARTED: Once = Once::new();
    *GIVE_BACK.lock().unwrap_or_else(PoisonError::into_inner) =
        Instant::now().checked_add(GIVE_BACK_AFTER);
    STARTED.call_once(|| {
        std::thread::spawn(give_back_when_quiet);
    });
    GIVE_BACK_WAKE.notify_one();
}

fn give_back_when_quiet() {
    let mut at = GIVE_BACK.lock().unwrap_or_else(PoisonError::into_inner);
    loop {
        let Some(when) = *at else {
            at = GIVE_BACK_WAKE
                .wait(at)
                .unwrap_or_else(PoisonError::into_inner);
            continue;
        };
        let left = when.saturating_duration_since(Instant::now());
        if !left.is_zero() {
            at = GIVE_BACK_WAKE
                .wait_timeout(at, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
            continue;
        }
        *at = None;
        drop(at);
        if running().iter().all(|c| c.n == 0) {
            give_back();
        }
        at = GIVE_BACK.lock().unwrap_or_else(PoisonError::into_inner);
    }
}

/// ヒープの空きを OS に返す。
#[cfg(windows)]
fn give_back() {
    use windows_sys::Win32::System::Memory::{HeapOptimizeResources, HeapSetInformation};
    use windows_sys::Win32::System::SystemServices::{
        HEAP_OPTIMIZE_RESOURCES_CURRENT_VERSION, HEAP_OPTIMIZE_RESOURCES_INFORMATION,
    };
    let info = HEAP_OPTIMIZE_RESOURCES_INFORMATION {
        Version: HEAP_OPTIMIZE_RESOURCES_CURRENT_VERSION,
        Flags: 0,
    };
    // ヒープを指定しなければ、プロセスのすべてのヒープが対象になる
    let ok = unsafe {
        HeapSetInformation(
            std::ptr::null_mut(),
            HeapOptimizeResources,
            (&raw const info).cast(),
            size_of::<HEAP_OPTIMIZE_RESOURCES_INFORMATION>(),
        )
    };
    if ok == 0 {
        log::warn!(
            "空いたメモリを返せない: {}",
            std::io::Error::last_os_error()
        );
    }
}

#[cfg(not(windows))]
fn give_back() {}

pub fn hold(core: &Core, kind: &'static Kind) -> Running {
    held(kind, core.library_id().map(str::to_owned))
}

fn held(kind: &'static Kind, library: Option<String>) -> Running {
    *count(&mut running(), kind, library.as_deref()) += 1;
    Running { kind, library }
}

pub fn spawn(core: &Core, kind: &'static Kind, f: impl FnOnce() + Send + 'static) {
    start(hold(core, kind), f);
}

/// ライブラリに属さない処理を始める。どのライブラリを止めるときも、終わるのを待つ。
pub fn spawn_shared(kind: &'static Kind, f: impl FnOnce() + Send + 'static) {
    start(held(kind, None), f);
}

fn start(running: Running, f: impl FnOnce() + Send + 'static) {
    std::thread::spawn(move || {
        let _running = running;
        f();
    });
}

/// 呼んだスレッドで動かし、結果を返す。halt での扱いは spawn と同じ。
pub fn run<T>(core: &Core, kind: &'static Kind, f: impl FnOnce() -> T) -> T {
    let _running = hold(core, kind);
    f()
}

/// scene で止めるものを止め、止めたものと待つものが終わるのを limit まで待つ。終わったら true。
pub fn halt(core: &Core, scene: Scene, limit: Duration) -> bool {
    stop(core, scene);
    wait(core, scene, limit)
}

/// scene で止めるものに止めるよう頼む。終わるのは待たない。
pub fn stop(core: &Core, scene: Scene) {
    let mut kinds: Vec<&'static Kind> = Vec::new();
    for c in running().iter() {
        if !kinds.iter().any(|k| std::ptr::eq(*k, c.kind)) {
            kinds.push(c.kind);
        }
    }
    for k in kinds {
        if (k.policy)(scene) == Policy::Stop {
            (k.stop)(core, scene);
        }
    }
}

/// scene で止めるものと待つものが終わるのを limit まで待つ。終わったら true。
/// core が 1 つのライブラリに絞ったものなら、そのライブラリの処理と、ライブラリに属さない処理だけを待つ。
pub fn wait(core: &Core, scene: Scene, limit: Duration) -> bool {
    let library = core.library_id();
    let until = Instant::now().checked_add(limit);
    let mut all = running();
    loop {
        if all.iter().all(|c| {
            c.n == 0
                || (c.kind.policy)(scene) == Policy::Keep
                || library.is_some_and(|l| c.library.as_deref().is_some_and(|x| x != l))
        }) {
            return true;
        }
        all = match until {
            Some(until) => {
                let left = until.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return false;
                }
                ENDED
                    .wait_timeout(all, left)
                    .unwrap_or_else(PoisonError::into_inner)
                    .0
            }
            None => ENDED.wait(all).unwrap_or_else(PoisonError::into_inner),
        };
    }
}
