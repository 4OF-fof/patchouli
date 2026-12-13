//! details と inspect。素材をプラグインに渡し、結果をライブラリの写しに残す。
//! 写しにないものと、ファイルかプラグインの版が変わったものを、裏で 1 つずつ作り直す。
//! inspect は applies で素材に節を足すかを決め、read.metadata を持つプラグインは名前・タグ・メモ・置き場が変わったときにも決め直す。
//! URL の details は、詳細を開くたびに裏で取り直す。

use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use serde::Serialize;

use crate::Core;
use crate::background::{self, Policy, Scene};
use crate::library::cache::{Cache, Saved, Sig};
use crate::library::{Library, StoredItem};
use crate::link;
use crate::ops::Refs;
use crate::plugin::api::{info_in, info_of};
use crate::plugin::{Detailed, Inspected, ItemInfo, Part, Registry, Row, Runner, runtime};
use crate::priority::{self, Priority};
use crate::session::with_session;
use crate::thumb::fnv;

/// 結果の種類。写しの kind に入れる。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Kind {
    Details,
    Inspect,
}

impl Kind {
    fn key(self) -> &'static str {
        match self {
            Kind::Details => "details",
            Kind::Inspect => "inspect",
        }
    }
}

/// 本体がページの OGP から作る URL の details の、写しの plugin。
const CORE: &str = "";

/// 渡す素材。
#[derive(Clone)]
pub struct Subject {
    id: String,
    path: PathBuf,
    ext: String,
    /// ショートカットのリンク先。
    url: Option<String>,
    info: ItemInfo,
}

impl Subject {
    pub fn of(l: &Library, it: StoredItem) -> Subject {
        Subject::with(it, |it| info_of(l, it))
    }

    fn with(it: StoredItem, info: impl FnOnce(StoredItem) -> ItemInfo) -> Subject {
        Subject {
            id: it.id.clone(),
            path: it.file.clone(),
            ext: it.ext.clone(),
            url: it.url.clone(),
            info: info(it),
        }
    }

    /// items の get で読める名前・タグ・メモ・URL・置き場の印。
    fn meta(&self) -> u64 {
        let i = &self.info;
        let tags = i.tags.join("\u{1f}");
        let folder = i
            .folder
            .as_ref()
            .map(|(id, _, path)| format!("{id}\u{1f}{path}"));
        fnv(&[
            i.name.as_bytes(),
            &[0],
            tags.as_bytes(),
            &[0],
            i.memo.as_bytes(),
            &[0],
            i.url.as_deref().unwrap_or_default().as_bytes(),
            &[0],
            folder.as_deref().unwrap_or_default().as_bytes(),
        ])
    }
}

/// 素材に作っておく結果 1 つ。
struct Want {
    kind: Kind,
    /// 受け持つプラグインの ID。本体が作る URL の details は CORE。
    plugin: String,
    /// 受け持つプラグインの番号。本体が作るものは None。
    index: Option<usize>,
    /// URL の details のときのリンク先。
    url: Option<String>,
    /// ファイルとプラグインの版の印。
    sig: String,
    /// applies を呼び直すかを決める印。sig に、read.metadata を持つ inspect は名前などの印を足す。
    cond: String,
}

impl Want {
    /// 写しの結果がいまのものか。made は結果の中身があるか。
    fn fresh(&self, sig: &str, cond: &str, applies: bool, made: bool) -> bool {
        match self.kind {
            Kind::Details => sig == self.sig && made,
            Kind::Inspect => cond == self.cond && (!applies || made),
        }
    }

    fn is(&self, plugin: &str, kind: &str) -> bool {
        self.plugin == plugin && self.kind.key() == kind
    }
}

