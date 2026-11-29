//! page の job。プラグインの列ごとに待ち行列を持ち、列ごとに 1 つずつ順に動かす。列どうしは同時に動く。
//! 状態が変わるたびに plugin-jobs、失敗したら job-failed で画面に知らせる。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::Serialize;

use crate::Core;
use crate::library::Place;
use crate::plugin::api::menu::{add_from_job, named};
use crate::plugin::api::{env_of, info_of};
use crate::plugin::{JobCtx, JobSink, Runner, TargetFile};
use crate::session::with_session;

/// 終わった job を、プラグインの列ごとに残しておく数。
const KEEP: usize = 20;
/// 進み具合を知らせる間隔の下限。
const EMIT_GAP: Duration = Duration::from_millis(100);
/// 1 つのプラグインで、待っているか動いている job を持てる列の数。既定の列を含む。
const LANES: usize = 4;
/// 列の名前の長さの上限。
const LANE_LEN: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Waiting,
    Running,
    Done,
    Failed,
    Stopped,
}

impl State {
    fn finished(self) -> bool {
        matches!(self, State::Done | State::Failed | State::Stopped)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobStatus {
    pub id: u64,
    pub plugin: String,
    /// プラグインの名前。
    pub label: String,
    pub name: String,
    /// 列の名前。既定の列なら none。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lane: Option<String>,
    pub state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f32>,
    pub text: String,
    /// 途中の画像の data URL。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// 取り込んだ項目の ID。
    pub items: Vec<String>,
}

struct Entry {
    status: JobStatus,
    session: u64,
    args: String,
    /// WASM に task の targets で渡す項目の ID。
    targets: Vec<String>,
    place: Place,
    stop: Arc<AtomicBool>,
}

/// プラグインとその列。
type LaneKey = (String, Option<String>);

struct Board {
    entries: Vec<Entry>,
    /// job を動かしているスレッドがある列。
    working: Vec<LaneKey>,
    emitted: Option<Instant>,
    /// 間引いた進み具合を、あとで知らせる予定があるか。
    deferred: bool,
}

static BOARD: Mutex<Board> = Mutex::new(Board {
    entries: Vec::new(),
    working: Vec::new(),
    emitted: None,
    deferred: false,
});
static NEXT: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
struct JobFailed<'a> {
    plugin: &'a str,
    name: &'a str,
    message: &'a str,
}

fn board() -> std::sync::MutexGuard<'static, Board> {
    BOARD
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// すべての job の状態。古いものから。
pub fn list() -> Vec<JobStatus> {
    board().entries.iter().map(|e| e.status.clone()).collect()
}

/// 待っているものと動いているものの数。
pub fn active() -> usize {
    board()
        .entries
        .iter()
        .filter(|e| !e.status.state.finished())
        .count()
}

fn emit(core: &Core) {
    core.emit("plugin-jobs", list());
}

/// 終わったものを、プラグインの列ごとに新しいほうから KEEP 件だけ残す。
fn trim(b: &mut Board) {
    let drop: Vec<bool> = {
        let mut seen: HashMap<(&str, Option<&str>), usize> = HashMap::new();
        let mut drop: Vec<bool> = b
            .entries
            .iter()
            .rev()
            .map(|e| {
                if !e.status.state.finished() {
                    return false;
                }
                let n = seen
                    .entry((&e.status.plugin, e.status.lane.as_deref()))
                    .or_default();
                *n += 1;
                *n > KEEP
            })
            .collect();
        drop.reverse();
        drop
    };
    let mut drop = drop.into_iter();
    b.entries.retain(|_| !drop.next().unwrap_or(false));
}

/// 列の名前に使えるのは、英数字と「- _」だけ。先頭は英数字。
fn check_lane(lane: &str) -> Result<(), String> {
    let ok = (1..=LANE_LEN).contains(&lane.len())
        && lane
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && lane
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric());
    if ok {
        Ok(())
    } else {
        Err(format!(
            "列の名前「{lane}」は使えません。英数字と「-」「_」で {LANE_LEN} 文字までにし、英数字で始めてください"
        ))
    }
}

