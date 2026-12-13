//! 自動分類で読む区間を、プラグインの WASM に作らせてベクトルにする。
//! 形式の excerpt と、ショートカットの URL を受け持つ link の link-excerpt を裏で呼ぶ。
//! ベクトルにするのは 1 つのスレッドで、区間を作る側はそこへ 1 件ずつ渡す。

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, sync_channel};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use crate::Core;
use crate::ai::embed::{self, Fault};
use crate::ai::vectors::{self, Store};
use crate::background::{self, Kind, Policy, Scene};
use crate::library::{StoredItem, shortcut};
use crate::plugin::{By, ExcerptBudget, ExcerptMedia, ExcerptPart, Part, Registry, Runner};
use crate::store;
use crate::thumb;
use crate::work;

fn budget() -> ExcerptBudget {
    ExcerptBudget {
        max_image_parts: 240,
        max_audio_parts: 120,
        max_text_parts: 120,
        max_images: 3,
        edge: 512,
        max_audio_secs: 30.0,
    }
}

fn budget_key() -> String {
    let b = budget();
    format!(
        "{},{},{},{},{},{}",
        b.max_image_parts,
        b.max_audio_parts,
        b.max_text_parts,
        b.max_images,
        b.edge,
        b.max_audio_secs
    )
}

/// ベクトルにする 1 件。parts が空なら、thumb で代える。
struct Work {
    id: String,
    name: String,
    sig: String,
    parts: Vec<ExcerptPart>,
    thumb: Option<PathBuf>,
}

/// 区間を作る元。
enum Source {
    /// 拡張子と場所。
    File(String, PathBuf),
    /// ショートカットが指す URL。
    Url(String),
}

/// ライブラリごとの、いま動いている集めの中止の印。同じライブラリで新しく始めると、前のものを止める。
fn current() -> MutexGuard<'static, HashMap<String, Arc<AtomicBool>>> {
    static C: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    C.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn counts(parts: &[ExcerptPart]) -> String {
    let (mut images, mut audio, mut text) = (0, 0, 0);
    for p in parts {
        match p.media {
            ExcerptMedia::Images(_) => images += 1,
            ExcerptMedia::Audio(_) => audio += 1,
            ExcerptMedia::Text(_) => text += 1,
        }
    }
    format!("画像 {images}・音声 {audio}・文章 {text}")
}

/// 項目の文章。タグは候補として当てるものなので入れない。
pub fn text_of(it: &StoredItem) -> String {
    let mut s = it.name.replace(['_', '-'], " ");
    for t in [Some(&it.memo), it.body.as_ref()].into_iter().flatten() {
        if !t.is_empty() {
            s.push('\n');
            s.push_str(t);
        }
    }
    s
}

fn hash(s: &str) -> String {
    format!("{:016x}", thumb::fnv(&[s.as_bytes()]))
}

/// core のライブラリの作りかけを止める。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn stop(core: &Core) {
    let mut c = current();
    c.retain(|library, stop| {
        let hit = core.library_id().is_none_or(|id| id == library);
        if hit {
            stop.store(true, Ordering::Relaxed);
        }
        !hit
    });
}

/// ベクトルを作る裏の処理。区間をプラグインに作らせるので、プラグインを読み直すときも止める。
pub static WORK: Kind = Kind {
    stop: |core, _| stop(core),
    policy: |s| match s {
        Scene::Plugins { .. } | Scene::Library => Policy::Stop,
        Scene::Exit => Policy::Keep,
    },
};