/// s に作っておく結果。file はファイルの更新日時。
fn wants(reg: &Registry, s: &Subject, file: f64) -> Vec<Want> {
    let mut out = Vec::new();
    let details = |plugin: String, index: Option<usize>, owner: String, url: Option<String>| {
        let sig = format!("{owner}|{file}");
        Want {
            kind: Kind::Details,
            plugin,
            index,
            url,
            cond: sig.clone(),
            sig,
        }
    };
    if reg.by_link(&s.ext, Part::Details) {
        if let Some(url) = s.url.clone() {
            out.push(match reg.link_wasm(&url, runtime::Role::LinkDetails) {
                Some(i) => details(
                    reg.plugin_id(i).to_owned(),
                    Some(i),
                    reg.result_sig(i),
                    Some(url),
                ),
                None => details(CORE.to_owned(), None, "core".to_owned(), Some(url)),
            });
        }
    } else if let Some((i, _)) = reg.slot(&s.ext, Part::Details) {
        out.push(details(
            reg.plugin_id(i).to_owned(),
            Some(i),
            reg.result_sig(i),
            None,
        ));
    }
    for i in reg.inspectors(&s.ext) {
        let sig = format!("{}|{file}", reg.result_sig(i));
        let cond = if reg.reads_metadata(i) {
            format!("{sig}|{:016x}", s.meta())
        } else {
            sig.clone()
        };
        out.push(Want {
            kind: Kind::Inspect,
            plugin: reg.plugin_id(i).to_owned(),
            index: Some(i),
            url: None,
            sig,
            cond,
        });
    }
    out
}

struct Task {
    session: u64,
    item: Subject,
    kind: Kind,
    plugin: String,
    /// 開いた素材の URL の details。前に読んだページを使わずに取り直し、終わったら画面に知らせる。
    tell: bool,
}

type TaskKey = (String, String, Kind);

struct Queue {
    order: VecDeque<TaskKey>,
    tasks: HashMap<TaskKey, Task>,
    stop: Arc<AtomicBool>,
}

impl Queue {
    fn new() -> Queue {
        Queue {
            order: VecDeque::new(),
            tasks: HashMap::new(),
            stop: Arc::new(AtomicBool::new(false)),
        }
    }
}

static QUEUE: LazyLock<Mutex<Queue>> = LazyLock::new(|| Mutex::new(Queue::new()));
/// いま渡しているものの ID。
static RUNNING: Mutex<Option<String>> = Mutex::new(None);
static WORKING: AtomicBool = AtomicBool::new(false);

/// 開いているライブラリのうち、結果がないか古いものを待ち行列に入れる。
pub fn plan(core: &Core) {
    plan_rows(core, None);
}

/// ids の素材のうち、結果がないか古いものを待ち行列に入れる。
pub fn plan_ids(core: &Core, ids: &[String]) {
    if !ids.is_empty() {
        plan_rows(core, Some(ids));
    }
}

fn plan_rows(core: &Core, ids: Option<&[String]>) {
    let Ok((session, reg, cache)) = with_session(core.current(), |s| {
        Ok((s.id, Arc::clone(&s.plugins), s.lib.cache()))
    }) else {
        return;
    };
    let found = match ids {
        Some(ids) => cache
            .rows_by_id(ids)
            .and_then(|rows| Ok((rows, cache.result_marks_for(ids)?, cache.folders()?))),
        None => cache.rows().and_then(|rows| {
            Ok((
                rows.into_values().collect(),
                cache.result_marks()?,
                cache.folders()?,
            ))
        }),
    };
    let (rows, mut marks, folders) = match found {
        Ok(x) => x,
        Err(e) => {
            log::warn!("details と inspect に渡すものを決められない: {e}");
            return;
        }
    };
    let refs = Refs::new(&folders);
    let mut tasks = Vec::new();
    let mut stale = Vec::new();
    for r in rows.into_iter().filter(|r| !r.item.note) {
        let file = r.sig.file();
        let item = Subject::with(r.item, |it| info_in(&refs, it));
        let ws = wants(&reg, &item, file);
        let saved = marks.remove(&item.id).unwrap_or_default();
        for m in saved
            .iter()
            .filter(|m| !ws.iter().any(|w| w.is(&m.plugin, &m.kind)))
        {
            stale.push((item.id.clone(), m.plugin.clone(), m.kind.clone()));
        }
        for w in ws {
            let fresh = saved
                .iter()
                .find(|m| w.is(&m.plugin, &m.kind))
                .is_some_and(|m| w.fresh(&m.sig, &m.cond, m.applies, m.made));
            if !fresh {
                tasks.push(Task {
                    session,
                    item: item.clone(),
                    kind: w.kind,
                    plugin: w.plugin,
                    tell: false,
                });
            }
        }
    }
    if let Err(e) = cache.drop_results(&stale) {
        log::warn!("受け持つものがいなくなった結果を消せない: {e}");
    }
    enqueue(core, tasks);
}

