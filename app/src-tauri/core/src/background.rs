//! 裏の処理。始めるときは spawn を通し、プラグインの読み直し・ライブラリを閉じるとき・アプリの終了では
//! halt でまとめて止めて、終わるのを待つ。場面ごとにどうするかは、処理の種類（Kind）ごとにその置き場で決める。

use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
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
    /// 待っているものを捨て、動いているものに止めるよう頼む
    pub stop: fn(&Core),
    pub policy: fn(Scene) -> Policy,
}

/// 登録した種類と、それぞれの動いているスレッドの数。
static RUNNING: Mutex<Vec<(&'static Kind, usize)>> = Mutex::new(Vec::new());
static ENDED: Condvar = Condvar::new();

fn running() -> MutexGuard<'static, Vec<(&'static Kind, usize)>> {
    RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

fn count<'a>(all: &'a mut Vec<(&'static Kind, usize)>, kind: &'static Kind) -> &'a mut usize {
    let i = all
        .iter()
        .position(|(k, _)| std::ptr::eq(*k, kind))
        .unwrap_or_else(|| {
            all.push((kind, 0));
            all.len() - 1
        });
    &mut all[i].1
}

/// halt で扱うよう登録する。spawn は自動で登録するので、スレッドを持たない処理（常駐させたコマンドなど）に使う。
pub fn register(kind: &'static Kind) {
    count(&mut running(), kind);
}

struct Running(&'static Kind);

impl Drop for Running {
    fn drop(&mut self) {
        *count(&mut running(), self.0) -= 1;
        ENDED.notify_all();
    }
}

fn start(kind: &'static Kind) -> Running {
    *count(&mut running(), kind) += 1;
    Running(kind)
}

pub fn spawn(kind: &'static Kind, f: impl FnOnce() + Send + 'static) {
    let running = start(kind);
    std::thread::spawn(move || {
        let _running = running;
        f();
    });
}

/// 呼んだスレッドで動かし、結果を返す。halt での扱いは spawn と同じ。
pub fn run<T>(kind: &'static Kind, f: impl FnOnce() -> T) -> T {
    let _running = start(kind);
    f()
}

/// scene で止めるものを止め、止めたものと待つものが終わるのを limit まで待つ。終わったら true。
pub fn halt(core: &Core, scene: Scene, limit: Duration) -> bool {
    stop(core, scene);
    wait(scene, limit)
}

/// scene で止めるものに止めるよう頼む。終わるのは待たない。
pub fn stop(core: &Core, scene: Scene) {
    let kinds: Vec<&'static Kind> = running().iter().map(|(k, _)| *k).collect();
    for k in kinds {
        if (k.policy)(scene) == Policy::Stop {
            (k.stop)(core);
        }
    }
}

/// scene で止めるものと待つものが終わるのを limit まで待つ。終わったら true。
pub fn wait(scene: Scene, limit: Duration) -> bool {
    let until = Instant::now().checked_add(limit);
    let mut all = running();
    loop {
        if all
            .iter()
            .all(|(k, n)| *n == 0 || (k.policy)(scene) == Policy::Keep)
        {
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
