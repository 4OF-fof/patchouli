//! コアの裏の処理の一覧。ライブラリと種類ごとに進み具合と失敗を数え、コアの窓に見せて、止める・やり直すを受ける。
//! 待ち行列を持つ処理（サムネイル・波形・inspect・フック）は、待っている数から進み具合を数える。
//! そのほかの処理（ベクトル・タグの候補・取り込み・完全な削除）は begin で一覧に出し、手放すと履歴に移す。
//! アプリからの頼み（work.request）は優先度に入れ、待っている処理のうち頼まれた項目を先にする。

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::Core;
use crate::plugin::Part;
use crate::plugin::api::manage::{Work, plugin_work, stop_plugin_work};

/// conn が core のライブラリで ids を先に処理するよう頼む。high は開いている素材として、そのほかは見えている素材として扱う。
/// 同じ接続の前の頼みは置き換える。core は 1 つのライブラリに絞ったもの。
pub fn request(core: &Core, conn: u64, ids: &[String], high: bool) {
    if let Some(library) = core.library_id() {
        crate::priority::request(library, conn, ids, high);
    }
}

/// core のライブラリの、処理の種類ごとの待っているか動いている項目の ID。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn snapshot(core: &Core) -> Value {
    serde_json::to_value(plugin_work(core)).unwrap_or_else(|_| json!({}))
}

/// work の知らせの欄。Work の欄と同じ順に並べる。
const LISTS: [&str; 4] = ["thumbnails", "quietThumbnails", "waveforms", "inspections"];

/// ライブラリごとの、前に知らせた ID。
static SENT: Mutex<BTreeMap<String, [HashSet<String>; 4]>> = Mutex::new(BTreeMap::new());

/// 開いているライブラリごとの work の知らせ。種類ごとの数と、前に知らせたときから増えた ID・減った ID を載せる。
/// 開いているライブラリがなければ、core に空のものを 1 つ返す。
pub fn news(core: &Core) -> Vec<(Core, Value)> {
    let libraries = core.libraries();
    let mut sent = SENT.lock().unwrap_or_else(PoisonError::into_inner);
    sent.retain(|l, _| libraries.iter().any(|at| at.library_id() == Some(l)));
    if libraries.is_empty() {
        return vec![(
            core.clone(),
            changes(&mut Default::default(), plugin_work(core)),
        )];
    }
    libraries
        .into_iter()
        .filter_map(|at| {
            let library = at.library_id()?.to_owned();
            let data = changes(sent.entry(library).or_default(), plugin_work(&at));
            Some((at, data))
        })
        .collect()
}

fn changes(before: &mut [HashSet<String>; 4], w: Work) -> Value {
    let mut out = serde_json::Map::new();
    out.insert("checking".into(), json!(w.checking));
    let lists = [w.thumbnails, w.quiet_thumbnails, w.waveforms, w.inspections];
    for ((name, now), was) in LISTS.into_iter().zip(lists).zip(before.iter_mut()) {
        let now: HashSet<String> = now.into_iter().collect();
        let entry = json!({
            "count": now.len(),
            "added": now.difference(was).collect::<Vec<_>>(),
            "removed": was.difference(&now).collect::<Vec<_>>(),
        });
        out.insert(name.into(), entry);
        *was = now;
    }
    Value::Object(out)
}

/// 処理の種類。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Thumbnail,
    Waveform,
    Inspect,
    Vector,
    Suggest,
    Import,
    Trash,
}

impl Kind {
    fn key(self) -> &'static str {
        match self {
            Kind::Thumbnail => "thumbnail",
            Kind::Waveform => "waveform",
            Kind::Inspect => "inspect",
            Kind::Vector => "vector",
            Kind::Suggest => "suggest",
            Kind::Import => "import",
            Kind::Trash => "trash",
        }
    }

    fn retryable(self) -> bool {
        matches!(
            self,
            Kind::Thumbnail | Kind::Waveform | Kind::Inspect | Kind::Vector | Kind::Trash
        )
    }
}

