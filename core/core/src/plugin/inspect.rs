//! details と inspect。素材をプラグインに渡し、結果をライブラリの写しに残す。
//! 写しにないものと、ファイルかプラグインの版が変わったものを、裏で作り直す。
//! inspect は applies で素材に節を足すかを決める。
//! URL の details は、詳細を開くたびに裏で取り直す。
//! 待ち行列はライブラリごとに持ち、サムネイルと同じ数の共有の係が作る。

use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;

use crate::Core;
use crate::background::{self, Policy, Scene};
use crate::library::StoredItem;
use crate::library::cache::{Cache, Saved, Sig};
use crate::link;
use crate::plugin::{Detailed, Inspected, Part, Registry, Row, Runner, Runners, runtime};
use crate::pool::{self, Pool};
use crate::priority::{self, Priority, Shown};
use crate::session::with_session;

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
}

impl Subject {
    pub fn of(it: StoredItem) -> Subject {
        Subject {
            id: it.id,
            path: it.file,
            ext: it.ext,
            url: it.url,
        }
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
    /// applies を呼び直すかを決める印。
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
        out.push(Want {
            kind: Kind::Inspect,
            plugin: reg.plugin_id(i).to_owned(),
            index: Some(i),
            url: None,
            cond: sig.clone(),
            sig,
        });
    }
    out
}

pub struct Task {
    session: u64,
    item: Subject,
    kind: Kind,
    plugin: String,
    /// 開いた素材の URL の details。前に読んだページを使わずに取り直し、終わったら画面に知らせる。
    tell: bool,
}

type TaskKey = (String, String, Kind);

#[derive(Default)]
pub struct Queue {
    /// プラグインごとの、待っているもの。
    lanes: HashMap<String, priority::Queue<TaskKey>>,
    tasks: HashMap<TaskKey, Task>,
    /// いま渡しているもの。
    running: Vec<TaskKey>,
    /// 渡している間に入れ直されたもの。同じものは前のものが終わるまで渡さない。
    held: Vec<TaskKey>,
    /// プラグインごとの、最後に渡した順番。
    served: HashMap<String, u64>,
    tick: u64,
}

impl Queue {
    /// 次に渡すもののプラグインと優先度。優先度の高い素材を先にする。同じ優先度なら、1 つのプラグインの重い処理がほかを待たせないよう、
    /// いちばん前に渡したプラグインのものにする。開いた素材の URL の details は、開いている素材と同じに扱う。
    fn next(&self, s: &Shown) -> Option<(&String, Priority)> {
        self.lanes
            .iter()
            .filter_map(|(plugin, lane)| {
                let (p, seq) = lane.peek(s)?;
                let served = self.served.get(plugin).copied().unwrap_or(0);
                Some(((p, served, seq), plugin))
            })
            .min_by_key(|(k, _)| *k)
            .map(|((p, _, _), plugin)| (plugin, p))
    }

    /// key をプラグインの待ち行列の後ろに入れる。渡している間は、終わるまで取っておく。
    fn wait(&mut self, key: TaskKey) {
        if self.running.contains(&key) {
            self.held.push(key);
            return;
        }
        let Some(t) = self.tasks.get(&key) else {
            return;
        };
        let lane = self.lanes.entry(key.1.clone()).or_default();
        if t.tell {
            lane.push_high(key.0.clone(), key);
        } else {
            lane.push(key.0.clone(), key);
        }
    }

    fn len(&self) -> usize {
        self.lanes.values().map(priority::Queue::len).sum::<usize>() + self.held.len()
    }
}

struct Inspections;

static POOL: Pool<Inspections> = Pool::new(Inspections);

impl pool::Work for Inspections {
    type Queue = Queue;
    type Job = Task;
    type Hand = Runners;

