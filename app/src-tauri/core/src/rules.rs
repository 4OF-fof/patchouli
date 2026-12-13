//! 規則（patchouli-rules）をライブラリにつなぐ。検索の札の候補・絞り込みの条件・並べ替えを、アプリと同じ規則で行う。
//! 日の区切りは利用者の時間帯で決まるので、アプリが today と tzOffset（分）を渡す。渡さなければ UTC で数える。

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use patchouli_rules::condition::{self, Facts, Today};
use patchouli_rules::search::{self as rsearch, Filter};
use patchouli_rules::sort::{Sort, sorter};
use patchouli_rules::{Folder, Item, Library};
use serde_json::{Value, json};

use crate::Core;
use crate::library::StoredItem;
use crate::session::with_session;

const DAY_MS: f64 = 86_400_000.0;

struct Lib {
    items: Vec<Item>,
    by_id: HashMap<String, usize>,
    folders: Vec<Folder>,
    parents: HashMap<String, Option<String>>,
    covers: Vec<(String, bool)>,
    dups: HashSet<String>,
    filters: HashMap<String, Vec<(String, String, String)>>,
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
        self.items.iter()
    }

    fn item(&self, id: &str) -> Option<&Item> {
        self.by_id.get(id).map(|&i| &self.items[i])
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
        self.dups.contains(&it.id)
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
        self.filters
            .get(&it.id)
            .into_iter()
            .flatten()
            .filter(|(p, l, _)| p == plugin && l == label)
            .map(|(_, _, v)| v.clone())
            .collect()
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
    let (cache, covers) = with_session(core.current(), |s| {
        let cache = s.lib.cache();
        let covers = cache.tag_covers()?;
        Ok((cache, Value::Object(covers)))
    })?;
    let snapshot = cache
        .load()?
        .ok_or("ライブラリの一覧をまだ読み込んでいません")?;
    let offset = p.get("tzOffset").and_then(Value::as_f64).unwrap_or(0.0);
    let now = now_ms();
    let items: Vec<Item> = snapshot
        .rows
        .iter()
        .map(|r| item_of(&r.item, now, offset))
        .collect();
    let by_id = items
        .iter()
        .enumerate()
        .map(|(i, it)| (it.id.clone(), i))
        .collect();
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
    let covers = match covers {
        Value::Object(m) => m
            .into_iter()
            .map(|(t, c)| {
                let filled = c.as_object().is_some_and(|o| !o.is_empty())
                    || c.as_str().is_some_and(|s| !s.trim().is_empty());
                (t, filled)
            })
            .collect(),
        _ => Vec::new(),
    };
    let dups = patchouli_rules::library::dups(&items)
        .into_iter()
        .map(str::to_owned)
        .collect();
    let filters = cache
        .item_filters(None)
        .ok()
        .and_then(|f| serde_json::to_value(f).ok())
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    Ok(Lib {
        items,
        by_id,
        folders,
        parents,
        covers,
        dups,
        filters,
    })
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
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    (doy - (153 * mp + 2) / 5 + 1) as u32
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
            let found = rsearch::candidates(&lib, &loose, &chips_of(p), lib.items.len());
            Ok(json!(found))
        }
        "items.match" => {
            let lib = load(core, p)?;
            let c = condition::condition_of(p.get("condition").unwrap_or(&Value::Null));
            let sort: Sort = p
                .get("sort")
                .and_then(|s| serde_json::from_value(s.clone()).ok())
                .unwrap_or_default();
            let ok = condition::matcher(&c, &lib, today_of(p));
            let mut hits: Vec<&Item> = lib.items.iter().filter(|it| ok(it)).collect();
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
    let lib = load(core, p)?;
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
        let mut all: Vec<&Item> = lib.items.iter().collect();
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
