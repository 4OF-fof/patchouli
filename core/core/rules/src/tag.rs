//! タグの規則。タグは「/」で階層を分け、上の階層のタグは下の階層のタグを含む。

use std::collections::HashSet;

use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};

use crate::library::{Item, Library};

/// tags が tag か、その下の階層のタグを含むか。
pub fn has_tag(tags: &[String], tag: &str) -> bool {
    tags.iter().any(|x| {
        x.strip_prefix(tag)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

/// from を to に変えたときの t の名前。下の階層も付け替える。変わらなければ None。
pub fn retag(from: &str, to: &str, t: &str) -> Option<String> {
    if from == to {
        return None;
    }
    let rest = t.strip_prefix(from)?;
    if rest.is_empty() {
        Some(to.to_owned())
    } else {
        rest.starts_with('/').then(|| format!("{to}{rest}"))
    }
}

/// tags の from を to に付け替えたもの。重なったタグは 1 つにする。どのタグも変わらなければ None。
pub fn retagged(tags: &[String], from: &str, to: &str) -> Option<Vec<String>> {
    if !tags.iter().any(|t| retag(from, to, t).is_some()) {
        return None;
    }
    let mut out: IndexSet<String> = IndexSet::new();
    for t in tags {
        out.insert(retag(from, to, t).unwrap_or_else(|| t.clone()));
    }
    Some(out.into_iter().collect())
}

/// 項目のタグの from を to に付け替える。タグの変わった項目の ID を返す。提案のタグは retag で付け替える。
pub fn rename_tag(items: &mut [Item], from: &str, to: &str) -> Vec<String> {
    let mut changed = Vec::new();
    for it in items {
        if let Some(tags) = retagged(&it.tags, from, to) {
            it.tags = tags;
            changed.push(it.id.clone());
        }
    }
    changed
}

/// タグの概要の付け替え。変えた先がすでにあれば、keep_from のときは元の概要を、そうでなければ変えた先の概要を残す。
/// 付け替えた概要と、残さなかった概要を返す。
pub fn rename_covers<V>(
    covers: impl IntoIterator<Item = (String, V)>,
    from: &str,
    to: &str,
    keep_from: bool,
) -> (IndexMap<String, V>, Vec<V>) {
    let (moved, kept): (Vec<_>, Vec<_>) = covers
        .into_iter()
        .map(|(t, v)| (retag(from, to, &t), t, v))
        .partition(|(re, _, _)| re.is_some());
    let mut next: IndexMap<String, V> = kept.into_iter().map(|(_, t, v)| (t, v)).collect();
    let mut lost = Vec::new();
    for (re, t, v) in moved {
        let t = re.unwrap_or(t);
        if keep_from || !next.contains_key(&t) {
            lost.extend(next.insert(t, v));
        } else {
            lost.push(v);
        }
    }
    (next, lost)
}

/// t と、その上の階層のタグ。
fn with_parents(t: &str) -> impl Iterator<Item = &str> {
    t.match_indices('/')
        .map(|(i, _)| &t[..i])
        .chain(std::iter::once(t))
}

/// どれかの項目に付いているタグと、その上の階層。has_tag が真になるタグの集まり。
pub fn tags_used(lib: &impl Library) -> IndexSet<String> {
    let mut used: IndexSet<String> = IndexSet::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for it in lib.items() {
        for t in &it.tags {
            if seen.insert(t) {
                for p in with_parents(t) {
                    if !used.contains(p) {
                        used.insert(p.to_owned());
                    }
                }
            }
        }
    }
    used
}

/// clash は、すでにあるタグと重なるか。covers は、重なる組の両方に概要があるか。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Clash {
    pub clash: bool,
    pub covers: bool,
}

/// from を to に変えると、すでにあるタグ（付いているタグと、その上の階層、概要のあるタグ）と重なるか。
pub fn tag_clash(lib: &impl Library, from: &str, to: &str) -> Clash {
    let mut names: HashSet<&str> = HashSet::new();
    let mut has: HashSet<&str> = HashSet::new();
    for (t, filled) in lib.tag_covers() {
        names.insert(t);
        if filled {
            has.insert(t);
        }
    }
    for it in lib.items() {
        for t in &it.tags {
            names.extend(with_parents(t));
        }
    }
    let re = |t: &str| retag(from, to, t);
    let mut out = Clash {
        clash: false,
        covers: false,
    };
    for t in &names {
        let Some(r) = re(t) else { continue };
        if names.contains(r.as_str()) && re(&r).is_none() {
            out.clash = true;
            if has.contains(t) && has.contains(r.as_str()) {
                out.covers = true;
                break;
            }
        }
    }
    out
}