/// tasks を待ち行列に入れて、動かしていなければ動かす。
fn enqueue(core: &Core, tasks: Vec<Task>) {
    if tasks.is_empty() {
        return;
    }
    if let Ok(mut q) = QUEUE.lock() {
        if q.stop.load(Ordering::Acquire) {
            q.stop = Arc::new(AtomicBool::new(false));
        }
        for mut t in tasks {
            let key = (t.item.id.clone(), t.plugin.clone(), t.kind);
            // 待っている間に名前やタグが変わったものは、新しいほうで置き換える
            match q.tasks.entry(key.clone()) {
                Entry::Occupied(mut e) => {
                    t.tell |= e.get().tell;
                    e.insert(t);
                }
                Entry::Vacant(e) => {
                    e.insert(t);
                    q.order.push_back(key);
                }
            }
        }
    }
    crate::news::work_changed();
    if !WORKING.swap(true, Ordering::AcqRel) {
        let core = core.clone();
        background::spawn(&WORK, move || work(&core));
    }
}

/// 待っているものと、いま渡しているものの ID。
pub fn pending() -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    if let Some(id) = RUNNING.lock().ok().and_then(|r| r.clone())
        && seen.insert(id.clone())
    {
        out.push(id);
    }
    if let Ok(q) = QUEUE.lock() {
        for k in &q.order {
            if seen.insert(k.0.clone()) {
                out.push(k.0.clone());
            }
        }
    }
    out
}

/// 待っているものを捨て、動いている details と inspect を止める。
pub fn stop() {
    if let Ok(mut q) = QUEUE.lock() {
        q.order.clear();
        q.tasks.clear();
        q.stop.store(true, Ordering::Release);
    }
    crate::news::work_changed();
}

/// details と inspect を作る裏の処理。プラグインを読み直すときは、頼まれたら作り終えるのを待つ。
pub static WORK: background::Kind = background::Kind {
    stop: |_| stop(),
    policy: |s| match s {
        Scene::Plugins { wait: true } => Policy::Wait,
        Scene::Plugins { wait: false } | Scene::Library => Policy::Stop,
        Scene::Exit => Policy::Keep,
    },
};

/// 優先度の高い素材を先にする。同じ優先度なら、1 つのプラグインの重い処理がほかを待たせないよう、
/// いちばん前に渡したプラグインのものにする。開いた素材の URL の details はいちばん先にする。
fn work(core: &Core) {
    let mut runner: Option<Runner> = None;
    let mut served: HashMap<String, u64> = HashMap::new();
    let mut tick = 0;
    loop {
        let next = QUEUE.lock().ok().and_then(|mut q| {
            let key = {
                let Queue { order, tasks, .. } = &mut *q;
                priority::take(order, |s, k| {
                    let t = &tasks[k];
                    let p = if t.tell {
                        Priority::High
                    } else {
                        s.of(&t.item.id)
                    };
                    (p, served.get(&t.plugin).copied().unwrap_or(0))
                })?
            };
            let task = q.tasks.remove(&key)?;
            Some((task, Arc::clone(&q.stop)))
        });
        if let Some((t, _)) = &next {
            tick += 1;
            served.insert(t.plugin.clone(), tick);
        }
        let Some((task, stop)) = next else {
            WORKING.store(false, Ordering::Release);
            let more = QUEUE.lock().is_ok_and(|q| !q.order.is_empty());
            if more && !WORKING.swap(true, Ordering::AcqRel) {
                continue;
            }
            return;
        };
        if let Ok(mut r) = RUNNING.lock() {
            *r = Some(task.item.id.clone());
        }
        crate::news::work_changed();
        run(core, &mut runner, &task, &stop);
        if let Ok(mut r) = RUNNING.lock() {
            *r = None;
        }
        crate::news::work_changed();
    }
}

/// 画面に知らせる、取り直した URL の details。
#[derive(Serialize)]
struct News<'a> {
    id: &'a str,
    rows: &'a [Row],
}