/// core のライブラリの items のベクトルを、変わったものだけ作り直す。同じライブラリで新しく始めると、前のものは止める。
pub fn collect(core: &Core, plugins: &Arc<Registry>, items: &[StoredItem], thumbs: &Path) {
    let Some(library) = core.library_id() else {
        return;
    };
    let stop = Arc::new(AtomicBool::new(false));
    if let Some(prev) = current().insert(library.to_owned(), Arc::clone(&stop)) {
        prev.store(true, Ordering::Relaxed);
    }
    if !embed::installed() {
        log::info!("モデルがないので、ベクトルを作らない");
        return;
    }
    let mut store = match Store::open(&vectors::path_for(thumbs)) {
        Ok(s) => s,
        Err(e) => {
            log::warn!("ベクトルのキャッシュを開けない: {e}");
            return;
        }
    };
    let keep: HashSet<String> = items.iter().map(|it| it.id.clone()).collect();
    match store.retain(&keep) {
        Ok(n) if n > 0 => log::info!("消えた項目のベクトルを片付けた: {n} 件"),
        Ok(_) => {}
        Err(e) => log::warn!("消えた項目のベクトルを片付けられない: {e}"),
    }
    let (have_text, have_content) = (store.text_sigs(), store.content_sigs());
    let texts: Vec<(String, String, String)> = items
        .iter()
        .filter_map(|it| {
            let text = text_of(it);
            let sig = hash(&text);
            (have_text.get(&it.id) != Some(&sig)).then(|| (it.id.clone(), sig, text))
        })
        .collect();
    let (tx, rx) = sync_channel::<Work>(1);
    let mut wasm = VecDeque::new();
    let mut by_thumb = Vec::new();
    let key = budget_key();
    for it in items.iter().filter(|it| !it.note) {
        let ext = it.ext.to_lowercase();
        let thumb = it.source_thumb().filter(|t| store::is_file(t)).cloned();
        let link = (ext == shortcut::EXT)
            .then(|| shortcut::url_of(&it.file))
            .flatten()
            .and_then(|url| plugins.link_excerpt_owner(&url).map(|owner| (url, owner)));
        let (source, owner) = match link {
            Some((url, owner)) => (Some(Source::Url(url)), Some(owner)),
            None => (
                (plugins.handles(&ext, Part::Excerpt) == Some(By::Wasm))
                    .then(|| Source::File(ext.clone(), it.file.clone())),
                plugins.excerpt_owner(&ext),
            ),
        };
        let sig = match (owner, thumb.as_ref()) {
            (Some(owner), _) => format!("{}|{owner}|{key}", it.mtime),
            (None, Some(t)) => format!(
                "{}|thumb|{}",
                it.mtime,
                t.file_name().unwrap_or_default().to_string_lossy()
            ),
            (None, None) => continue,
        };
        if have_content.get(&it.id) == Some(&sig) {
            continue;
        }
        let work = Work {
            id: it.id.clone(),
            name: core.label(&it.id, &format!("{}.{}", it.name, it.ext)),
            sig,
            parts: Vec::new(),
            thumb,
        };
        match source {
            Some(s) => wasm.push_back((s, work)),
            None => by_thumb.push(work),
        }
    }
    log::info!(
        "ベクトルを作る: 文章 {} 件・WASM {} 件・サムネイル {} 件",
        texts.len(),
        wasm.len(),
        by_thumb.len()
    );
    {
        let stop = Arc::clone(&stop);
        let at = core.clone();
        let total = texts.len() + wasm.len() + by_thumb.len();
        let task = (total > 0)
            .then(|| work::begin(core, work::Kind::Vector, total, Some(Arc::clone(&stop))));
        background::spawn(core, &WORK, move || {
            if embed_all(&mut store, texts, by_thumb, &rx, &stop, task.as_ref()) {
                crate::ai::api::refresh_suggestions(&at, true);
            }
        });
    }
    let plugins = Arc::clone(plugins);
    let library = library.to_owned();
    background::spawn(core, &WORK, move || {
        let mut runner = Runner::new(plugins);
        runner.set_stop(Arc::clone(&stop));
        while let Some((source, mut work)) = crate::priority::take_first(
            &mut wasm,
            &crate::priority::shown(Some(&library)),
            |(_, w)| &w.id,
        ) {
            if stop.load(Ordering::Relaxed) {
                return;
            }
            let started = Instant::now();
            let made = match &source {
                Source::File(ext, file) => runner.excerpt(ext, file, budget()),
                Source::Url(url) => runner.link_excerpt(url, budget()),
            };
            match made {
                Some(Ok(parts)) => {
                    log::info!(
                        "区間を作った: {} {}（{:.1} 秒）",
                        work.name,
                        counts(&parts),
                        started.elapsed().as_secs_f32()
                    );
                    work.parts = parts;
                }
                Some(Err(e)) => log::warn!("区間を作れない: {}: {e}", work.name),
                None => {}
            }
            if tx.send(work).is_err() {
                return;
            }
        }
    });
}

/// AI の子プロセスが続けてこれだけ失敗したら、残りをあきらめる。
const ENGINE_FAULTS: usize = 3;

/// 続けられる失敗なら true。engine は、AI の子プロセスが続けて失敗した数。
fn skip(what: &str, e: &Fault, engine: &mut usize) -> bool {
    log::warn!("ベクトルにできない: {what}: {e}");
    *engine = match e {
        Fault::Input(_) => 0,
        Fault::Engine(_) => *engine + 1,
    };
    *engine < ENGINE_FAULTS
}

