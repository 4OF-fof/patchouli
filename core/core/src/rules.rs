//! 規則（patchouli-rules）をライブラリにつなぐ。検索の札の候補・絞り込みの条件・並べ替えを、アプリと同じ規則で行う。
//! 日の区切りは利用者の時間帯で決まるので、アプリが today と tzOffset（分）を渡す。渡さなければ UTC で数える。

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use patchouli_rules::condition::{self, Condition, Facts, Today};
use patchouli_rules::library::Dups;
use patchouli_rules::search::{self as rsearch, Filter};
use patchouli_rules::sort::{Sort, sorter};
use patchouli_rules::{Folder, Item, Library};
use serde_json::{Value, json};

use crate::Core;
use crate::library::StoredItem;
use crate::library::cache::{Cache, ItemFilter, Rows};
use crate::session::with_session;

const DAY_MS: f64 = 86_400_000.0;

/// 書き換えの番号・時間帯・今日の日付。どれかが変わったら Base を合わせ直す。
type Key = (u64, u64, i64);

/// 項目から作る規則の表。10 万件あると作るのに時間がかかるので、Session に置き、変わった項目だけを差し替えて使い回す。
#[derive(Clone)]
struct Base {
    key: Key,
    /// 作ったときの行。変わっていない行は次に読んだ行でも同じ Arc なので、並びを差分で直せる。
    rows: Arc<Rows>,
    /// 項目の置き場。消えた項目の置き場は free に入れて使い回す。
    slots: Vec<Item>,
    free: Vec<usize>,
    /// 行の順に並べた、項目の置き場の番号。
    order: Vec<usize>,
    by_id: HashMap<String, usize>,
    dups: Dups,
    filters: HashMap<String, Vec<(String, String, String)>>,
}

impl Base {
    fn build(key: Key, rows: &Arc<Rows>, cache: &Cache, now: f64, offset: f64) -> Base {
        let slots: Vec<Item> = rows.items().map(|it| item_of(it, now, offset)).collect();
        let by_id = slots
            .iter()
            .enumerate()
            .map(|(i, it)| (it.id.clone(), i))
            .collect();
        let filters = cache
            .item_filters(None)
            .unwrap_or_default()
            .into_iter()
            .map(|(id, fs)| (id, filters_of(fs)))
            .collect();
        Base {
            key,
            rows: Arc::clone(rows),
            order: (0..slots.len()).collect(),
            dups: Dups::of(&slots),
            slots,
            free: Vec::new(),
            by_id,
            filters,
        }
    }

    /// changed の項目だけを差し替えて rows に合わせる。前の行と rows の並びが合わなければ false を返す。
    fn update(
        &mut self,
        key: Key,
        rows: &Arc<Rows>,
        changed: &[String],
        cache: &Cache,
        now: f64,
        offset: f64,
    ) -> bool {
        let changed: HashSet<&str> = changed.iter().map(String::as_str).collect();
        let mut gone = vec![false; self.slots.len()];
        for id in &changed {
            if let Some(&i) = self.by_id.get(*id) {
                gone[i] = true;
                self.dups.remove(&self.slots[i]);
                self.filters.remove(*id);
            }
        }
        let old = self.rows.shared();
        let mut at = 0;
        let mut order = Vec::with_capacity(rows.len());
        let mut kept: Vec<String> = Vec::new();
        for row in rows.shared() {
            while at < old.len() && gone[self.order[at]] {
                at += 1;
            }
            if at < old.len() && Arc::ptr_eq(&old[at], row) {
                order.push(self.order[at]);
                at += 1;
                continue;
            }
            let id = &row.item.id;
            if !changed.contains(id.as_str()) {
                return false;
            }
            let it = item_of(&row.item, now, offset);
            let i = match self.by_id.get(id) {
                Some(&i) => {
                    self.slots[i] = it;
                    i
                }
                None => {
                    let i = match self.free.pop() {
                        Some(i) => {
                            self.slots[i] = it;
                            i
                        }
                        None => {
                            self.slots.push(it);
                            self.slots.len() - 1
                        }
                    };
                    self.by_id.insert(id.clone(), i);
                    i
                }
            };
            self.dups.add(&self.slots[i]);
            order.push(i);
            kept.push(id.clone());
        }
        while at < old.len() && gone[self.order[at]] {
            at += 1;
        }
        if at < old.len() {
            return false;
        }
        let left: HashSet<&str> = kept.iter().map(String::as_str).collect();
        for id in changed.difference(&left) {
            if let Some(i) = self.by_id.remove(*id) {
                self.free.push(i);
            }
        }
        for (id, fs) in cache.item_filters(Some(&kept)).unwrap_or_default() {
            if !fs.is_empty() {
                self.filters.insert(id, filters_of(fs));
            }
        }
        if (key.1, key.2) != (self.key.1, self.key.2) {
            for &i in &order {
                let it = &mut self.slots[i];
                it.moved = days_ago(it.mtime, now, offset);
            }
        }
        self.order = order;
        self.rows = Arc::clone(rows);
        self.key = key;
        true
    }