/// plugin の job の name を列 lane（none なら既定の列）の待ち行列に入れる。作ったものは place に置く。
/// targets の項目は WASM が task の targets で受け取る。
pub fn start(
    core: &Core,
    plugin: String,
    name: String,
    args: String,
    place: Place,
    lane: Option<String>,
    targets: Vec<String>,
) -> Result<u64, String> {
    if let Some(l) = &lane {
        check_lane(l)?;
    }
    let (session, label) = with_session(core.current(), |s| {
        let i = s.plugins.page_wasm(&plugin, true)?;
        for id in &targets {
            s.lib.file(id)?;
        }
        Ok((s.id, s.plugins.plugin_name(i).to_owned()))
    })?;
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let key = (plugin.clone(), lane.clone());
    let spawn = {
        let mut b = board();
        let mut busy: Vec<&Option<String>> = b
            .entries
            .iter()
            .filter(|e| e.status.plugin == plugin && !e.status.state.finished())
            .map(|e| &e.status.lane)
            .collect();
        busy.sort();
        busy.dedup();
        if !busy.contains(&&lane) && busy.len() >= LANES {
            return Err(format!("job を同時に動かせる列は {LANES} つまでです"));
        }
        b.entries.push(Entry {
            status: JobStatus {
                id,
                plugin,
                label,
                name,
                lane,
                state: State::Waiting,
                value: None,
                text: String::new(),
                preview: None,
                result: None,
                error: None,
                items: Vec::new(),
            },
            session,
            args,
            targets,
            place,
            stop: Arc::new(AtomicBool::new(false)),
        });
        trim(&mut b);
        let spawn = !b.working.contains(&key);
        if spawn {
            b.working.push(key.clone());
        }
        spawn
    };
    emit(core);
    if spawn {
        let core = core.clone();
        std::thread::spawn(move || work(&core, &key));
    }
    Ok(id)
}

/// 待っているものは外し、動いているものには止めるよう頼む。
pub fn stop(core: &Core, id: u64) -> Result<(), String> {
    {
        let mut b = board();
        let e = b
            .entries
            .iter_mut()
            .find(|e| e.status.id == id)
            .ok_or("job が見つかりません")?;
        match e.status.state {
            State::Waiting => e.status.state = State::Stopped,
            State::Running => e.stop.store(true, Ordering::Relaxed),
            _ => {}
        }
    }
    emit(core);
    Ok(())
}

/// すべての job を止める。プラグインを読み直すときとアプリを終えるときに使う。
pub fn stop_all(core: &Core) {
    let any = {
        let mut b = board();
        let mut any = false;
        for e in &mut b.entries {
            match e.status.state {
                State::Waiting => e.status.state = State::Stopped,
                State::Running => e.stop.store(true, Ordering::Relaxed),
                _ => continue,
            }
            any = true;
        }
        any
    };
    if any {
        emit(core);
    }
}

