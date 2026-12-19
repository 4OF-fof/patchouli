//! 項目をフォルダへ振り分ける。振り分け先のフォルダ（その中のフォルダも含む）にある項目を例にし、
//! 中身・文章の近い例が多く入っているフォルダを選ぶ。例のないフォルダは、名前で AI 検索して際立って当たった項目だけを入れる。
//! どちらでも決まらなければ振り分けない。

use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::ai::{search, suggest, vectors};

/// 例から選ぶときの、いちばん多いフォルダの割合の下限。
const SURE: f32 = 0.5;

pub struct Target {
    pub id: String,
    pub name: String,
    /// 例にする項目の ID
    pub examples: Vec<String>,
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// 0 は中身、1 は文章のベクトル。suggest::NEAR_MIN と同じ順。
fn kind(e: &vectors::Entry, k: usize) -> Option<&[f32]> {
    if k == 0 {
        e.whole.as_deref()
    } else {
        e.text.as_deref()
    }
}

/// ids の項目ごとの、振り分ける先の targets の ID。決まらなければ None。
pub fn classify(
    thumbs: &Path,
    ids: &[String],
    targets: &[Target],
) -> Result<HashMap<String, Option<String>>, String> {
    let ix = vectors::index(&vectors::path_for(thumbs))?;
    let examples: Vec<(usize, &vectors::Entry)> = targets
        .iter()
        .enumerate()
        .flat_map(|(t, target)| {
            target
                .examples
                .iter()
                .filter_map(|id| ix.get(id))
                .map(move |e| (t, e))
        })
        .collect();
    let mut out: HashMap<String, Option<String>> = HashMap::new();
    let mut open = Vec::new();
    for id in ids {
        match ix
            .get(id)
            .and_then(|me| by_examples(me, &examples, targets.len()))
        {
            Some(t) => {
                out.insert(id.clone(), Some(targets[t].id.clone()));
            }
            None => open.push(id),
        }
    }
    let bare: Vec<usize> = (0..targets.len())
        .filter(|t| !examples.iter().any(|(e, _)| e == t))
        .collect();
    let waiting: HashSet<&str> = open.iter().map(|id| id.as_str()).collect();
    let mut named: HashMap<&str, (f32, usize)> = HashMap::new();
    if !waiting.is_empty() {
        for t in bare {
            let scores = search::similar(thumbs, &targets[t].name, usize::MAX)?;
            let scores: Vec<(&str, f32)> = scores.iter().map(|(id, s)| (id.as_str(), *s)).collect();
            for (id, z) in search::standardize(&scores) {
                let Some(&id) = waiting.get(id).filter(|_| z >= search::NEAR_SIGMA) else {
                    continue;
                };
                let best = named.entry(id).or_insert((z, t));
                if z > best.0 {
                    *best = (z, t);
                }
            }
        }
    }
    for id in open {
        let to = named.get(id.as_str()).map(|(_, t)| targets[*t].id.clone());
        out.insert(id.clone(), to);
    }
    Ok(out)
}

/// 中身・文章それぞれで近い例を数え、近さで重みを付けた割合がいちばん大きいフォルダ。SURE に届かなければ None。
fn by_examples(
    me: &vectors::Entry,
    examples: &[(usize, &vectors::Entry)],
    n: usize,
) -> Option<usize> {
    let mut score = vec![0.0f32; n];
    let mut kinds = 0.0;
    for (k, min) in suggest::NEAR_MIN.into_iter().enumerate() {
        let Some(v) = kind(me, k) else { continue };
        let mut near: Vec<(f32, usize)> = examples
            .iter()
            .filter_map(|(t, e)| Some((dot(v, kind(e, k)?), *t)))
            .filter(|(s, _)| *s >= min)
            .collect();
        near.sort_by(|a, b| b.0.total_cmp(&a.0));
        near.truncate(suggest::NEIGHBORS);
        let total: f32 = near.iter().map(|(s, _)| s).sum();
        if total <= 0.0 {
            continue;
        }
        kinds += 1.0;
        for (s, t) in near {
            score[t] += s / total;
        }
    }
    if kinds == 0.0 {
        return None;
    }
    let (t, p) = score
        .into_iter()
        .enumerate()
        .max_by(|a, b| a.1.total_cmp(&b.1))?;
    (p / kinds >= SURE).then_some(t)
}