    fn items(&self) -> impl Iterator<Item = &Item> {
        self.order.iter().map(|&i| &self.slots[i])
    }
}

fn filters_of(fs: Vec<ItemFilter>) -> Vec<(String, String, String)> {
    fs.into_iter()
        .map(|f| (f.plugin, f.label, f.value))
        .collect()
}

/// 最後に作った Base。
#[derive(Default)]
pub struct Table(Mutex<Option<Arc<Base>>>);

struct Lib {
    base: Arc<Base>,
    folders: Vec<Folder>,
    parents: HashMap<String, Option<String>>,
    covers: Vec<(String, bool)>,
    /// 条件の検索の語ごとの、当たった項目の ID。
    words: HashMap<String, HashSet<String>>,
}

impl Lib {
    /// c の検索の語の当たりを調べておく。c を使う matcher より先に呼ぶ。
    fn find_words(&mut self, core: &Core, c: &Condition) -> Result<(), String> {
        for word in condition::words_in(c) {
            let hits = crate::library::api::search_items(core, word.to_owned(), Vec::new())?;
            let ids = hits.into_iter().map(|h| h.id).collect();
            self.words.insert(word.to_owned(), ids);
        }
        Ok(())
    }
}

fn kind_label(it: &Item) -> String {
    if it.note {
        "ノート".into()
    } else {
        it.ext.to_uppercase()
    }
}

impl Library for Lib {
    fn items(&self) -> impl Iterator<Item = &Item> {
        self.base.items()
    }

    fn item(&self, id: &str) -> Option<&Item> {
        self.base.by_id.get(id).map(|&i| &self.base.slots[i])
    }

    fn folders(&self) -> impl Iterator<Item = &Folder> {
        self.folders.iter()
    }

    fn format_label(&self, it: &Item) -> String {
        kind_label(it)
    }

    fn tag_covers(&self) -> impl Iterator<Item = (&str, bool)> {
        self.covers.iter().map(|(t, b)| (t.as_str(), *b))
    }
}

impl Facts for Lib {
    fn kind_of(&self, it: &Item) -> String {
        kind_label(it)
    }

    fn is_dup(&self, it: &Item) -> bool {
        self.base.dups.contains(&it.id)
    }

    fn folders_of(&self, it: &Item) -> Vec<String> {
        let mut out = Vec::new();
        let mut at = it.folder.clone();
        while let Some(id) = at {
            if out.contains(&id) {
                break;
            }
            at = self.parents.get(&id).cloned().flatten();
            out.push(id);
        }
        out
    }

    fn plugin_values(&self, it: &Item, plugin: &str, label: &str) -> Vec<String> {
        self.base
            .filters
            .get(&it.id)
            .into_iter()
            .flatten()
            .filter(|(p, l, _)| p == plugin && l == label)
            .map(|(_, _, v)| v.clone())
            .collect()
    }