fn run(core: &Core, runner: &mut Option<Runner>, task: &Task, stop: &Arc<AtomicBool>) {
    let Ok(Some((reg, cache))) = with_session(core.current(), |s| {
        Ok((s.id == task.session).then(|| (Arc::clone(&s.plugins), s.lib.cache())))
    }) else {
        return;
    };
    let file = Sig::of(&task.item.path, false).file();
    let Some(w) = wants(&reg, &task.item, file)
        .into_iter()
        .find(|w| w.kind == task.kind && w.plugin == task.plugin)
    else {
        return;
    };
    let r = match runner {
        Some(r) if Arc::ptr_eq(r.registry(), &reg) => r,
        _ => runner.insert(Runner::new(Arc::clone(&reg))),
    };
    r.set_stop(Arc::clone(stop));
    let made = cache.results(&task.item.id).and_then(|saved| {
        let prev = saved.into_iter().find(|x| w.is(&x.plugin, &x.kind));
        make(r, &cache, &task.item, &w, prev, task.tell)
    });
    match made {
        Ok(saved) => {
            if task.tell
                && let Some(d) = detailed(&saved)
            {
                core.emit(
                    patchouli_proto::event::LIBRARY_CHANGED,
                    serde_json::json!({ "details": News {
                        id: &task.item.id,
                        rows: &d.rows,
                    } }),
                );
            }
        }
        Err(e) if !stop.load(Ordering::Acquire) => {
            log::warn!(
                "{} に失敗した（{}・{}）: {e}",
                w.kind.key(),
                w.index.map_or("本体", |i| reg.plugin_name(i)),
                task.item.path.display()
            );
        }
        Err(_) => {}
    }
}

/// w の結果を作って写しに残す。prev は前に残した結果。
/// refetch なら、URL の details は前に読んだページを使わずに取り直す。
fn make(
    r: &mut Runner,
    cache: &Cache,
    s: &Subject,
    w: &Want,
    prev: Option<Saved>,
    refetch: bool,
) -> Result<Saved, String> {
    let mut out = Saved {
        plugin: w.plugin.clone(),
        kind: w.kind.key().to_owned(),
        sig: w.sig.clone(),
        cond: w.cond.clone(),
        applies: true,
        json: None,
        text: None,
        filters: Vec::new(),
    };
    match (w.kind, w.index) {
        (Kind::Details, _) => {
            let d = details(r, s, w, refetch)?;
            out.json = Some(serde_json::to_string(&d).map_err(|e| e.to_string())?);
            out.filters = filters(&d.rows);
            out.text = d.text;
        }
        (Kind::Inspect, Some(i)) => {
            let prev = prev.filter(|p| p.sig == w.sig);
            out.applies = match &prev {
                Some(p) if p.cond == w.cond => p.applies,
                _ => r.applies(i, &s.ext, &s.path, Some(s.info.clone()))?,
            };
            if out.applies {
                match prev.filter(|p| p.applies && p.json.is_some()) {
                    Some(p) => {
                        out.json = p.json;
                        out.text = p.text;
                        out.filters = p.filters;
                    }
                    None => {
                        let x = r.inspect(i, &s.ext, &s.path)?;
                        out.json = Some(serde_json::to_string(&x).map_err(|e| e.to_string())?);
                        out.filters = x.as_ref().map(|x| filters(&x.rows)).unwrap_or_default();
                        out.text = x.and_then(|x| x.text);
                    }
                }
            }
        }
        (Kind::Inspect, None) => return Err("inspect に対応するプラグインがありません".into()),
    }
    cache.put_result(&s.id, &out)?;
    Ok(out)
}

/// 行に付いた絞り込みの値。段の名前と値の組で、同じ組は 1 つにする。
fn filters(rows: &[Row]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for r in rows {
        if let Some(v) = &r.filter
            && !out.iter().any(|(l, x)| *l == r.label && x == v)
        {
            out.push((r.label.clone(), v.clone()));
        }
    }
    out
}