    fn kind(&self) -> &'static background::Kind {
        &WORK
    }

    fn width(&self) -> usize {
        crate::thumb::threads()
    }

    fn len(&self, q: &Queue) -> usize {
        q.len()
    }

    fn best(&self, q: &Queue, s: &Shown) -> Option<Priority> {
        q.next(s).map(|(_, p)| p)
    }

    fn take(&self, q: &mut Queue, s: &Shown) -> Option<Task> {
        let plugin = q.next(s)?.0.clone();
        let lane = q.lanes.get_mut(&plugin)?;
        let key = lane.take(s)?;
        if lane.is_empty() {
            q.lanes.remove(&plugin);
        }
        let task = q.tasks.remove(&key)?;
        q.tick += 1;
        q.served.insert(plugin, q.tick);
        q.running.push(key);
        crate::news::work_changed();
        Some(task)
    }

    fn clear(&self, q: &mut Queue) {
        q.lanes.clear();
        q.tasks.clear();
        q.held.clear();
        crate::news::work_changed();
    }

    fn run(&self, hand: &mut Runners, at: &Core, task: Task, stop: &Arc<AtomicBool>) {
        run(at, hand, &task, stop);
        let key = (task.item.id, task.plugin, task.kind);
        POOL.edit(at, |q| {
            q.running.retain(|k| *k != key);
            if let Some(i) = q.held.iter().position(|k| *k == key) {
                q.held.swap_remove(i);
                q.wait(key);
            }
        });
        crate::news::work_changed();
    }
}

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
            .and_then(|rows| Ok((rows, cache.result_marks_for(ids)?))),
        None => cache
            .rows()
            .and_then(|rows| Ok((rows.into_values().collect(), cache.result_marks()?))),
    };
    let (rows, mut marks): (Vec<_>, _) = match found {
        Ok(x) => x,
        Err(e) => {
            log::warn!("details と inspect に渡すものを決められない: {e}");
            return;
        }
    };
    let mut tasks = Vec::new();
    let mut stale = Vec::new();
    for r in rows.into_iter().filter(|r| !r.item.note) {
        let file = r.sig.file();
        let item = Subject::of(r.item);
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

/// tasks を core のライブラリの待ち行列に入れる。
fn enqueue(core: &Core, tasks: Vec<Task>) {
    if tasks.is_empty() {
        return;
    }
    POOL.edit(core, |q| {
        for mut t in tasks {
            let key = (t.item.id.clone(), t.plugin.clone(), t.kind);
            // 待っている間に名前やタグが変わったものは、新しいほうで置き換える
            match q.tasks.entry(key.clone()) {
                Entry::Occupied(mut e) => {
                    let was = e.get().tell;
                    t.tell |= was;
                    let now = t.tell;
                    e.insert(t);
                    // 開いた素材の URL の details になったものは、優先度を上げて入れ直す
                    if now && !was && !q.held.contains(&key) {
                        if let Some(lane) = q.lanes.get_mut(&key.1) {
                            lane.remove_if(|k| *k == key);
                        }
                        q.wait(key);
                    }
                }
                Entry::Vacant(e) => {
                    e.insert(t);
                    q.wait(key);
                }
            }
        }
    });
    crate::news::work_changed();
}

/// core のライブラリで待っているものと、いま渡しているものの ID。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn pending(core: &Core) -> Vec<String> {
    let mut out = Vec::new();
    POOL.read(core, |q| {
        let mut seen = HashSet::new();
        let waiting = q.lanes.values().flat_map(priority::Queue::iter);
        for id in q.running.iter().chain(&q.held).chain(waiting).map(|k| &k.0) {
            if seen.insert(id) {
                out.push(id.clone());
            }
        }
    });
    out
}

/// core のライブラリで待っているものを捨て、動いている details と inspect を止める。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn stop(core: &Core) {
    POOL.stop(core);
    crate::news::work_changed();
}

/// details と inspect を作る裏の処理。プラグインを読み直すときは、頼まれたら作り終えるのを待つ。
pub static WORK: background::Kind = background::Kind {
    stop: |core, _| stop(core),
    policy: |s| match s {
        Scene::Plugins { wait: true } => Policy::Wait,
        Scene::Plugins { wait: false } | Scene::Library => Policy::Stop,
        Scene::Exit => Policy::Keep,
    },
};

/// 画面に知らせる、取り直した URL の details。
#[derive(Serialize)]
struct News<'a> {
    id: &'a str,
    rows: &'a [Row],
}

fn run(core: &Core, hand: &mut Runners, task: &Task, stop: &Arc<AtomicBool>) {
    let Ok(Some((reg, cache))) = with_session(core.current(), |s| {
        Ok((s.id == task.session).then(|| (Arc::clone(&s.plugins), s.lib.cache())))
    }) else {
        return;
    };
    let file = Sig::of(&task.item.path).file();
    let Some(w) = wants(&reg, &task.item, file)
        .into_iter()
        .find(|w| w.kind == task.kind && w.plugin == task.plugin)
    else {
        return;
    };
    let r = hand.of(&reg);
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
            let by = w.index.map_or("本体", |i| reg.plugin_name(i));
            log::warn!(
                "{} に失敗した（{by}・{}）: {e}",
                w.kind.key(),
                task.item.path.display()
            );
            crate::work::failed(
                core,
                crate::work::Kind::Inspect,
                &task.item.id,
                &format!("{by}：{e}"),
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
                _ => r.applies(i, &s.ext, &s.path)?,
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
/// URL の details は写しにあればそれを返し、裏で取り直して終わったら画面に知らせる。fetch が false なら取りに行かない。
pub fn details_rows(
    core: &Core,
    r: &mut Runner,
    cache: &Cache,
    s: &Subject,
    fetch: bool,
) -> Result<Vec<Row>, String> {
    let reg = Arc::clone(r.registry());
    let file = Sig::of(&s.path).file();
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
        if fetch && w.url.is_some() {
            refresh(core, s.clone(), w.plugin);
        }
        return Ok(d.rows);
    }
    if !fetch && w.url.is_some() {
        return Ok(Vec::new());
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
}

/// 素材の詳細欄に出す inspect の節。写しにあればそれを使い、なければその場で作って残す。
/// applies が false を返した素材には出さない。
pub fn sections(r: &mut Runner, cache: &Cache, s: &Subject) -> Result<Vec<Section>, String> {
    let reg = Arc::clone(r.registry());
    let mut saved = cache.results(&s.id)?;
    let file = Sig::of(&s.path).file();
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
            });
        }
    }
    Ok(out)
}