    fn has_word(&self, it: &Item, word: &str) -> bool {
        self.words.get(word).is_some_and(|ids| ids.contains(&it.id))
    }
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

/// 何日前か。offset は UTC からのずれ（分）。
fn days_ago(mtime: f64, now: f64, offset: f64) -> u32 {
    let day = |t: f64| ((t + offset * 60_000.0) / DAY_MS).floor();
    (day(now) - day(mtime)).max(0.0) as u32
}

fn item_of(it: &StoredItem, now: f64, offset: f64) -> Item {
    Item {
        id: it.id.clone(),
        note: it.note,
        name: it.name.clone(),
        ext: it.ext.clone(),
        folder: it.folder.clone(),
        tags: it.tags.clone(),
        moved: days_ago(it.mtime, now, offset),
        mtime: it.mtime,
        print: it.print.clone(),
    }
}

fn load(core: &Core, p: &Value) -> Result<Lib, String> {
    let (cache, table) = with_session(core.current(), |s| {
        Ok((s.lib.cache(), Arc::clone(&s.rules)))
    })?;
    let snapshot = cache
        .load()?
        .ok_or("ライブラリの一覧をまだ読み込んでいません")?;
    let offset = p.get("tzOffset").and_then(Value::as_f64).unwrap_or(0.0);
    let now = now_ms();
    let today = ((now + offset * 60_000.0) / DAY_MS).floor() as i64;
    let key = (snapshot.rows.generation(), offset.to_bits(), today);
    let base = {
        let mut held = table.0.lock().unwrap_or_else(PoisonError::into_inner);
        let b = match held.take() {
            Some(b) if b.key == key => b,
            Some(b) => Arc::new(refresh(b, key, &snapshot.rows, &cache, now, offset)),
            None => Arc::new(Base::build(key, &snapshot.rows, &cache, now, offset)),
        };
        *held = Some(Arc::clone(&b));
        b
    };
    let folders: Vec<Folder> = snapshot
        .folders
        .iter()
        .map(|f| Folder {
            id: f.id.clone(),
            name: f.name.clone(),
            parent: f.parent.clone(),
        })
        .collect();
    let parents = folders
        .iter()
        .map(|f| (f.id.clone(), f.parent.clone()))
        .collect();
    let covers = snapshot
        .tag_covers
        .into_iter()
        .map(|(t, c)| {
            let filled = c.as_object().is_some_and(|o| !o.is_empty())
                || c.as_str().is_some_and(|s| !s.trim().is_empty());
            (t, filled)
        })
        .collect();
    Ok(Lib {
        base,
        folders,
        parents,
        covers,
        words: HashMap::new(),
    })
}

/// b を key に合わせる。前に作ったときから変わった項目が分からなければ作り直す。
fn refresh(b: Arc<Base>, key: Key, rows: &Arc<Rows>, cache: &Cache, now: f64, offset: f64) -> Base {
    let changed = if b.key.0 == key.0 {
        Some(Vec::new())
    } else {
        cache.changed_since(b.key.0).1
    };
    if let Some(changed) = changed {
        let mut b = Arc::unwrap_or_clone(b);
        if b.update(key, rows, &changed, cache, now, offset) {
            return b;
        }
    }
    Base::build(key, rows, cache, now, offset)
}

fn chips_of(p: &Value) -> Vec<Filter> {
    p.get("chips")
        .and_then(|c| serde_json::from_value::<Vec<Value>>(c.clone()).ok())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|c| {
            let f = c.get("filter").cloned().unwrap_or(c);
            serde_json::from_value(f).ok()
        })
        .collect()
}

fn today_of(p: &Value) -> Today {
    if let Some(t) = p
        .get("today")
        .and_then(|t| serde_json::from_value(t.clone()).ok())
    {
        return t;
    }
    let offset = p.get("tzOffset").and_then(Value::as_f64).unwrap_or(0.0);
    let days = ((now_ms() + offset * 60_000.0) / DAY_MS).floor() as i64;
    // 1970-01-01 は木曜
    let weekday = (days + 4).rem_euclid(7) as u32;
    Today {
        weekday,
        day: day_of_month(days),
    }
}

/// 1970-01-01 から days 日目の、月の何日か。
fn day_of_month(days: i64) -> u32 {
    patchouli_proto::time::civil(days).2
}

