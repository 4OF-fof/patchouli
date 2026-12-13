//! タグの候補。6 つの特徴（語の近さ・語の一致・中身の近い項目のタグ・文章の近い項目のタグ・タグ名との近さ・
//! 同じいちばん外側のフォルダのタグ）を、ロジスティック回帰でまとめる。判断が 100 件たまったら重みを学習し、
//! 取り分けで手の重みより当たるときだけ使う。中身・文章のどちらでも近いタグ付きの項目がなければ、タグの候補は出さない。

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Instant;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::Core;
use crate::ai::decisions::{self, Decision};
use crate::ai::{embed, vectors};
use crate::background::{self, Kind, Policy, Scene};
use crate::library::StoredItem;
use crate::session::root_of;
use crate::store;

const STOP: &[&str] = &[
    "img", "dsc", "image", "download", "untitled", "copy", "final", "rec", "audio", "sound",
    "clip", "voice", "画像", "jpg", "png", "wav", "mp4", "bg",
];
const WEIGHTS: [f32; 6] = [1.5, 2.0, 3.0, 1.5, 0.6, 1.5];
const BIAS: f32 = -3.0;
/// これより判断が少ないうちは、手で決めた重みを使う。
const LEARN_MIN: usize = 100;
const NEIGHBORS: usize = 5;
/// 近傍に数える近さの下限（中身・文章）。動作確認用ライブラリで、ほかと関係のない素材を外せる値として測った
const NEAR_MIN: [f32; 2] = [0.85, 0.80];

