use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::sync_channel;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use serde::Serialize;

use super::{Entry, Failed, Place, Shown, ThumbFiles, ext_of, is_executable};
use crate::Core;
use crate::library::{content_version, shortcut};
use crate::plugin::{By, Fit, Media, Part, Registry, Runner};
use crate::session::{Current, with, with_session};
use crate::store;
use crate::thumb;

/// サムネイルのために取り出す大きさの上限。
const THUMB_SOURCE_MAX: u64 = 256 << 20;
/// サムネイルを待っている取り出し済みのファイルの数の上限。
const THUMB_QUEUE: usize = 4;
/// キューに加えて、処理中と書き込み中の 1 件ずつが同時に置かれる。
const THUMB_HELD: usize = THUMB_QUEUE + 2;

type Jobs = HashMap<u32, Arc<AtomicBool>>;

fn jobs() -> &'static Mutex<Jobs> {
    static J: OnceLock<Mutex<Jobs>> = OnceLock::new();
    J.get_or_init(Mutex::default)
}

fn job_flag(job: u32) -> Arc<AtomicBool> {
    let mut g = jobs().lock().unwrap_or_else(PoisonError::into_inner);
    Arc::clone(g.entry(job).or_default())
}

fn end_job(job: u32) {
    jobs()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(&job);
}

struct Opened {
    place: Place,
    plugins: Arc<Registry>,
}

fn open(cur: &Current, id: &str) -> Result<Opened, String> {
    with_session(cur, |s| {
        let (path, ext) = s.lib.asset(id)?;
        if s.plugins.handles(&ext, Part::Archive).is_none() {
            return Err(format!(
                "「.{ext}」の内容を読み取れるプラグインがありません"
            ));
        }
        Ok(Opened {
            place: Place::new(&s.archives, id, path, &ext)?,
            plugins: Arc::clone(&s.plugins),
        })
    })
}

fn runner_of(plugins: &Arc<Registry>, stop: Arc<AtomicBool>) -> Runner {
    let mut r = Runner::new(Arc::clone(plugins));
    r.set_stop(stop);
    r
}

/// 止められる長い処理を動かす。
fn working<T>(job: u32, f: impl FnOnce(Arc<AtomicBool>) -> Result<T, Failed>) -> Result<T, Failed> {
    let r = f(job_flag(job));
    end_job(job);
    r
}

#[derive(Serialize)]
pub struct Listed {
    #[serde(flatten)]
    entry: Entry,
    executable: bool,
}