/// 履歴に残す数。
const HISTORY: usize = 30;

struct Run {
    library: String,
    kind: Kind,
    /// begin で始めたもの。待ち行列から数えるものは false
    counted: bool,
    done: usize,
    total: usize,
    /// 容量でも数えるときの、済んだ大きさと全体の大きさ（バイト）
    done_bytes: u64,
    total_bytes: u64,
    /// やり直すときに使う、失敗した項目の ID
    failed: Vec<String>,
    /// 失敗した数と、最初の失敗の理由
    faults: usize,
    error: Option<String>,
    /// 止めるよう頼む印。None なら止められない
    stop: Option<Arc<AtomicBool>>,
    /// コアの窓から止めた
    canceled: bool,
}

impl Run {
    fn new(library: String, kind: Kind, counted: bool, total: usize) -> Run {
        Run {
            library,
            kind,
            counted,
            done: 0,
            total,
            done_bytes: 0,
            total_bytes: 0,
            failed: Vec::new(),
            faults: 0,
            error: None,
            stop: None,
            canceled: false,
        }
    }

    fn state(&self) -> &'static str {
        if self.canceled {
            "canceled"
        } else if self.faults > 0 {
            "failed"
        } else {
            "done"
        }
    }

    fn error_text(&self) -> Option<String> {
        match (self.faults, &self.error) {
            (0 | 1, e) => e.clone(),
            (n, Some(e)) => Some(format!("{n} 件で失敗しました（{e}）")),
            (n, None) => Some(format!("{n} 件で失敗しました")),
        }
    }

    fn item(&self, seq: u64, state: &str, at: Option<f64>) -> Value {
        json!({
            "id": format!("w{seq}"),
            "kind": self.kind.key(),
            "library": self.library,
            "done": self.done,
            "total": self.total,
            "doneBytes": self.done_bytes,
            "totalBytes": self.total_bytes,
            "state": state,
            "error": self.error_text(),
            "at": at,
            "cancelable": state == "running" && (!self.counted || self.stop.is_some()),
            "retry": state == "failed" && self.kind.retryable(),
        })
    }
}

struct Ended {
    seq: u64,
    run: Run,
    at: f64,
}

#[derive(Default)]
struct Track {
    runs: BTreeMap<u64, Run>,
    history: VecDeque<Ended>,
    seq: u64,
}

impl Track {
    fn start(&mut self, run: Run) -> u64 {
        self.seq += 1;
        self.runs.insert(self.seq, run);
        self.seq
    }

    fn queued(&mut self, library: &str, kind: Kind) -> u64 {
        let found = self
            .runs
            .iter()
            .find(|(_, r)| !r.counted && r.kind == kind && r.library == library)
            .map(|(s, _)| *s);
        found.unwrap_or_else(|| self.start(Run::new(library.to_owned(), kind, false, 0)))
    }

    fn end(&mut self, seq: u64) {
        let Some(run) = self.runs.remove(&seq) else {
            return;
        };
        // コアの窓から止めたもののほかに止まったもの（ライブラリを閉じた・作り直しを始めた）は、続きをあとで行うので履歴に残さない
        if !run.canceled && run.stop.as_ref().is_some_and(|s| s.load(Ordering::Relaxed)) {
            return;
        }
        self.history.push_front(Ended {
            seq,
            run,
            at: now_ms(),
        });
        self.history.truncate(HISTORY);
    }
}

static TRACK: Mutex<Option<Track>> = Mutex::new(None);