fn details(r: &mut Runner, s: &Subject, w: &Want, refetch: bool) -> Result<Detailed, String> {
    let none = || Err("details に対応するプラグインがありません".to_owned());
    match (&w.url, w.index) {
        (Some(url), Some(_)) => r.link_details(url).unwrap_or_else(none),
        (Some(url), None) => {
            let page = if refetch {
                link::refetch(url)?
            } else {
                link::page(url)?
            };
            Ok(Detailed {
                rows: link::rows(&page)
                    .into_iter()
                    .map(|(label, value)| Row {
                        label,
                        value,
                        filter: None,
                    })
                    .collect(),
                text: None,
            })
        }
        (None, _) => r.details(&s.ext, &s.path).unwrap_or_else(none),
    }
}

fn detailed(s: &Saved) -> Option<Detailed> {
    serde_json::from_str(s.json.as_deref()?).ok()
}

/// 詳細欄に出す、プラグインの details の行。写しにあればそれを使い、なければその場で作って残す。
/// URL の details は写しにあればそれを返し、裏で取り直して終わったら画面に知らせる。
pub fn details_rows(
    core: &Core,
    r: &mut Runner,
    cache: &Cache,
    s: &Subject,
) -> Result<Vec<Row>, String> {
    let reg = Arc::clone(r.registry());
    let file = Sig::of(&s.path, false).file();
    let Some(w) = wants(&reg, s, file)
        .into_iter()
        .find(|w| w.kind == Kind::Details)
    else {
        return Ok(Vec::new());
    };
    let prev = cache
        .results(&s.id)?
        .into_iter()
        .find(|x| w.is(&x.plugin, &x.kind));
    let kept = prev
        .as_ref()
        .filter(|x| w.fresh(&x.sig, &x.cond, x.applies, x.json.is_some()))
        .and_then(detailed);
    if let Some(d) = kept {
        if w.url.is_some() {
            refresh(core, s.clone(), w.plugin);
        }
        return Ok(d.rows);
    }
    let saved = make(r, cache, s, &w, prev, false)?;
    Ok(detailed(&saved).map(|d| d.rows).unwrap_or_default())
}

/// s の URL の details を、待ち行列の先頭に入れて取り直す。
fn refresh(core: &Core, s: Subject, plugin: String) {
    let Ok(session) = with_session(core.current(), |x| Ok(x.id)) else {
        return;
    };
    enqueue(
        core,
        vec![Task {
            session,
            item: s,
            kind: Kind::Details,
            plugin,
            tell: true,
        }],
    );
}

/// 詳細欄に出す節 1 つ。
#[derive(Serialize)]
pub struct Section {
    pub plugin: String,
    pub name: String,
    pub rows: Vec<Row>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

/// 素材の詳細欄に出す inspect の節。写しにあればそれを使い、なければその場で作って残す。
/// applies が false を返した素材には出さない。
pub fn sections(r: &mut Runner, cache: &Cache, s: &Subject) -> Result<Vec<Section>, String> {
    let reg = Arc::clone(r.registry());
    let mut saved = cache.results(&s.id)?;
    let file = Sig::of(&s.path, false).file();
    let mut out = Vec::new();
    for w in wants(&reg, s, file)
        .into_iter()
        .filter(|w| w.kind == Kind::Inspect)
    {
        let prev = saved
            .iter()
            .position(|x| w.is(&x.plugin, &x.kind))
            .map(|at| saved.swap_remove(at));
        let got = match prev {
            Some(x) if w.fresh(&x.sig, &x.cond, x.applies, x.json.is_some()) => x,
            prev => match make(r, cache, s, &w, prev, false) {
                Ok(x) => x,
                Err(e) => {
                    log::warn!(
                        "inspect に失敗した（{}・{}）: {e}",
                        w.plugin,
                        s.path.display()
                    );
                    continue;
                }
            },
        };
        let shown = got
            .json
            .as_deref()
            .filter(|_| got.applies)
            .and_then(|j| serde_json::from_str::<Option<Inspected>>(j).ok())
            .flatten();
        if let (Some(x), Some(i)) = (shown, w.index) {
            out.push(Section {
                plugin: w.plugin.clone(),
                name: reg.plugin_name(i).to_owned(),
                rows: x.rows,
                data: x.data,
            });
        }
    }
    Ok(out)
}