pub fn archive_entries(
    core: &Core,
    id: String,
    password: Option<String>,
    job: u32,
) -> Result<Vec<Listed>, Failed> {
    let cur = core.current();
    let o = open(cur, &id)?;
    let list = working(job, |stop| {
        o.place
            .entries(&mut runner_of(&o.plugins, stop), password.as_deref())
    })?;
    Ok(list
        .into_iter()
        .map(|entry| Listed {
            executable: is_executable(&entry.ext()),
            entry,
        })
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extracted {
    id: String,
    file_path: PathBuf,
}

/// path を取り出し、中のファイルの ID で読めるようにする。
pub fn archive_extract(
    core: &Core,
    id: String,
    path: String,
    password: Option<String>,
    job: u32,
) -> Result<Extracted, Failed> {
    let cur = core.current();
    let o = open(cur, &id)?;
    let inner = format!("{id}!{path}");
    let password = password.as_deref();
    let (file, info) = working(job, |stop| {
        let mut runner = runner_of(&o.plugins, stop);
        let entries = o.place.entries(&mut runner, password)?;
        let entry = entries
            .iter()
            .find(|e| e.path == path)
            .ok_or_else(|| format!("「{path}」がアーカイブの中に見つかりません"))?;
        let owner = o.plugins.thumb_version(&entry.ext()).unwrap_or_default();
        let info = o.place.thumb_files(entry, thumb::edge(), &owner).info();
        Ok((o.place.extract(&mut runner, entry, password, job)?, info))
    })?;
    let cur = core.current();
    with_session(cur, |s| {
        s.lib.set_extracted(inner.clone(), file.clone(), info);
        Ok(())
    })?;
    Ok(Extracted {
        id: inner,
        file_path: file,
    })
}

/// アーカイブ id の中の path のサムネイルの場所。まだ作っていなければ None。
pub fn entry_thumb(core: &Core, id: &str, path: &str) -> Result<Option<PathBuf>, String> {
    let o = open(core.current(), id)?;
    let owner = o.plugins.thumb_version(&ext_of(path)).unwrap_or_default();
    Ok(o.place.shown_thumb(path, thumb::edge(), &owner))
}

/// 取り出し済みのファイルを文字列として読む。
pub fn archive_text(core: &Core, id: String, path: String) -> Result<String, String> {
    let cur = core.current();
    let file = with(cur, |l| Ok(l.path(&format!("{id}!{path}"))?.to_owned()))?;
    let bytes = store::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn archive_waveform(core: &Core, id: String, path: String) -> Result<Vec<u8>, String> {
    let cur = core.current();
    let place = open(cur, &id)?.place;
    Ok(place.wave(&path).unwrap_or_default())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ThumbNews<'a> {
    job: u32,
    id: &'a str,
    path: &'a str,
    /// サムネイルの版。null なら、サムネイルを生成できなかった。
    thumb: Option<String>,
    thumb_path: Option<&'a Path>,
    width: u32,
    height: u32,
    wave: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    fit: Option<Fit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    media: Option<Media>,
}

fn tell(core: &Core, job: u32, id: &str, path: &str, shown: Option<&Shown>) {
    let (width, height) = shown.map_or((0, 0), |s| s.size);
    let info = shown.and_then(|s| s.info);
    core.emit(
        patchouli_proto::event::THUMBNAIL,
        serde_json::json!({ "archive": ThumbNews {
            job,
            id,
            path,
            thumb: shown.map(|s| content_version(&s.file, 0.0)),
            thumb_path: shown.map(|s| s.file.as_path()),
            width,
            height,
            wave: shown.is_some_and(|s| s.wave),
            fit: info.map(|i| i.fit),
            media: info.and_then(|i| i.media),
        } }),
    );
}

/// 一時的な失敗は記録せず、次に表示したときにやり直す。画像を置けたかを返す。
fn make_thumb(runner: &mut Runner, e: &Entry, src: &Path, at: &ThumbFiles) -> bool {
    match runner.thumbnail(&e.ext(), src, thumb::edge()) {
        Ok(Some(made)) => {
            let info = thumb::Info {
                fit: made.fit,
                media: made.media,
            };
            if let Ok(json) = serde_json::to_vec(&info) {
                thumb::keep(&at.info, &json);
            }
            made.image.is_some_and(|image| {
                thumb::place(&image, made.size, &at.png)
                    .inspect_err(|err| log::warn!("{}: {err}", e.path))
                    .is_ok()
            })
        }
        Ok(None) => {
            let _ = store::write(&at.none, []);
            false
        }
        Err(err) => {
            log::warn!("{}: {err}", e.path);
            false
        }
    }
}

/// プラグインが作ったもの（音声ならジャケット）があれば描かない。
fn draw_wave_thumb(at: &ThumbFiles, wave: &[u8], ratio: f64) -> Result<(), String> {
    if store::exists(&at.png) || store::exists(&at.drawn) {
        return Ok(());
    }
    thumb::keep(&at.drawn, &thumb::draw_wave(wave, ratio)?);
    Ok(())
}

#[derive(Clone, Copy)]
struct Needs {
    wasm: bool,
    wave: bool,
}

struct Target {
    entry: Entry,
    file: PathBuf,
    needs: Needs,
    at: ThumbFiles,
}

/// 波形を作り、ジャケットがなければサムネイルにする。待っている間は次のファイルの取り出しも止まる。
fn make_wave(runner: &mut Runner, plugins: &Registry, t: &Target) {
    let ext = t.entry.ext();
    let made = match thumb::make_wave(runner, &ext, &t.file) {
        Some(Ok(wave)) => wave,
        Some(Err(err)) => {
            log::warn!("波形を作れない: {}: {err}", t.entry.path);
            return;
        }
        None => return,
    };
    thumb::keep(&t.at.wave, &made);
    if let Err(err) = draw_wave_thumb(&t.at, &made, plugins.ratio_of(&ext)) {
        log::warn!("{}: {err}", t.entry.path);
    }
}

/// paths のサムネイルと波形を作り、できたものから thumbnail で知らせる。
/// パスワードの付いたものは、password がなければ飛ばす。
pub fn archive_thumbs(
    core: &Core,
    id: String,
    paths: Vec<String>,
    password: Option<String>,
    job: u32,
) -> Result<(), Failed> {
    let cur = core.current();
    let o = open(cur, &id)?;
    let password = password.as_deref();
    working(job, |stop| {
        let mut runner = runner_of(&o.plugins, Arc::clone(&stop));
        let entries = o.place.entries(&mut runner, password)?;
        let by_path: HashMap<&str, &Entry> = entries.iter().map(|e| (e.path.as_str(), e)).collect();
        let edge = thumb::edge();
        let mut missing: Vec<(&Entry, Needs, ThumbFiles)> = Vec::new();
        for path in &paths {
            let Some(&e) = by_path.get(path.as_str()) else {
                continue;
            };
            let ext = e.ext();
            let by = |part| ext != shortcut::EXT && o.plugins.handles(&ext, part) == Some(By::Wasm);
            let (wasm, waves) = (by(Part::Thumbnail), by(Part::Waveform));
            if (e.encrypted && password.is_none()) || !(wasm || waves) {
                continue;
            }
            if e.size == 0 || e.size > THUMB_SOURCE_MAX {
                tell(core, job, &id, path, None);
                continue;
            }
            let owner = o.plugins.thumb_version(&ext).unwrap_or_default();
            let at = o.place.thumb_files(e, edge, &owner);
            let info = at.info();
            let tried =
                !wasm || store::exists(&at.png) || store::exists(&at.none) || info.is_some();
            let needs = Needs {
                wasm: !tried,
                wave: waves && !store::exists(&at.wave),
            };
            if !needs.wasm && !needs.wave {
                if waves
                    && at.shown().is_none()
                    && let Ok(wave) = store::read(&at.wave)
                    && let Err(err) = draw_wave_thumb(&at, &wave, o.plugins.ratio_of(&ext))
                {
                    log::warn!("{}: {err}", e.path);
                }
                tell(core, job, &id, path, at.shown().as_ref());
                continue;
            }
            if let Some(shown) = at.shown() {
                tell(core, job, &id, path, Some(&shown));
            }
            missing.push((e, needs, at));
        }
        if missing.is_empty() {
            return Ok(());
        }
        let files: Vec<&Entry> = missing.iter().map(|m| m.0).collect();
        let outputs = o.place.thumb_outputs(&files, THUMB_HELD, job)?;
        let targets: Vec<Target> = missing
            .into_iter()
            .zip(&outputs)
            .map(|((e, needs, at), out)| Target {
                entry: e.clone(),
                file: out.file.clone(),
                needs,
                at,
            })
            .collect();
        let (finished, ready) = sync_channel::<usize>(THUMB_QUEUE);
        let maker = {
            let (core, plugins, id) = (core.clone(), Arc::clone(&o.plugins), id.clone());
            let stop = Arc::clone(&stop);
            std::thread::spawn(move || {
                let mut runner = runner_of(&plugins, Arc::clone(&stop));
                for i in ready {
                    let Some(t) = targets.get(i) else {
                        continue;
                    };
                    if !stop.load(Ordering::Relaxed) {
                        if let Some(parent) = t.at.png.parent()
                            && let Err(err) = store::create_dir_all(parent)
                        {
                            log::warn!("{}: {err}", parent.display());
                        }
                        if t.needs.wasm && make_thumb(&mut runner, &t.entry, &t.file, &t.at) {
                            tell(&core, job, &id, &t.entry.path, t.at.shown().as_ref());
                        }
                        if t.needs.wave {
                            make_wave(&mut runner, &plugins, t);
                        }
                        if !stop.load(Ordering::Relaxed) {
                            tell(&core, job, &id, &t.entry.path, t.at.shown().as_ref());
                        }
                    }
                    let _ = store::remove_file(&t.file);
                }
            })
        };
        let r = runner.archive_extract(
            &o.place.ext,
            &o.place.src,
            &outputs,
            password,
            Some(finished),
        );
        let _ = maker.join();
        o.place.end_work(job);
        if stop.load(Ordering::Relaxed) {
            return Ok(());
        }
        r.map_err(|e| Failed::of(e, password))
    })
}

pub fn archive_stop(job: u32) {
    job_flag(job).store(true, Ordering::Relaxed);
}