fn with_track<T>(f: impl FnOnce(&mut Track) -> T) -> T {
    let mut g = TRACK.lock().unwrap_or_else(PoisonError::into_inner);
    f(g.get_or_insert_with(Track::default))
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

fn seq_of(id: &str) -> Option<u64> {
    id.strip_prefix('w')?.parse().ok()
}

/// begin で始めた処理。手放すと履歴に移す。
pub struct Task {
    seq: u64,
}

/// core のライブラリで kind の処理を一覧に出す。total は分かっている数で、あとから add と steps で足せる。
/// stop を渡すと、コアの窓から止められる。処理の側で stop を見て終える。
pub fn begin(core: &Core, kind: Kind, total: usize, stop: Option<Arc<AtomicBool>>) -> Task {
    let library = core.library_id().unwrap_or_default().to_owned();
    let seq = with_track(|t| {
        t.start(Run {
            stop,
            ..Run::new(library, kind, true, total)
        })
    });
    crate::news::work_changed();
    Task { seq }
}

impl Task {
    pub fn add(&self, n: usize) {
        self.edit(|r| r.total += n);
    }

    pub fn advance(&self, n: usize) {
        self.edit(|r| r.done += n);
    }

    pub fn add_bytes(&self, n: u64) {
        self.edit(|r| r.total_bytes += n);
    }

    pub fn advance_bytes(&self, n: u64) {
        self.edit(|r| r.done_bytes += n);
    }

    /// 残りを途中で止められない段に入る。これより前にコアの窓から止めていたら false。
    pub fn settle(&self) -> bool {
        let go = with_track(|t| {
            let r = t.runs.get_mut(&self.seq)?;
            if !r.canceled {
                r.stop = None;
            }
            Some(!r.canceled)
        });
        crate::news::work_changed();
        go.unwrap_or(true)
    }

    /// items の数を総数に足し、1 つずつ渡す。次を取りに来たら、前のものを済んだ数に入れる。
    pub fn steps<'a, T: 'a>(&'a self, items: Vec<T>) -> impl Iterator<Item = T> + 'a {
        self.add(items.len());
        let mut items = items.into_iter();
        let mut given = false;
        std::iter::from_fn(move || {
            if given {
                self.advance(1);
            }
            let item = items.next();
            given = item.is_some();
            item
        })
    }

    /// 失敗した。id は、やり直すときに使う項目の ID。
    pub fn fail(&self, id: Option<&str>, error: &str) {
        self.edit(|r| {
            r.faults += 1;
            r.failed.extend(id.map(str::to_owned));
            r.error.get_or_insert_with(|| error.to_owned());
        });
    }

    fn edit(&self, f: impl FnOnce(&mut Run)) {
        with_track(|t| {
            if let Some(r) = t.runs.get_mut(&self.seq) {
                f(r);
            }
        });
        crate::news::work_changed();
    }
}

impl Drop for Task {
    fn drop(&mut self) {
        with_track(|t| t.end(self.seq));
        crate::news::work_changed();
    }
}

/// 待ち行列を持つ処理で、core のライブラリの id の項目が失敗した。
pub fn failed(core: &Core, kind: Kind, id: &str, error: &str) {
    let Some(library) = core.library_id() else {
        return;
    };
    with_track(|t| {
        let seq = t.queued(library, kind);
        if let Some(r) = t.runs.get_mut(&seq) {
            r.total = r.total.max(1);
            r.faults += 1;
            r.failed.push(id.to_owned());
            r.error.get_or_insert_with(|| error.to_owned());
        }
    });
    crate::news::work_changed();
}

/// 待ち行列の長さから、ライブラリと種類ごとの進み具合を数え直す。空になったものは履歴に移す。
/// 待っている数が減った分を済んだ数、増えた分を総数に足す。
pub fn track(core: &Core) -> Value {
    let mut lefts = Vec::new();
    let mut checking = Vec::new();
    for at in core.libraries() {
        let Some(library) = at.library_id() else {
            continue;
        };
        let w = plugin_work(&at);
        for (kind, list) in [
            (Kind::Thumbnail, &w.thumbnails),
            (Kind::Waveform, &w.waveforms),
            (Kind::Inspect, &w.inspections),
        ] {
            lefts.push((library.to_owned(), kind, list.len()));
        }
        if w.checking {
            checking.push(library.to_owned());
        }
    }
    with_track(|t| {
        // 閉じたライブラリの分は、開き直したら続きから行うので履歴に残さない
        t.runs
            .retain(|_, r| r.counted || lefts.iter().any(|(l, _, _)| *l == r.library));
        for (library, kind, left) in &lefts {
            let found = t
                .runs
                .iter()
                .any(|(_, r)| !r.counted && r.kind == *kind && r.library == *library);
            if *left == 0 && !found {
                continue;
            }
            let seq = t.queued(library, *kind);
            if let Some(r) = t.runs.get_mut(&seq) {
                if *left == 0 {
                    r.done = r.total;
                } else if *left > r.total - r.done {
                    r.total = r.done + left;
                } else {
                    r.done = r.total - left;
                }
            }
            if *left == 0 {
                t.end(seq);
            }
        }
        let mut running: Vec<Value> = t
            .runs
            .iter()
            .map(|(seq, r)| r.item(*seq, "running", None))
            .collect();
        running.extend(checking.iter().map(|library| {
            json!({ "id": format!("check:{library}"), "kind": "check", "library": library, "state": "running" })
        }));
        let history: Vec<Value> = t
            .history
            .iter()
            .map(|e| e.run.item(e.seq, e.run.state(), Some(e.at)))
            .collect();
        json!({ "running": running, "history": history })
    })
}

/// すべてのライブラリで動いている処理の数。
pub fn pending(core: &Core) -> usize {
    track(core)["running"].as_array().map_or(0, Vec::len)
}

/// 一覧の ID の処理を止める。
pub fn cancel(core: &Core, id: &str) -> Result<(), String> {
    let missing = || format!("処理「{id}」はありません");
    let seq = seq_of(id).ok_or_else(missing)?;
    let (library, kind, counted, stop) = with_track(|t| {
        let r = t.runs.get_mut(&seq)?;
        r.canceled |= r.counted && r.stop.is_some();
        Some((r.library.clone(), r.kind, r.counted, r.stop.clone()))
    })
    .ok_or_else(missing)?;
    if counted {
        stop.ok_or("この処理は中止できません")?
            .store(true, Ordering::Relaxed);
    } else {
        if let Some(at) = core.opened(&library) {
            match kind {
                Kind::Thumbnail => stop_plugin_work(&at, Some(Part::Thumbnail)),
                Kind::Waveform => stop_plugin_work(&at, Some(Part::Waveform)),
                Kind::Inspect => stop_plugin_work(&at, Some(Part::Inspect)),
                _ => {}
            }
        }
        with_track(|t| {
            if let Some(r) = t.runs.get_mut(&seq) {
                r.canceled = true;
            }
            t.end(seq);
        });
    }
    crate::news::work_changed();
    Ok(())
}

/// 履歴の ID の失敗した処理を、失敗した項目についてやり直す。
pub fn retry(core: &Core, id: &str) -> Result<(), String> {
    let refused = || format!("処理「{id}」はやり直せません");
    let seq = seq_of(id).ok_or_else(refused)?;
    let run = with_track(|t| {
        let i = t
            .history
            .iter()
            .position(|e| e.seq == seq && e.run.state() == "failed" && e.run.kind.retryable())?;
        t.history.remove(i).map(|e| e.run)
    })
    .ok_or_else(refused)?;
    crate::news::work_changed();
    let at = core
        .opened(&run.library)
        .ok_or("ライブラリが開かれていません")?;
    match run.kind {
        Kind::Thumbnail | Kind::Waveform => crate::thumb::api::remake(&at, &run.failed),
        Kind::Inspect => {
            crate::plugin::inspect::plan_ids(&at, &run.failed);
            Ok(())
        }
        Kind::Vector => {
            crate::ai::api::collect_current(&at);
            Ok(())
        }
        Kind::Trash => crate::library::api::purge_trashed(&at, Some(run.failed)),
        _ => Err(refused()),
    }
}