#[derive(Debug, Clone, Serialize)]
pub struct TagCandidate {
    tag: String,
    /// 確度（0〜1）。まだないタグは None
    p: Option<f32>,
    on: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlaceCandidate {
    folder: String,
    p: f32,
    on: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Suggestion {
    tags: Vec<TagCandidate>,
    /// フォルダの候補。どこにも入っていない項目だけに出す
    places: Vec<PlaceCandidate>,
    order: usize,
    /// 提案元
    by: &'static str,
    /// 初めて提案した時刻（ミリ秒）
    at: u64,
}

type Weights = ([f32; 6], f32);

#[derive(Serialize, Deserialize)]
struct SavedWeights {
    weights: [f32; 6],
    bias: f32,
}

#[derive(Clone, PartialEq)]
struct Entry {
    id: String,
    /// 入っているいちばん内側のフォルダ
    folder: Option<String>,
    /// 入っているいちばん外側のフォルダ
    top: Option<String>,
    tags: Vec<String>,
    content: Option<Arc<[f32]>>,
    text: Option<Arc<[f32]>>,
    words: Vec<(&'static str, String)>,
}

/// いちばん外側のフォルダごとの、タグの付いた項目の数と、タグごとの項目の数。
#[derive(Default)]
struct Peers {
    items: usize,
    tags: HashMap<String, usize>,
}

fn peers_of(entries: &[Entry]) -> HashMap<String, Peers> {
    let mut out: HashMap<String, Peers> = HashMap::new();
    for e in entries.iter().filter(|e| !e.tags.is_empty()) {
        let Some(top) = &e.top else { continue };
        let p = out.entry(top.clone()).or_default();
        p.items += 1;
        for t in &e.tags {
            *p.tags.entry(t.clone()).or_default() += 1;
        }
    }
    out
}

/// 1 件の、self.tags の順のタグごとの特徴と、中身・文章それぞれの近傍（近さ・id）。
struct Feat {
    rows: Vec<[f32; 6]>,
    near: [Vec<(f32, String)>; 2],
}

/// どこにも入っていない 1 件のフォルダ候補と、中身・文章それぞれの近傍（近さ・id）。
struct PlaceFeat {
    places: Vec<PlaceCandidate>,
    near: [Vec<(f32, String)>; 2],
}

struct Model {
    /// 作るときに読んだ、写しの番号
    generation: u64,
    entries: Vec<Entry>,
    tagged_content: Vec<usize>,
    tagged_text: Vec<usize>,
    filed_content: Vec<usize>,
    filed_text: Vec<usize>,
    peers: HashMap<String, Peers>,
    tags: Vec<String>,
    /// tags の順の、いちばん下の名前。小文字にしたもの
    leaves: Vec<String>,
    tag_sim: Vec<Vec<f32>>,
    tag_cls: Vec<Vec<f32>>,
    words: HashMap<String, Vec<f32>>,
    /// 語ごとの、いちばん近いタグとの近さ（word_z の最大）
    best: HashMap<String, f32>,
    /// 語ごとの、その語が出る項目の数
    df: HashMap<String, usize>,
    /// 候補を出す項目と判断のある項目の特徴。次に作るときに、変わっていなければ持ち越す
    feats: HashMap<String, Arc<Feat>>,
    places_cache: HashMap<String, Arc<PlaceFeat>>,
    weights: Weights,
    /// 分類の確認で判断した項目。タグを付けずに却下したものも含む
    reviewed: HashSet<String>,
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn sigmoid(z: f32) -> f32 {
    1.0 / (1.0 + (-z).exp())
}

fn leaf(tag: &str) -> &str {
    tag.rsplit('/').next().unwrap_or(tag)
}

/// 語どうしの近さは狭い範囲に固まるので、全タグとの近さの中でどれだけ抜けているかで見る
fn standardize(raw: Vec<f32>) -> Vec<f32> {
    let n = raw.len().max(1) as f32;
    let mean = raw.iter().sum::<f32>() / n;
    let sd = (raw.iter().map(|x| (x - mean).powi(2)).sum::<f32>() / n)
        .sqrt()
        .max(1e-6);
    raw.into_iter().map(|x| (x - mean) / sd).collect()
}

fn split_digits(w: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut last: Option<bool> = None;
    for c in w.chars() {
        let d = c.is_ascii_digit();
        if last.is_some_and(|l| l != d) {
            out.push(String::new());
        }
        if let Some(s) = out.last_mut() {
            s.push(c);
        }
        last = Some(d);
    }
    out
}

/// 名前とメモ・本文から取る語と、その出どころ。
fn words_of(it: &StoredItem) -> Vec<(&'static str, String)> {
    static CAMEL: OnceLock<Regex> = OnceLock::new();
    static SEP: OnceLock<Regex> = OnceLock::new();
    static TERM: OnceLock<Regex> = OnceLock::new();
    let camel = CAMEL.get_or_init(|| Regex::new(r"([a-z])([A-Z])").expect("正しい正規表現"));
    let sep =
        SEP.get_or_init(|| Regex::new(r"[\s_\-.()（）\[\]、。・,]+").expect("正しい正規表現"));
    let term = TERM.get_or_init(|| {
        Regex::new(r"[\x{4e00}-\x{9fff}々]{2,}|[\x{30a0}-\x{30ff}ー]{2,}|[A-Za-z]{3,}")
            .expect("正しい正規表現")
    });
    let mut found: Vec<(&'static str, String)> = Vec::new();
    let name = camel.replace_all(&it.name, "$1 $2");
    for w in sep.split(&name) {
        found.extend(split_digits(w).into_iter().map(|w| ("名前", w)));
    }
    let src = if it.memo.is_empty() {
        "本文"
    } else {
        "メモ"
    };
    let text = format!("{}\n{}", it.memo, it.body.as_deref().unwrap_or(""));
    found.extend(term.find_iter(&text).map(|m| (src, m.as_str().to_owned())));
    let mut seen = HashSet::new();
    found
        .into_iter()
        .map(|(s, w)| (s, w.trim().to_lowercase()))
        .filter(|(_, w)| {
            let kanji = w
                .chars()
                .next()
                .is_some_and(|c| ('\u{4e00}'..='\u{9fff}').contains(&c));
            !w.is_empty()
                && !w.chars().all(|c| c.is_ascii_digit())
                && !STOP.contains(&w.as_str())
                && (w.chars().count() >= 2 || kanji)
        })
        .filter(|(_, w)| seen.insert(w.clone()))
        .collect()
}

impl Model {
    fn word_z(&self, v: &[f32]) -> Vec<f32> {
        standardize(self.tag_sim.iter().map(|t| dot(v, t)).collect())
    }

    /// pool のうち、近さが min 以上のものを近い順に NEIGHBORS 件（近さ・番号）。
    fn near(
        &self,
        i: usize,
        pool: &[usize],
        pick: impl Fn(&Entry) -> Option<&[f32]>,
        min: f32,
    ) -> Vec<(f32, usize)> {
        let Some(v) = pick(&self.entries[i]) else {
            return Vec::new();
        };
        let mut near: Vec<(f32, usize)> = Vec::with_capacity(NEIGHBORS);
        let mut floor = min;
        for &j in pool {
            if j == i {
                continue;
            }
            let Some(w) = pick(&self.entries[j]) else {
                continue;
            };
            let s = dot(v, w);
            if s < floor || (near.len() == NEIGHBORS && s <= floor) {
                continue;
            }
            let pos = near.partition_point(|(x, _)| *x > s);
            if near.len() == NEIGHBORS {
                near.pop();
            }
            near.insert(pos, (s, j));
            if near.len() == NEIGHBORS {
                floor = near[NEIGHBORS - 1].0;
            }
        }
        near
    }

    fn vote(&self, near: &[(f32, usize)], tag: &str) -> f32 {
        let total: f32 = near.iter().map(|(s, _)| s.max(0.0)).sum();
        if total <= 0.0 {
            return 0.0;
        }
        near.iter()
            .filter(|(_, j)| self.entries[*j].tags.iter().any(|t| t == tag))
            .map(|(s, _)| s.max(0.0))
            .sum::<f32>()
            / total
    }

    fn compute(&self, i: usize) -> Feat {
        let e = &self.entries[i];
        let zero = match e.content.as_ref().or(e.text.as_ref()) {
            Some(base) => standardize(self.tag_cls.iter().map(|t| dot(base, t)).collect()),
            None => vec![0.0; self.tags.len()],
        };
        let wz: Vec<Vec<f32>> = e
            .words
            .iter()
            .filter_map(|(_, w)| self.words.get(w).map(|v| self.word_z(v)))
            .collect();
        let tagged = |o: &Entry| !o.tags.is_empty();
        let near = [
            self.near(
                i,
                &self.tagged_content,
                |o| o.content.as_deref(),
                NEAR_MIN[0],
            ),
            self.near(i, &self.tagged_text, |o| o.text.as_deref(), NEAR_MIN[1]),
        ];
        // 数には e 自身も入っているので、比べるときに引く
        let own = usize::from(tagged(e));
        let peers = e
            .top
            .as_ref()
            .and_then(|t| self.peers.get(t))
            .filter(|p| p.items > own);
        let rows = self
            .tags
            .iter()
            .enumerate()
            .map(|(k, t)| {
                let word = wz.iter().map(|z| z[k]).fold(f32::MIN, f32::max);
                let exact = e.words.iter().any(|(_, w)| *w == self.leaves[k]);
                let proj = peers.map_or(0.0, |p| {
                    let with = p.tags.get(t).copied().unwrap_or(0);
                    let with = with - usize::from(e.tags.contains(t));
                    with as f32 / (p.items - own) as f32
                });
                [
                    (word - 1.8).max(0.0),
                    if exact { 1.0 } else { 0.0 },
                    self.vote(&near[0], t),
                    self.vote(&near[1], t),
                    zero[k],
                    proj,
                ]
            })
            .collect();
        Feat {
            rows,
            near: near.map(|n| {
                n.into_iter()
                    .map(|(s, j)| (s, self.entries[j].id.clone()))
                    .collect()
            }),
        }
    }

    /// prev から変わった項目の、前と今。消えたものと増えたものは、片方が None。
    fn changed<'a>(&'a self, prev: &'a Model) -> Vec<(Option<&'a Entry>, Option<&'a Entry>)> {
        let mut old: HashMap<&str, &Entry> =
            prev.entries.iter().map(|e| (e.id.as_str(), e)).collect();
        let mut out: Vec<(Option<&Entry>, Option<&Entry>)> = self
            .entries
            .iter()
            .filter_map(|e| match old.remove(e.id.as_str()) {
                Some(o) if o == e => None,
                o => Some((o, Some(e))),
            })
            .collect();
        out.extend(old.into_values().map(|o| (Some(o), None)));
        out
    }

    /// prev で作った i の特徴を、そのまま使えるか。タグの一覧が同じなら、特徴が変わるのは
    /// i 自身、近傍、同じいちばん外側のフォルダにあるタグの付いた項目が変わったときと、近傍に入る項目が増えたときだけ。
    fn keeps(&self, i: usize, f: &Feat, changed: &[(Option<&Entry>, Option<&Entry>)]) -> bool {
        let e = &self.entries[i];
        changed.iter().all(|(old, new)| {
            let Some(id) = old.or(*new).map(|c| c.id.as_str()) else {
                return true;
            };
            let tagged = |c: &Entry| !c.tags.is_empty();
            if id == e.id
                || f.near.iter().flatten().any(|(_, n)| n == id)
                || (e.top.is_some() && old.iter().chain(new).any(|c| tagged(c) && c.top == e.top))
            {
                return false;
            }
            let Some(c) = new.filter(|c| tagged(c)) else {
                return true;
            };
            [
                (e.content.as_deref(), c.content.as_deref()),
                (e.text.as_deref(), c.text.as_deref()),
            ]
            .into_iter()
            .zip(&f.near)
            .zip(NEAR_MIN)
            .all(|((pair, near), min)| match pair {
                (Some(v), Some(w)) => {
                    let s = dot(v, w);
                    s < min
                        || (near.len() == NEIGHBORS && near.last().is_some_and(|(n, _)| s <= *n))
                }
                _ => true,
            })
        })
    }

    fn feat(&self, i: usize) -> Arc<Feat> {
        match self.feats.get(&self.entries[i].id) {
            Some(f) => Arc::clone(f),
            None => Arc::new(self.compute(i)),
        }
    }

    fn scores(&self, f: &Feat) -> Vec<(String, f32)> {
        let (w, b) = self.weights;
        let mut out: Vec<(String, f32)> = self
            .tags
            .iter()
            .zip(&f.rows)
            .map(|(t, f)| (t.clone(), sigmoid(b + dot(&w, f))))
            .collect();
        out.sort_by(|a, b| b.1.total_cmp(&a.1));
        out
    }

    /// まだどのタグにも近くない語のうち、2 件以上の項目に出るもの。名前の語は、4 文字以上の英字だけ。
    fn new_words(&self, i: usize) -> Vec<String> {
        self.entries[i]
            .words
            .iter()
            .filter(|(src, w)| {
                let Some(&best) = self.best.get(w) else {
                    return false;
                };
                let latin = w.chars().filter(|c| c.is_ascii_alphabetic()).count() >= 4;
                best < 2.0 && self.df.get(w).is_some_and(|&n| n >= 2) && (*src != "名前" || latin)
            })
            .map(|(_, w)| w.clone())
            .collect()
    }

    /// 近いタグ付きの項目がなければ None。
    fn candidates(&self, i: usize) -> Option<(f32, Vec<TagCandidate>)> {
        let f = self.feat(i);
        if f.near.iter().all(Vec::is_empty) {
            return None;
        }
        let scores = self.scores(&f);
        let best = scores.first().map_or(0.0, |x| x.1);
        let mut tags: Vec<TagCandidate> = scores
            .into_iter()
            .filter(|(_, p)| *p >= 0.15)
            .take(4)
            .map(|(tag, p)| TagCandidate {
                tag,
                p: Some(p),
                on: p >= 0.5,
            })
            .collect();
        tags.extend(
            self.new_words(i)
                .into_iter()
                .take(2)
                .map(|tag| TagCandidate {
                    tag,
                    p: None,
                    on: false,
                }),
        );
        Some((best, tags))
    }

    fn keeps_place(
        &self,
        i: usize,
        f: &PlaceFeat,
        changed: &[(Option<&Entry>, Option<&Entry>)],
    ) -> bool {
        let e = &self.entries[i];
        changed.iter().all(|(old, new)| {
            let Some(id) = old.or(*new).map(|c| c.id.as_str()) else {
                return true;
            };
            if id == e.id || f.near.iter().flatten().any(|(_, n)| n == id) {
                return false;
            }
            let Some(c) = new.filter(|c| c.folder.is_some()) else {
                return true;
            };
            [
                (e.content.as_deref(), c.content.as_deref()),
                (e.text.as_deref(), c.text.as_deref()),
            ]
            .into_iter()
            .zip(&f.near)
            .zip(NEAR_MIN)
            .all(|((pair, near), min)| match pair {
                (Some(v), Some(w)) => {
                    let s = dot(v, w);
                    s < min
                        || (near.len() == NEIGHBORS && near.last().is_some_and(|(n, _)| s <= *n))
                }
                _ => true,
            })
        })
    }

    /// どこにも入っていない項目のフォルダの候補。中身・文章の近い、フォルダに入っている項目のフォルダを、近さで重みを付けて数える。
    fn compute_places(&self, i: usize) -> PlaceFeat {
        if self.entries[i].folder.is_some() {
            return PlaceFeat {
                places: Vec::new(),
                near: [Vec::new(), Vec::new()],
            };
        }
        let near = [
            self.near(
                i,
                &self.filed_content,
                |o| o.content.as_deref(),
                NEAR_MIN[0],
            ),
            self.near(i, &self.filed_text, |o| o.text.as_deref(), NEAR_MIN[1]),
        ];
        let mut score: HashMap<String, f32> = HashMap::new();
        let mut kinds = 0.0;
        for n in &near {
            let total: f32 = n.iter().map(|(s, _)| s.max(0.0)).sum();
            if total <= 0.0 {
                continue;
            }
            kinds += 1.0;
            for (s, j) in n {
                if let Some(f) = &self.entries[*j].folder {
                    *score.entry(f.clone()).or_default() += s.max(0.0) / total;
                }
            }
        }
        let places = if kinds == 0.0 {
            Vec::new()
        } else {
            let mut out: Vec<(String, f32)> = score
                .into_iter()
                .map(|(k, v)| (k, v / kinds))
                .filter(|(_, p)| *p >= 0.2)
                .collect();
            out.sort_by(|a, b| b.1.total_cmp(&a.1));
            out.truncate(3);
            out.into_iter()
                .map(|(folder, p)| PlaceCandidate {
                    folder,
                    p,
                    on: p >= 0.5,
                })
                .collect()
        };
        PlaceFeat {
            places,
            near: near.map(|n| {
                n.into_iter()
                    .map(|(s, j)| (s, self.entries[j].id.clone()))
                    .collect()
            }),
        }
    }

    fn places(&self, i: usize) -> Vec<PlaceCandidate> {
        if self.entries[i].folder.is_some() {
            return Vec::new();
        }
        match self.places_cache.get(&self.entries[i].id) {
            Some(p) => p.places.clone(),
            None => self.compute_places(i).places,
        }
    }

    /// タグのない、まだ確認していない項目の候補。どこにも入っていないもの、フォルダに入っているもの、
    /// 候補の出ないものの順に、それぞれ自信の高い順に並べる。近いタグ付きの項目がなく、フォルダの候補もないものは出さない。
    /// stale になったら、残りは見ない。
    fn suggest(&self, stale: impl Fn() -> bool) -> HashMap<String, Suggestion> {
        let mut found: Vec<_> = self
            .entries
            .iter()
            .enumerate()
            .filter(|(_, e)| {
                e.tags.is_empty()
                    && (e.content.is_some() || e.text.is_some())
                    && !self.reviewed.contains(&e.id)
            })
            .take_while(|_| !stale())
            .filter_map(|(i, e)| {
                let places = self.places(i);
                let (best, tags) = match self.candidates(i) {
                    Some(c) => c,
                    None if places.is_empty() => return None,
                    None => (0.0, Vec::new()),
                };
                let rank = if tags.is_empty() {
                    2
                } else {
                    u8::from(e.folder.is_some())
                };
                Some((rank, best, i, tags, places))
            })
            .collect();
        found.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.total_cmp(&a.1)));
        found
            .into_iter()
            .enumerate()
            .map(|(order, (_, _, i, tags, places))| {
                let s = Suggestion {
                    tags,
                    places,
                    order,
                    by: "ai",
                    at: 0,
                };
                (self.entries[i].id.clone(), s)
            })
            .collect()
    }

    fn log_loss(&self, w: &Weights, rows: &[([f32; 6], bool)]) -> f32 {
        let sum: f32 = rows
            .iter()
            .map(|(f, ok)| {
                let p = sigmoid(w.1 + dot(&w.0, f)).clamp(1e-4, 1.0 - 1e-4);
                if *ok { -p.ln() } else { -(1.0 - p).ln() }
            })
            .sum();
        sum / rows.len().max(1) as f32
    }

    /// 判断が LEARN_MIN 件あれば学習し、5 件に 1 件の取り分けで手の重みより当たるときだけ使う。
    fn learn(&self, ds: &[Decision]) -> Option<Weights> {
        let mut rows: Vec<([f32; 6], bool, bool)> = Vec::new();
        for d in ds {
            let (Some(f), Some(k)) = (
                self.feats.get(&d.item),
                self.tags.iter().position(|t| *t == d.tag),
            ) else {
                continue;
            };
            let held = crate::thumb::fnv(&[d.item.as_bytes()]).is_multiple_of(5);
            rows.push((f.rows[k], d.ok, held));
        }
        if rows.len() < LEARN_MIN {
            return None;
        }
        let split = |held: bool| -> Vec<([f32; 6], bool)> {
            rows.iter()
                .filter(|r| r.2 == held)
                .map(|r| (r.0, r.1))
                .collect()
        };
        let (train, test) = (split(false), split(true));
        let learned = fit(&train);
        let hand = self.log_loss(&(WEIGHTS, BIAS), &test);
        let mine = self.log_loss(&learned, &test);
        log::info!(
            "重みを学習した: {} 件（取り分け {} 件）、手の重み {hand:.3} / 学習 {mine:.3}",
            rows.len(),
            test.len()
        );
        (mine < hand).then_some(learned)
    }
}

/// 手の重みから始めるロジスティック回帰。
fn fit(rows: &[([f32; 6], bool)]) -> Weights {
    let (mut w, mut b) = (WEIGHTS, BIAS);
    let n = rows.len().max(1) as f32;
    for _ in 0..2000 {
        let (mut gw, mut gb) = ([0.0f32; 6], 0.0f32);
        for (f, ok) in rows {
            let e = sigmoid(b + dot(&w, f)) - if *ok { 1.0 } else { 0.0 };
            gw.iter_mut().zip(f).for_each(|(g, x)| *g += e * x);
            gb += e;
        }
        w.iter_mut()
            .zip(gw)
            .for_each(|(w, g)| *w -= 0.3 * (g / n + 0.01 * *w));
        b -= 0.3 * gb / n;
    }
    (w, b)
}

/// 候補を作るもとにする項目。
pub enum Source {
    All(Vec<StoredItem>),
    /// 前に作ったときから変わったものだけ。ほかは前のものを使う
    Changed {
        items: Vec<StoredItem>,
        removed: Vec<String>,
    },
}

fn build(
    root: &Path,
    thumbs: &Path,
    source: &Source,
    tops: &HashMap<String, String>,
    generation: u64,
    run: u64,
) -> Result<Option<Model>, String> {
    let path = vectors::path_for(thumbs);
    let ix = vectors::index(&path)?;
    let store = vectors::Store::open(&path)?;
    let old = || stale(root, run);
    let prev = last().get(root).cloned();
    let (items, mut entries) = match source {
        Source::All(items) => (items, Vec::new()),
        Source::Changed { items, removed } => {
            let p = prev.as_ref().ok_or("前に作った候補がない")?;
            let skip: HashSet<&str> = removed
                .iter()
                .map(String::as_str)
                .chain(items.iter().map(|it| it.id.as_str()))
                .collect();
            let kept: Vec<Entry> = p
                .entries
                .iter()
                .filter(|e| !skip.contains(e.id.as_str()))
                .cloned()
                .collect();
            (items, kept)
        }
    };
    let mut words: HashMap<String, Vec<f32>> = HashMap::new();
    if let Some(p) = &prev {
        for (_, w) in entries.iter().flat_map(|e| &e.words) {
            if let Some(v) = p.words.get(w) {
                words.entry(w.clone()).or_insert_with(|| v.clone());
            }
        }
    }
    for it in items {
        if old() {
            return Ok(None);
        }
        let v = ix.get(&it.id);
        let ws = words_of(it);
        for (_, w) in &ws {
            if !words.contains_key(w) {
                let vec = match prev.as_ref().and_then(|p| p.words.get(w)) {
                    Some(v) => v.clone(),
                    None => {
                        store.word(&format!("w:{w}"), || embed::text("sentence similarity", w))?
                    }
                };
                words.insert(w.clone(), vec);
            }
        }
        entries.push(Entry {
            id: it.id.clone(),
            folder: it.folder.clone(),
            top: it.folder.as_ref().and_then(|f| tops.get(f)).cloned(),
            tags: it.tags.clone(),
            content: v.and_then(|e| e.whole.clone()),
            text: v.and_then(|e| e.text.clone()),
            words: ws,
        });
    }
    let tags: Vec<String> = entries
        .iter()
        .flat_map(|e| e.tags.iter().cloned())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    // タグの一覧が前と同じなら、タグとの近さで決まるものは前のものを使える
    let same = prev.as_deref().filter(|p| p.tags == tags);
    let (tag_sim, tag_cls) = match same {
        Some(p) => (p.tag_sim.clone(), p.tag_cls.clone()),
        None => {
            let mut tag_sim = Vec::with_capacity(tags.len());
            let mut tag_cls = Vec::with_capacity(tags.len());
            for t in &tags {
                if old() {
                    return Ok(None);
                }
                tag_sim.push(store.word(&format!("ts:{t}"), || {
                    embed::text("sentence similarity", leaf(t))
                })?);
                tag_cls.push(store.word(&format!("tc:{t}"), || {
                    embed::text("classification", leaf(t))
                })?);
            }
            (tag_sim, tag_cls)
        }
    };
    let mut df: HashMap<String, usize> = HashMap::new();
    for (_, w) in entries.iter().flat_map(|e| &e.words) {
        *df.entry(w.clone()).or_default() += 1;
    }
    let mut tagged_content = Vec::new();
    let mut tagged_text = Vec::new();
    let mut filed_content = Vec::new();
    let mut filed_text = Vec::new();
    for (i, e) in entries.iter().enumerate() {
        if !e.tags.is_empty() {
            if e.content.is_some() {
                tagged_content.push(i);
            }
            if e.text.is_some() {
                tagged_text.push(i);
            }
        }
        if e.folder.is_some() {
            if e.content.is_some() {
                filed_content.push(i);
            }
            if e.text.is_some() {
                filed_text.push(i);
            }
        }
    }
    let mut m = Model {
        generation,
        peers: peers_of(&entries),
        tagged_content,
        tagged_text,
        filed_content,
        filed_text,
        entries,
        leaves: tags.iter().map(|t| leaf(t).to_lowercase()).collect(),
        tags,
        tag_sim,
        tag_cls,
        words,
        best: HashMap::new(),
        df,
        feats: HashMap::new(),
        places_cache: HashMap::new(),
        weights: (WEIGHTS, BIAS),
        reviewed: HashSet::new(),
    };
    m.best = m
        .words
        .iter()
        .map(|(w, v)| {
            let best = same
                .and_then(|p| p.best.get(w).copied())
                .unwrap_or_else(|| m.word_z(v).into_iter().fold(f32::MIN, f32::max));
            (w.clone(), best)
        })
        .collect();
    let (ds, reviewed) = decisions::load(root);
    m.reviewed = reviewed;
    let decided: HashSet<&str> = ds.iter().map(|d| d.item.as_str()).collect();
    let changed = same.map(|p| m.changed(p)).unwrap_or_default();
    let changed_any = prev.as_deref().map(|p| m.changed(p));
    let mut feats = HashMap::new();
    let mut places_cache = HashMap::new();
    let mut made = 0;
    for (i, e) in m.entries.iter().enumerate() {
        let open = e.tags.is_empty() && (e.content.is_some() || e.text.is_some());
        if !open && !decided.contains(e.id.as_str()) {
            continue;
        }
        if old() {
            return Ok(None);
        }
        let kept = same
            .and_then(|p| p.feats.get(&e.id))
            .filter(|f| m.keeps(i, f, &changed));
        let f = match kept {
            Some(f) => Arc::clone(f),
            None => {
                made += 1;
                Arc::new(m.compute(i))
            }
        };
        feats.insert(e.id.clone(), f);
        if open && e.folder.is_none() && !m.reviewed.contains(&e.id) {
            let kept = prev
                .as_deref()
                .and_then(|p| p.places_cache.get(&e.id))
                .filter(|pf| {
                    changed_any
                        .as_deref()
                        .is_some_and(|ch| m.keeps_place(i, pf, ch))
                });
            let pf = match kept {
                Some(pf) => Arc::clone(pf),
                None => Arc::new(m.compute_places(i)),
            };
            places_cache.insert(e.id.clone(), pf);
        }
    }
    log::info!("候補の特徴を作り直した: {made} / {} 件", feats.len());
    m.feats = feats;
    m.places_cache = places_cache;
    if let Some(w) = m.learn(&ds) {
        m.weights = w;
    }
    let saved = SavedWeights {
        weights: m.weights.0,
        bias: m.weights.1,
    };
    if let Ok(s) = serde_json::to_string(&saved) {
        let _ = store::write(&path.with_file_name("weights.json"), s);
    }
    Ok(Some(m))
}

/// 作り直すたびに増やす番号。
static RUN: AtomicU64 = AtomicU64::new(0);

/// ライブラリの場所ごとの、最後に始めた作り直しの番号。
fn runs() -> MutexGuard<'static, HashMap<PathBuf, u64>> {
    static R: OnceLock<Mutex<HashMap<PathBuf, u64>>> = OnceLock::new();
    R.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// root で run より新しい作り直しを始めたか、止めたか。
fn stale(root: &Path, run: u64) -> bool {
    runs().get(root) != Some(&run)
}

/// ライブラリの場所ごとの、最後に作った候補。
fn last() -> MutexGuard<'static, HashMap<PathBuf, Arc<Model>>> {
    static L: OnceLock<Mutex<HashMap<PathBuf, Arc<Model>>>> = OnceLock::new();
    L.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// 初めて提案した時刻を付ける。キャッシュのフォルダに残し、前から出ている提案は前の時刻を引き継ぐ。
fn stamp(thumbs: &Path, s: &mut HashMap<String, Suggestion>) {
    let path = vectors::path_for(thumbs).with_file_name("suggested.json");
    let prev: HashMap<String, u64> = store::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let now = crate::plugin::record::now_ms();
    let mut kept = HashMap::with_capacity(s.len());
    for (id, x) in s.iter_mut() {
        x.at = prev.get(id).copied().unwrap_or(now);
        kept.insert(id.clone(), x.at);
    }
    if let Ok(t) = serde_json::to_string(&kept) {
        let _ = store::write(&path, t);
    }
}

/// core のライブラリの作りかけの候補を捨て、作った候補も手放す。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn stop(core: &Core) {
    let root = match core.library_id() {
        Some(_) => match root_of(core.current()) {
            Ok(root) => Some(root),
            Err(_) => return,
        },
        None => None,
    };
    match root {
        Some(root) => {
            runs().remove(&root);
            last().remove(&root);
        }
        None => {
            runs().clear();
            last().clear();
        }
    }
}

/// 候補を作る裏の処理。ライブラリを閉じるときに止める。
pub static WORK: Kind = Kind {
    stop: |core, _| stop(core),
    policy: |s| match s {
        Scene::Library => Policy::Stop,
        Scene::Plugins { .. } | Scene::Exit => Policy::Keep,
    },
};

/// core のライブラリ（root）の候補を作り直し、できたら send で渡す。同じライブラリで新しく始めると、前のものは捨てる。
pub fn refresh(
    core: &Core,
    root: &Path,
    thumbs: &Path,
    source: Source,
    tops: HashMap<String, String>,
    generation: u64,
    send: impl FnOnce(HashMap<String, Suggestion>) + Send + 'static,
) {
    let run = RUN.fetch_add(1, Ordering::Relaxed) + 1;
    runs().insert(root.to_owned(), run);
    let (root, thumbs) = (root.to_owned(), thumbs.to_owned());
    background::spawn(core, &WORK, move || {
        let started = Instant::now();
        match build(&root, &thumbs, &source, &tops, generation, run) {
            Ok(Some(m)) => {
                let mut s = m.suggest(|| stale(&root, run));
                if stale(&root, run) {
                    return;
                }
                stamp(&thumbs, &mut s);
                log::info!(
                    "候補を作った: {} 件（{:.1} 秒）",
                    s.len(),
                    started.elapsed().as_secs_f32()
                );
                last().insert(root, Arc::new(m));
                send(s);
            }
            Ok(None) => {}
            Err(e) => log::warn!("候補を作れない: {e}"),
        }
    });
}

/// root で最後に作った候補が、写しのどの番号まで読んだものか。
pub fn built(root: &Path) -> Option<u64> {
    last().get(root).map(|m| m.generation)
}

/// タグを付ける欄に出す候補。root で最後に作ったものから、id にまだ付いていないタグを選ぶ。
pub fn suggest_tags(root: &Path, id: &str) -> Vec<String> {
    let Some(m) = last().get(root).cloned() else {
        return Vec::new();
    };
    let Some(i) = m.entries.iter().position(|e| e.id == id) else {
        return Vec::new();
    };
    let has = &m.entries[i].tags;
    let mut out: Vec<String> = m
        .scores(&m.feat(i))
        .into_iter()
        .filter(|(t, p)| *p >= 0.1 && !has.contains(t))
        .take(5)
        .map(|(t, _)| t)
        .collect();
    out.extend(m.new_words(i).into_iter().take(3));
    out
}