/// 動いている job が終わるまで、limit まで待つ。
pub fn wait(limit: Duration) {
    let begun = Instant::now();
    while !board().working.is_empty() && begun.elapsed() < limit {
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// 次に動かすもの。
struct Next {
    id: u64,
    name: String,
    args: String,
    targets: Vec<String>,
    place: Place,
    session: u64,
    stop: Arc<AtomicBool>,
}

fn work(core: &Core, key: &LaneKey) {
    let (plugin, lane) = key;
    loop {
        let next = {
            let mut b = board();
            let found = b.entries.iter_mut().find(|e| {
                e.status.plugin == *plugin
                    && e.status.lane == *lane
                    && e.status.state == State::Waiting
            });
            match found {
                Some(e) => {
                    e.status.state = State::Running;
                    Next {
                        id: e.status.id,
                        name: e.status.name.clone(),
                        args: e.args.clone(),
                        targets: e.targets.clone(),
                        place: e.place.clone(),
                        session: e.session,
                        stop: Arc::clone(&e.stop),
                    }
                }
                None => {
                    b.working.retain(|k| k != key);
                    return;
                }
            }
        };
        emit(core);
        let r = run(core, plugin, &next);
        let failed = {
            let mut b = board();
            let mut failed = None;
            if let Some(e) = b.entries.iter_mut().find(|e| e.status.id == next.id) {
                let s = &mut e.status;
                s.preview = None;
                if next.stop.load(Ordering::Relaxed) {
                    s.state = State::Stopped;
                } else {
                    match r {
                        Ok(result) => {
                            s.state = State::Done;
                            s.result = result;
                        }
                        Err(e) => {
                            s.state = State::Failed;
                            failed = Some((s.label.clone(), s.name.clone(), e.clone()));
                            s.error = Some(e);
                        }
                    }
                }
            }
            trim(&mut b);
            failed
        };
        emit(core);
        if let Some((label, name, message)) = failed {
            log::warn!("job に失敗した（{label}・{name}）: {message}");
            core.emit(
                "job-failed",
                JobFailed {
                    plugin: &label,
                    name: &name,
                    message: &message,
                },
            );
        }
    }
}

fn run(core: &Core, plugin: &str, job: &Next) -> Result<Option<String>, String> {
    let (reg, thumbs, found) = with_session(core.current(), |s| {
        if s.id != job.session {
            return Err("ライブラリを開き直したため、実行できませんでした".into());
        }
        let found = job
            .targets
            .iter()
            .map(|id| {
                let (path, ext, note) = s.lib.file(id)?;
                let info = s.lib.stored(id)?.map(|it| info_of(&s.lib, it));
                Ok((path.to_owned(), ext, note, info))
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok((Arc::clone(&s.plugins), s.thumbs.clone(), found))
    })?;
    let files: Vec<TargetFile> = found
        .iter()
        .map(|(path, ext, note, info)| TargetFile {
            ext,
            note: *note,
            path,
            info: info.clone(),
        })
        .collect();
    let mut runner = Runner::new(reg);
    runner.set_env(Some(env_of(core, &thumbs)));
    let sink = Arc::new(Sink {
        core: core.clone(),
        id: job.id,
        session: job.session,
        place: job.place.clone(),
    });
    let ctx = JobCtx {
        sink,
        stop: Arc::clone(&job.stop),
    };
    runner.job(plugin, &job.name, &job.args, &files, ctx)
}

/// job が作ったものと進み具合を受け取り、画面に知らせる。
struct Sink {
    core: Core,
    id: u64,
    session: u64,
    place: Place,
}

impl Sink {
    fn same_session(&self) -> Result<(), String> {
        if with_session(self.core.current(), |s| Ok(s.id == self.session))? {
            Ok(())
        } else {
            Err("ライブラリを開き直したため、取り込めませんでした".into())
        }
    }

    fn add(&self, notes: Vec<(String, String)>, assets: Vec<PathBuf>) -> Result<(), String> {
        self.same_session()?;
        let items = add_from_job(&self.core, &self.place, notes, assets)?;
        if let Some(e) = board().entries.iter_mut().find(|e| e.status.id == self.id) {
            e.status.items.extend(items.into_iter().map(|it| it.id));
        }
        emit(&self.core);
        Ok(())
    }
}

impl JobSink for Sink {
    fn progress(&self, value: Option<f32>, text: String, preview: Option<Vec<u8>>) {
        let preview = preview.as_deref().and_then(data_url);
        let now = Instant::now();
        let (due, defer) = {
            let mut b = board();
            if let Some(e) = b.entries.iter_mut().find(|e| e.status.id == self.id) {
                e.status.value = value;
                e.status.text = text;
                if preview.is_some() {
                    e.status.preview = preview;
                }
            }
            let since = b.emitted.map(|t| now.duration_since(t));
            let due = since.is_none_or(|d| d >= EMIT_GAP);
            if due {
                b.emitted = Some(now);
            }
            let defer = since.filter(|_| !due && !b.deferred);
            if defer.is_some() {
                b.deferred = true;
            }
            (due, defer)
        };
        if due {
            emit(&self.core);
        } else if let Some(since) = defer {
            // 続けて届いた最後の進み具合が、次の知らせまで画面に出ないままにならないよう、間引いた分をあとで知らせる
            let core = self.core.clone();
            std::thread::spawn(move || {
                std::thread::sleep(EMIT_GAP.saturating_sub(since));
                {
                    let mut b = board();
                    b.deferred = false;
                    b.emitted = Some(Instant::now());
                }
                emit(&core);
            });
        }
    }

    fn import(&self, path: PathBuf, name: Option<String>) -> Result<(), String> {
        let mut failed = Vec::new();
        let path = named(path, name, &mut failed);
        for e in failed {
            log::warn!("job で作ったファイルの名前を変えられない: {e}");
        }
        self.add(Vec::new(), vec![path])
    }

    fn note(&self, name: String, body: String) -> Result<(), String> {
        self.add(vec![(name, body)], Vec::new())
    }
}

/// 画面に渡す途中の画像。PNG・JPEG・WebP だけを渡す。
fn data_url(b: &[u8]) -> Option<String> {
    let mime = if b.starts_with(b"\x89PNG") {
        "image/png"
    } else if b.starts_with(&[0xff, 0xd8]) {
        "image/jpeg"
    } else if b.len() > 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        "image/webp"
    } else {
        return None;
    };
    Some(format!("data:{mime};base64,{}", STANDARD.encode(b)))
}
