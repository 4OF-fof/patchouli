//! 裏の処理の優先度。開いている素材を最も先に、一覧に見えている素材をその次にし、そのほかを最後にする。
//! サムネイル・AI の区間・フック・details と inspect の待ち行列は、それぞれこの決まりで次に処理するものを選ぶ。

use std::collections::{HashSet, VecDeque};
use std::sync::{LazyLock, Mutex, PoisonError};

use serde::Deserialize;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    High,
    #[default]
    Normal,
    Low,
}

/// 画面が開いている素材と、一覧に見えている素材の ID。
#[derive(Default)]
pub struct Shown {
    opened: HashSet<String>,
    seen: HashSet<String>,
}

impl Shown {
    pub fn of(&self, id: &str) -> Priority {
        if self.opened.contains(id) {
            Priority::High
        } else if self.seen.contains(id) {
            Priority::Normal
        } else {
            Priority::Low
        }
    }
}

static SHOWN: LazyLock<Mutex<Shown>> = LazyLock::new(Default::default);

fn shown() -> std::sync::MutexGuard<'static, Shown> {
    SHOWN.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn set_opened(ids: Vec<String>) {
    shown().opened = ids.into_iter().collect();
}

pub fn set_seen(ids: Vec<String>) {
    shown().seen = ids.into_iter().collect();
}

/// q から次に処理するものを取り出す。key がいちばん小さいもののうち、前にあるもの。
pub fn take<T, K: Ord>(q: &mut VecDeque<T>, key: impl Fn(&Shown, &T) -> K) -> Option<T> {
    let at = {
        let s = shown();
        q.iter()
            .enumerate()
            .min_by_key(|&(i, x)| (key(&s, x), i))
            .map(|(i, _)| i)
    }?;
    q.remove(at)
}

/// take のうち、素材の優先度だけで選ぶもの。ありえるいちばん高い優先度のものを見つけたら、残りは見ない。
pub fn take_first<T>(q: &mut VecDeque<T>, id: impl Fn(&T) -> &str) -> Option<T> {
    let at = {
        let s = shown();
        let top = match (s.opened.is_empty(), s.seen.is_empty()) {
            (false, _) => Priority::High,
            (true, false) => Priority::Normal,
            (true, true) => Priority::Low,
        };
        let mut best: Option<(Priority, usize)> = None;
        for (i, x) in q.iter().enumerate() {
            let p = s.of(id(x));
            if best.is_none_or(|(b, _)| p < b) {
                best = Some((p, i));
            }
            if p == top {
                break;
            }
        }
        best?.1
    };
    q.remove(at)
}
