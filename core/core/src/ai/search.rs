//! 内容での検索。言葉のベクトルと、素材全体・区間・文章のベクトルを比べる。

use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;

use crate::ai::{embed, vectors};

pub const MAX_HITS: usize = 20;
/// 区間の多い素材は、どの言葉にも近い区間が 1 つは出やすいので、区間の数で割り引く。
const PER_PARTS: f32 = 0.01;

#[derive(Serialize)]
pub struct Hit {
    id: String,
    score: f32,
    /// 当たった区間の始まり（秒）
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<f64>,
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// 項目ごとに、いちばん近い区間の点数を取る。文章は、ノートや中身を読めなかったものにだけ使う。
/// keep に当てはまる項目だけから、近い順に limit 件まで返す。
pub fn search(
    thumbs: &Path,
    query: &str,
    limit: usize,
    keep: impl Fn(&str) -> bool,
) -> Result<Vec<Hit>, String> {
    let mut hits = score_all(thumbs, query)?;
    hits.retain(|h| keep(&h.id));
    hits.truncate(limit);
    Ok(hits)
}

/// プラグインの embed の similar。近い順の ID と点数。
pub fn similar(thumbs: &Path, text: &str, limit: usize) -> Result<Vec<(String, f32)>, String> {
    let mut hits = score_all(thumbs, text)?;
    hits.truncate(limit);
    Ok(hits.into_iter().map(|h| (h.id, h.score)).collect())
}

/// 近いとみなす点数。ほかの項目すべての点数の平均から、標準偏差いくつ分離れているか。
pub(super) const NEAR_SIGMA: f32 = 2.0;
const MAX_NEAR: usize = 6;

/// id の項目に内容が近い項目。点数は NEAR_SIGMA と同じ単位で返す。
/// 文章どうしと文章と画像では点数の散らばりが違うので、ベクトルの組ごとに散らばりで割ってから、いちばん近い組の点数を取る。
pub fn near(thumbs: &Path, id: &str) -> Result<Vec<Hit>, String> {
    let ix = vectors::index(&vectors::path_for(thumbs))?;
    let Some(me) = ix.get(id) else {
        return Ok(Vec::new());
    };
    let mut best: HashMap<&str, f32> = HashMap::new();
    for q in kinds(me).into_iter().flatten() {
        for k in 0..2 {
            let scores: Vec<(&str, f32)> = ix
                .iter()
                .filter(|(other, _)| other.as_str() != id)
                .filter_map(|(other, e)| Some((other.as_str(), dot(q, kinds(e)[k]?))))
                .collect();
            for (other, z) in standardize(&scores) {
                let b = best.entry(other).or_insert(f32::MIN);
                *b = b.max(z);
            }
        }
    }
    let mut hits: Vec<Hit> = best
        .into_iter()
        .filter(|(_, z)| *z >= NEAR_SIGMA)
        .map(|(other, z)| Hit {
            id: other.to_string(),
            score: z,
            at: None,
        })
        .collect();
    hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    hits.truncate(MAX_NEAR);
    Ok(hits)
}

fn kinds(e: &vectors::Entry) -> [Option<&[f32]>; 2] {
    [e.text.as_deref(), e.whole.as_deref()]
}

pub(super) fn standardize<'a>(scores: &[(&'a str, f32)]) -> Vec<(&'a str, f32)> {
    let n = scores.len() as f32;
    if n < 2.0 {
        return Vec::new();
    }
    let mean = scores.iter().map(|s| s.1).sum::<f32>() / n;
    let sd = (scores.iter().map(|s| (s.1 - mean).powi(2)).sum::<f32>() / n).sqrt();
    if sd <= f32::EPSILON {
        return Vec::new();
    }
    scores
        .iter()
        .map(|&(id, s)| (id, (s - mean) / sd))
        .collect()
}

fn score_all(thumbs: &Path, query: &str) -> Result<Vec<Hit>, String> {
    let ix = vectors::index(&vectors::path_for(thumbs))?;
    let q = embed::text("search result", query)?;
    let mut hits: Vec<Hit> = ix
        .iter()
        .filter_map(|(id, e)| {
            let part = e
                .parts
                .iter()
                .map(|p| (dot(&q, &p.vec), p.start))
                .max_by(|a, b| a.0.total_cmp(&b.0));
            let whole = e.whole.as_ref().map(|w| dot(&q, w));
            let (score, at) = match (part, whole) {
                (Some((s, at)), _) => (s - PER_PARTS * (e.parts.len() as f32).ln(), at),
                (None, Some(w)) => (w, None),
                (None, None) => (dot(&q, e.text.as_ref()?), None),
            };
            Some(Hit {
                id: id.clone(),
                score,
                at,
            })
        })
        .collect();
    hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    Ok(hits)
}