/// core は 1 つのライブラリに絞ったもの。
pub fn call(core: &Core, method: &str, p: &Value) -> Result<Value, String> {
    match method {
        "items.search" => search(core, p),
        "items.candidates" => {
            let lib = load(core, p)?;
            let typing = p.get("typing").and_then(Value::as_str).unwrap_or_default();
            let q = rsearch::parse_query(typing);
            let Some(loose) = q.typing.or_else(|| q.loose.into_iter().last()) else {
                return Ok(json!([]));
            };
            let found = rsearch::candidates(&lib, &loose, &chips_of(p), lib.base.order.len());
            Ok(json!(found))
        }
        "items.match" => {
            let mut lib = load(core, p)?;
            let c = condition::condition_of(p.get("condition").unwrap_or(&Value::Null));
            lib.find_words(core, &c)?;
            let sort: Sort = p
                .get("sort")
                .and_then(|s| serde_json::from_value(s.clone()).ok())
                .unwrap_or_default();
            let ok = condition::matcher(&c, &lib, today_of(p));
            let mut hits: Vec<&Item> = lib.base.items().filter(|it| ok(it)).collect();
            let by = sorter(sort, kind_label);
            hits.sort_by(|a, b| by(a, b));
            Ok(json!(hits.iter().map(|it| &it.id).collect::<Vec<_>>()))
        }
        _ => Err(format!("操作「{method}」は存在しません")),
    }
}

/// ほかの項目と重ならない新しいノートの名前。name を省くと「新しいノート」。
pub fn note_name(core: &Core, p: &Value, name: Option<&str>) -> Result<String, String> {
    let lib = load(core, p)?;
    Ok(patchouli_rules::note::new_note_name(&lib, name))
}

/// items.list の項目の ID の並び。query があれば検索バーと同じ当たりと順位、なければ sort の順。condition があれば絞る。
pub fn listed(core: &Core, p: &Value) -> Result<Vec<String>, String> {
    let mut lib = load(core, p)?;
    let query = p
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim();
    let mut ids: Vec<String> = if query.is_empty() {
        let sort: Sort = p
            .get("sort")
            .and_then(|s| serde_json::from_value(s.clone()).ok())
            .unwrap_or_default();
        let by = sorter(sort, kind_label);
        let mut all: Vec<&Item> = lib.base.items().collect();
        all.sort_by(|a, b| by(a, b));
        all.into_iter().map(|it| it.id.clone()).collect()
    } else {
        let hits = crate::library::api::search_items(core, query.to_owned(), Vec::new())?;
        let hits: Vec<rsearch::Hit> = serde_json::to_value(&hits)
            .and_then(serde_json::from_value)
            .map_err(|e| e.to_string())?;
        rsearch::rank_hits(&lib, hits, &[])
            .into_iter()
            .map(|f| f.hit.id)
            .collect()
    };
    if let Some(c) = p.get("condition").filter(|c| !c.is_null()) {
        let c = condition::condition_of(c);
        lib.find_words(core, &c)?;
        let ok = condition::matcher(&c, &lib, today_of(p));
        ids.retain(|id| lib.item(id).is_some_and(&ok));
    }
    Ok(ids)
}

/// 検索バーの語で探し、点数の順に並べる。点数が同じなら opened（最近開いた順）を先にする。
fn search(core: &Core, p: &Value) -> Result<Value, String> {
    let query = p
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let chips: Vec<crate::search::Chip> = p
        .get("chips")
        .and_then(|c| serde_json::from_value(c.clone()).ok())
        .unwrap_or_default();
    let hits = crate::library::api::search_items(core, query, chips)?;
    let hits: Vec<rsearch::Hit> = serde_json::to_value(&hits)
        .and_then(serde_json::from_value)
        .map_err(|e| e.to_string())?;
    let opened: Vec<String> = p
        .get("opened")
        .and_then(|o| serde_json::from_value(o.clone()).ok())
        .unwrap_or_default();
    let lib = load(core, p)?;
    let found = rsearch::rank_hits(&lib, hits, &opened);
    Ok(json!(found.into_iter().map(|f| f.hit).collect::<Vec<_>>()))
}
