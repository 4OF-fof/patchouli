//! 裏の処理の優先度。開いている素材を最も先に、一覧に見えている素材をその次にし、そのほかを最後にする。
//! サムネイル・AI の区間・フック・details と inspect の待ち行列は、それぞれこの決まりで次に処理するものを選ぶ。
//! 開いている素材と見えている素材は、アプリが頼んだものをライブラリと接続ごとに持ち、ライブラリごとに合わせて使う。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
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
    /// いずれかのアプリがこのライブラリを見ているか。
    pub fn watched(&self) -> bool {
        !self.opened.is_empty() || !self.seen.is_empty()
    }

    /// ライブラリをまたいで比べる順位。小さいほど先にする。同じ優先度なら、アプリが見ているライブラリを先にする。
    pub fn rank(&self, p: Priority) -> (Priority, bool) {
        (p, !self.watched())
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

/// 入れた順の番号。待ち行列をまたいで比べられるよう、すべての待ち行列で通しにする。
static SEQ: AtomicU64 = AtomicU64::new(0);

/// 素材の優先度で取り出す待ち行列。優先度の高いものを先に、同じ優先度なら先に入れたものを先にする。
/// 開いている素材と見えている素材は頼まれた ID から引くので、取り出すときに全体を見ない。
pub struct Queue<T> {
    /// 入れた順の番号 → 素材の ID と中身
    entries: BTreeMap<u64, (String, T)>,
    /// 素材の ID → 入れた順の番号（小さい順）
    by_id: HashMap<String, Vec<u64>>,
    /// 素材によらず優先度を高くしたもの
    high: BTreeSet<u64>,
}

impl<T> Default for Queue<T> {
    fn default() -> Self {
        Queue {
            entries: BTreeMap::new(),
            by_id: HashMap::new(),
            high: BTreeSet::new(),
        }
    }
}

impl<T> Queue<T> {
    /// 素材 id のものを後ろに入れる。
    pub fn push(&mut self, id: String, value: T) {
        self.insert(id, value, false);
    }

    /// 素材によらず優先度を高くして、後ろに入れる。
    pub fn push_high(&mut self, id: String, value: T) {
        self.insert(id, value, true);
    }

    fn insert(&mut self, id: String, value: T, high: bool) {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        self.by_id.entry(id.clone()).or_default().push(seq);
        if high {
            self.high.insert(seq);
        }
        self.entries.insert(seq, (id, value));
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = &T> {
        self.entries.values().map(|(_, v)| v)
    }

    /// 次に取り出すものの優先度と、入れた順の番号。番号はほかの待ち行列のものと比べられる。
    pub fn peek(&self, s: &Shown) -> Option<(Priority, u64)> {
        let earliest = |ids: &HashSet<String>| {
            ids.iter()
                .filter_map(|id| self.by_id.get(id)?.first().copied())
                .min()
        };
        let high = self
            .high
            .first()
            .copied()
            .into_iter()
            .chain(earliest(&s.opened))
            .min();
        if let Some(seq) = high {
            return Some((Priority::High, seq));
        }
        if let Some(seq) = earliest(&s.seen) {
            return Some((Priority::Normal, seq));
        }
        self.entries
            .first_key_value()
            .map(|(&seq, _)| (Priority::Low, seq))
    }

    pub fn take(&mut self, s: &Shown) -> Option<T> {
        let (_, seq) = self.peek(s)?;
        self.remove(seq)
    }

    /// f が true を返したものを取り除いて返す。
    pub fn remove_if(&mut self, mut f: impl FnMut(&T) -> bool) -> Vec<T> {
        let seqs: Vec<u64> = self
            .entries
            .iter()
            .filter(|(_, (_, v))| f(v))
            .map(|(&seq, _)| seq)
            .collect();
        seqs.into_iter()
            .filter_map(|seq| self.remove(seq))
            .collect()
    }

    fn remove(&mut self, seq: u64) -> Option<T> {
        let (id, value) = self.entries.remove(&seq)?;
        self.high.remove(&seq);
        if let Some(seqs) = self.by_id.get_mut(&id) {
            seqs.retain(|&x| x != seq);
            if seqs.is_empty() {
                self.by_id.remove(&id);
            }
        }
        Some(value)
    }
}
