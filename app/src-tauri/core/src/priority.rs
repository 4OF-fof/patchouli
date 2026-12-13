//! 裏の処理の優先度。開いている素材を最も先に、一覧に見えている素材をその次にし、そのほかを最後にする。
//! サムネイル・AI の区間・フック・details と inspect の待ち行列は、それぞれこの決まりで次に処理するものを選ぶ。
//! 開いている素材と見えている素材は、アプリが頼んだものをライブラリと接続ごとに持ち、ライブラリごとに合わせて使う。

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};

use serde::Deserialize;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    High,
    #[default]
    Normal,
    Low,
}

/// 1 つのライブラリで、アプリが開いている素材と、一覧に見えている素材の ID。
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

    /// いずれかのアプリがこのライブラリを見ているか。
    pub fn watched(&self) -> bool {
        !self.opened.is_empty() || !self.seen.is_empty()
    }

    /// ライブラリをまたいで比べる順位。小さいほど先にする。同じ優先度なら、アプリが見ているライブラリを先にする。
    pub fn rank(&self, p: Priority) -> (Priority, bool) {
        (p, !self.watched())
    }

    /// このライブラリでありえるいちばん高い優先度。
    fn top(&self) -> Priority {
        match (self.opened.is_empty(), self.seen.is_empty()) {
            (false, _) => Priority::High,
            (true, false) => Priority::Normal,
            (true, true) => Priority::Low,
        }
    }
}

#[derive(Default)]
struct Asked {
    /// ライブラリの ID → 接続 → 頼んだもの
    by: HashMap<String, HashMap<u64, Shown>>,
    /// ライブラリの ID → 接続ごとの頼みを合わせたもの
    merged: HashMap<String, Arc<Shown>>,
}

impl Asked {
    fn merge(&mut self, library: &str) {
        let Some(conns) = self.by.get(library) else {
            self.merged.remove(library);
            return;
        };
        let mut m = Shown::default();
        for s in conns.values() {
            m.opened.extend(s.opened.iter().cloned());
            m.seen.extend(s.seen.iter().cloned());
        }
        self.merged.insert(library.to_owned(), Arc::new(m));
    }
}

static ASKED: LazyLock<Mutex<Asked>> = LazyLock::new(Default::default);

fn asked() -> MutexGuard<'static, Asked> {
    ASKED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// conn が library で開いている（high）か、見えている素材を ids にする。前の頼みは置き換える。
pub fn request(library: &str, conn: u64, ids: &[String], high: bool) {
    let mut a = asked();
    let s =
        a.by.entry(library.to_owned())
            .or_default()
            .entry(conn)
            .or_default();
    let set = ids.iter().cloned().collect();
    if high {
        s.opened = set;
    } else {
        s.seen = set;
    }
    a.merge(library);
}

/// 切れた接続の頼みを捨てる。
pub fn forget(conn: u64) {
    let mut a = asked();
    let libraries: Vec<String> =
        a.by.iter_mut()
            .filter_map(|(l, conns)| conns.remove(&conn).map(|_| l.clone()))
            .collect();
    a.by.retain(|_, conns| !conns.is_empty());
    for l in libraries {
        a.merge(&l);
    }
}

/// 閉じたライブラリの頼みを捨てる。
pub fn close(library: &str) {
    let mut a = asked();
    a.by.remove(library);
    a.merged.remove(library);
}

/// library の優先度。ライブラリに絞っていなければ、何も頼まれていないものとして扱う。
pub fn shown(library: Option<&str>) -> Arc<Shown> {
    static NONE: LazyLock<Arc<Shown>> = LazyLock::new(Default::default);
    library
        .and_then(|l| asked().merged.get(l).cloned())
        .unwrap_or_else(|| Arc::clone(&NONE))
}

/// q から次に処理するものを取り出す。key がいちばん小さいもののうち、前にあるもの。
pub fn take<T, K: Ord>(q: &mut VecDeque<T>, s: &Shown, key: impl Fn(&Shown, &T) -> K) -> Option<T> {
    let at = q
        .iter()
        .enumerate()
        .min_by_key(|&(i, x)| (key(s, x), i))
        .map(|(i, _)| i)?;
    q.remove(at)
}

/// q のうち素材の優先度がいちばん高いものの位置と優先度。ありえるいちばん高い優先度のものを見つけたら、残りは見ない。
pub fn first<T>(q: &VecDeque<T>, s: &Shown, id: impl Fn(&T) -> &str) -> Option<(usize, Priority)> {
    let top = s.top();
    let mut best: Option<(usize, Priority)> = None;
    for (i, x) in q.iter().enumerate() {
        let p = s.of(id(x));
        if best.is_none_or(|(_, b)| p < b) {
            best = Some((i, p));
        }
        if p == top {
            break;
        }
    }
    best
}

/// take のうち、素材の優先度だけで選ぶもの。
pub fn take_first<T>(q: &mut VecDeque<T>, s: &Shown, id: impl Fn(&T) -> &str) -> Option<T> {
    let (at, _) = first(q, s, id)?;
    q.remove(at)
}