/// texts は（ID・sig・文章）。区間はすべて揃ってから保存するので、途中で止めたものは次に作り直す。
/// 読めない項目は sig だけ残して飛ばし、中身が変わるまで再試行しない。止めたか、続けられなくなったら false。
fn embed_all(
    store: &mut Store,
    texts: Vec<(String, String, String)>,
    by_thumb: Vec<Work>,
    rx: &Receiver<Work>,
    stop: &AtomicBool,
    task: Option<&work::Task>,
) -> bool {
    let started = Instant::now();
    let n = texts.len();
    let mut engine = 0;
    let fail = |e: String| {
        log::warn!("{e}");
        if let Some(t) = task {
            t.fail(None, &e);
        }
        false
    };
    let step = || {
        if let Some(t) = task {
            t.advance(1);
        }
    };
    for (id, sig, text) in texts {
        if stop.load(Ordering::Relaxed) {
            return false;
        }
        match embed::text("classification", &text) {
            Ok(v) => {
                engine = 0;
                if let Err(e) = store.put_text(&id, &sig, &v) {
                    return fail(format!("ベクトルを保存できません：{e}"));
                }
            }
            Err(e) if skip(&id, &e, &mut engine) => {
                if matches!(e, Fault::Input(_))
                    && let Err(e) = store.put_text_skip(&id, &sig)
                {
                    return fail(format!("ベクトルを保存できません：{e}"));
                }
            }
            Err(e) => return fail(format!("AI の処理が続けて失敗しました：{e}")),
        }
        step();
    }
    if n > 0 {
        log::info!(
            "文章をベクトルにした: {n} 件（{:.1} 秒）",
            started.elapsed().as_secs_f32()
        );
    }
    for w in by_thumb.into_iter().chain(received(rx, stop)) {
        if stop.load(Ordering::Relaxed) {
            return false;
        }
        match embed_work(&w, stop) {
            Ok(Some((whole, parts))) => {
                engine = 0;
                if let Err(e) = store.put_content(&w.id, &w.sig, whole.as_deref(), &parts) {
                    return fail(format!("ベクトルを保存できません：{e}"));
                }
            }
            Err(e) if skip(&w.name, &e, &mut engine) => {
                if matches!(e, Fault::Input(_))
                    && let Err(e) = store.put_content(&w.id, &w.sig, None, &[])
                {
                    return fail(format!("ベクトルを保存できません：{e}"));
                }
            }
            Ok(None) => return false,
            Err(e) => return fail(format!("AI の処理が続けて失敗しました：{e}")),
        }
        step();
    }
    !stop.load(Ordering::Relaxed)
}

/// 届いたものを順に渡す。止めたら終える。
fn received<'a>(rx: &'a Receiver<Work>, stop: &'a AtomicBool) -> impl Iterator<Item = Work> + 'a {
    std::iter::from_fn(move || {
        loop {
            if stop.load(Ordering::Relaxed) {
                return None;
            }
            match rx.recv_timeout(Duration::from_secs(1)) {
                Ok(w) => return Some(w),
                Err(RecvTimeoutError::Disconnected) => return None,
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
    })
}

type Embedded = (Option<Vec<f32>>, Vec<vectors::Part>);

/// 止めたら None。
fn embed_work(w: &Work, stop: &AtomicBool) -> Result<Option<Embedded>, Fault> {
    let started = Instant::now();
    let mut parts = Vec::with_capacity(w.parts.len());
    for p in &w.parts {
        if stop.load(Ordering::Relaxed) {
            return Ok(None);
        }
        parts.push(vectors::Part {
            start: p.start,
            end: p.end,
            kind: kind_of(&p.media),
            vec: embed::media(&p.media)?,
        });
    }
    let whole = if let Some(first) = parts.first() {
        let mut sum = vec![0.0; first.vec.len()];
        for p in &parts {
            sum.iter_mut().zip(&p.vec).for_each(|(s, x)| *s += x);
        }
        Some(embed::normalize(sum))
    } else if let Some(t) = &w.thumb {
        let bytes = store::read(t).map_err(|e| Fault::Input(e.to_string()))?;
        Some(embed::image(&bytes)?)
    } else {
        None
    };
    log::info!(
        "ベクトルにした: {} {}（{:.1} 秒）",
        w.name,
        if parts.is_empty() {
            "サムネイル".to_owned()
        } else {
            format!("区間 {}", parts.len())
        },
        started.elapsed().as_secs_f32()
    );
    Ok(Some((whole, parts)))
}

fn kind_of(m: &ExcerptMedia) -> &'static str {
    match m {
        ExcerptMedia::Images(_) => "images",
        ExcerptMedia::Audio(_) => "audio",
        ExcerptMedia::Text(_) => "text",
    }
}
