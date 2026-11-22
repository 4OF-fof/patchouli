use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use crate::Core;
use crate::background;
use crate::framed::Raw;
use crate::library::cache::Cache;
use crate::library::{Changes, CustomThumb, StoredItem, shortcut};
use crate::plugin::{By, Fit, Media, Part, Reads, Registry};
use crate::session::{Current, with_session};
use crate::settings;
use crate::thumb;
use crate::thumb::custom;

pub fn reads_now(plugins: &Registry, before: Option<&Reads>, ext: &str) -> Reads {
    before.map_or_else(Reads::new, |r| {
        r.keys()
            .map(|k| (k.clone(), plugins.thumb_setting(ext, k)))
            .collect()
    })
}

/// サムネイルがあるか。置き場には項目の数だけファイルがあり、1 つずつ確かめると遅いので、フォルダごとに一度に読む
#[derive(Default)]
struct Present(HashMap<PathBuf, HashSet<std::ffi::OsString>>);

impl Present {
    fn names(&mut self, dir: &Path) -> &mut HashSet<std::ffi::OsString> {
        self.0.entry(dir.to_owned()).or_insert_with(|| {
            std::fs::read_dir(dir)
                .map(|rd| rd.flatten().map(|e| e.file_name()).collect())
                .unwrap_or_default()
        })
    }

    fn has(&mut self, p: &Path) -> bool {
        match (p.parent(), p.file_name()) {
            (Some(dir), Some(name)) => self.names(dir).contains(name),
            _ => p.exists(),
        }
    }

    fn forget(&mut self, p: &Path) {
        if let (Some(dir), Some(name)) = (p.parent(), p.file_name()) {
            self.names(dir).remove(name);
        }
    }
}

/// 元のファイルの更新日時と大きさ。Windows ではフォルダを読んだときに届くので、フォルダごとに一度に読む
#[derive(Default)]
struct Stats(HashMap<PathBuf, HashMap<std::ffi::OsString, std::fs::Metadata>>);

impl Stats {
    fn of(&mut self, p: &Path) -> Option<std::fs::Metadata> {
        if let (Some(dir), Some(name)) = (p.parent(), p.file_name()) {
            let list = self.0.entry(dir.to_owned()).or_insert_with(|| {
                std::fs::read_dir(dir)
                    .map(|rd| {
                        rd.flatten()
                            .filter_map(|e| Some((e.file_name(), e.metadata().ok()?)))
                            // リンクは、たどった先を問い合わせる
                            .filter(|(_, m)| !m.file_type().is_symlink())
                            .collect()
                    })
                    .unwrap_or_default()
            });
            if let Some(m) = list.get(name) {
                return Some(m.clone());
            }
        }
        std::fs::metadata(p).ok()
    }
}

pub fn plan_thumbs<'a>(
    plugins: &Registry,
    thumbs: &Path,
    cache: &Cache,
    items: impl IntoIterator<Item = &'a mut StoredItem>,
) -> (Vec<thumb::Job>, Vec<PathBuf>, bool) {
    let reads = match cache.thumb_reads() {
        Ok(reads) => reads,
        // 前に読んだ値が分からないと場所を決められないので、写しにある場所のまま、作りも片付けもしない
        Err(e) => {
            log::warn!("{e}");
            return (Vec::new(), Vec::new(), false);
        }
    };
    let infos = cache.thumb_infos().unwrap_or_else(|e| {
        log::warn!("{e}");
        HashMap::new()
    });
    let mixed = cache.take_mixed_thumbs();
    let customs = custom::Names::read(cache.library_root());
    let mut made = Present::default();
    let mut stats = Stats::default();
    let mut jobs = Vec::new();
    let mut current = Vec::new();
    let mut all = true;
    for it in items {
        // 写しにあった場所は、消されていることもあるので確かめ直す
        it.thumb = None;
        it.wave_thumb = false;
        it.custom_thumb = None;
        it.standard_thumb = None;
        let by = plugins.handles(&it.ext, Part::Thumbnail);
        let info = infos.get(&it.file).filter(|_| by == Some(By::Wasm));
        it.fit = info.map(|i| i.fit);
        it.media = info.and_then(|i| i.media);
        let chosen = customs.find(&it.id);
        // 音声は、波形をサムネイルにすることがある
        let waves = it.media == Some(Media::Audio);
        if by.is_none() && !waves {
            if let Some(c) = chosen {
                show_custom(it, c);
            }
            continue;
        }
        // 値が変わっていれば、場所が変わって作り直しになる
        let now = reads_now(plugins, reads.get(&it.file), &it.ext);
        let Some(src) = stats.of(&it.file) else {
            all = false;
            continue;
        };
        let Some(out) = thumb::path_of(thumbs, &it.id, &src, &now) else {
            all = false;
            continue;
        };
        current.push(out.clone());
        // 前の版は、波形から描いたものもジャケットと同じ場所に置いていて、見分けられないので作り直す
        if mixed && waves {
            let _ = std::fs::remove_file(&out);
            made.forget(&out);
        }
        if it.ext == shortcut::EXT && it.width.zip(it.height) == Some(shortcut::DRAWN_ICON) {
            let _ = std::fs::remove_file(&out);
            made.forget(&out);
            (it.width, it.height) = (None, None);
        }
        let drawn = waves
            .then(|| thumb::wave_thumb_path_of(thumbs, &it.id, &src))
            .flatten();
        let found = if made.has(&out) {
            Some(out)
        } else {
            drawn.filter(|p| made.has(p))
        };
        // 出し方が分からないものは、サムネイルがあっても作り直して聞く
        let ask = by == Some(By::Wasm) && info.is_none();
        if let Some(found) = found {
            if it.width.is_none()
                && let Ok(s) = imagesize::size(&found)
            {
                (it.width, it.height) = (Some(s.width as u32), Some(s.height as u32));
            }
            it.wave_thumb = thumb::is_wave_thumb(&found);
            it.thumb = Some(found);
        }
        if (it.thumb.is_none() || ask) && by == Some(By::Wasm) {
            thumb::start_making(&it.file);
            jobs.push(thumb::Job {
                id: it.id.clone(),
                src: it.file.clone(),
                ext: it.ext.clone(),
                dir: thumbs.to_owned(),
                mtime: it.mtime,
            });
        }
        if let Some(c) = chosen {
            show_custom(it, c);
        }
    }
    (jobs, current, all)
}

fn show_custom(it: &mut StoredItem, (path, custom): (PathBuf, CustomThumb)) {
    it.standard_thumb = it.thumb.take().filter(|_| !it.wave_thumb);
    it.wave_thumb = false;
    it.thumb = Some(path);
    it.custom_thumb = Some(custom);
}

/// 裏でサムネイルを作り、できたものから画面へ知らせる。
/// プラグインが画像を作らなかったもので、波形がもうあれば、波形をサムネイルにする。
pub fn make_thumbs(core: &Core, plugins: &Arc<Registry>, cache: &Cache, jobs: Vec<thumb::Job>) {
    thumb::make_all(plugins, jobs, |j, p| {
        thumb::end_making(&j.src);
        let out = p.and_then(|p| {
            tell_info(core, cache, &j.id, &j.src, p.info, p.size);
            Some((p.out?, p.size?, p.reads))
        });
        let made = match out {
            Some((out, size, reads)) => {
                tell_thumb(core, cache, &j.id, &j.src, &out, size, &reads);
                Ok(())
            }
            None => wave_thumb(core, cache, plugins, &j.dir, &j.id, &j.src, &j.ext),
        };
        if let Err(e) = made {
            log::warn!("波形をサムネイルにできない: {e}");
        }
    })
}

/// プラグインが返した出し方を残し、変わっていれば画面へ知らせる。
fn tell_info(
    core: &Core,
    cache: &Cache,
    id: &str,
    src: &Path,
    info: thumb::Info,
    size: Option<(u32, u32)>,
) {
    let Some((it, changed)) = cache
        .set_thumb_info(src, info, size)
        .inspect_err(|e| log::warn!("{e}"))
        .ok()
        .flatten()
    else {
        return;
    };
    if changed {
        core.emit(
            "thumbnail-info",
            InfoReady {
                id,
                name: &it.name,
                ext: &it.ext,
                fit: info.fit,
                media: info.media,
                width: it.width,
                height: it.height,
            },
        );
    }
}

pub fn wave_thumb(
    core: &Core,
    cache: &Cache,
    plugins: &Registry,
    thumbs: &Path,
    id: &str,
    src: &Path,
    ext: &str,
) -> Result<(), String> {
    let err = || format!("{} の読み込みに失敗しました", src.display());
    let Some(wave) = thumb::wave_path(thumbs, id, src).and_then(|p| std::fs::read(p).ok()) else {
        return Ok(());
    };
    let reads = reads_now(plugins, cache.thumb_read(src)?.as_ref(), ext);
    // プラグインが作ったもの（音声ならジャケット）があれば、そちらをサムネイルにする
    if thumb::path_for(thumbs, id, src, &reads)
        .ok_or_else(err)?
        .exists()
    {
        return Ok(());
    }
    let out = thumb::wave_thumb_path(thumbs, id, src).ok_or_else(err)?;
    if out.exists() {
        return Ok(());
    }
    let png = thumb::draw_wave(&wave, plugins.ratio_of(ext))?;
    let size = imagesize::blob_size(&png).map_err(|e| format!("{}: {e}", src.display()))?;
    thumb::keep(&out, &png);
    if !out.exists() {
        return Err(err());
    }
    tell_thumb(
        core,
        cache,
        id,
        src,
        &out,
        (size.width as u32, size.height as u32),
        &reads,
    );
    Ok(())
}

pub fn tell_thumb(
    core: &Core,
    cache: &Cache,
    id: &str,
    src: &Path,
    file: &Path,
    (width, height): (u32, u32),
    reads: &Reads,
) {
    let shown = cache
        .set_thumb(src, file, (width, height), reads)
        .inspect_err(|e| log::warn!("{e}"))
        .ok()
        .flatten()
        .filter(|it| it.custom_thumb.is_some());
    let ready = match &shown {
        Some(it) => {
            let c = it.custom_thumb.unwrap_or(CustomThumb {
                width,
                height,
                jacket: false,
                stamp: 0.0,
            });
            ThumbReady {
                id,
                file: it.thumb.as_deref().unwrap_or(file),
                width: c.width,
                height: c.height,
                wave: false,
                custom: Some(c),
                standard: it.standard_thumb.as_deref(),
            }
        }
        None => ThumbReady {
            id,
            file,
            width,
            height,
            wave: thumb::is_wave_thumb(file),
            custom: None,
            standard: None,
        },
    };
    core.emit("thumbnail", ready);
}

pub fn seen_thumbs(ids: Vec<String>) {
    thumb::set_seen(ids);
}

pub fn spawn_thumbs(
    core: &Core,
    plugins: &Arc<Registry>,
    cache: &Arc<Cache>,
    thumbs: &Path,
    (jobs, current, _): (Vec<thumb::Job>, Vec<PathBuf>, bool),
    all_found: bool,
    since: std::time::SystemTime,
) {
    let (core, plugins, cache, dir) = (
        core.clone(),
        Arc::clone(plugins),
        Arc::clone(cache),
        thumbs.to_owned(),
    );
    background::spawn(move || {
        thumb::prune(&dir, &current, all_found, since);
        make_thumbs(&core, &plugins, &cache, jobs);
    });
}

/// プラグインが返した出し方。音声なら、画面は波形を作る。
#[derive(Clone, Serialize)]
struct InfoReady<'a> {
    id: &'a str,
    name: &'a str,
    ext: &'a str,
    fit: Fit,
    #[serde(skip_serializing_if = "Option::is_none")]
    media: Option<Media>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<u32>,
}

#[derive(Clone, Serialize)]
struct ThumbReady<'a> {
    id: &'a str,
    file: &'a Path,
    width: u32,
    height: u32,
    wave: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom: Option<CustomThumb>,
    #[serde(skip_serializing_if = "Option::is_none")]
    standard: Option<&'a Path>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Applied {
    Thumbnail,
    Jacket,
}

fn apply_custom(core: &Core, cur: &Current, id: &str, png: &[u8]) -> Result<Applied, String> {
    let as_jacket = settings::app_settings(core)?.thumb_as_jacket;
    let (item, applied) = with_session(cur, |s| {
        let (path, ext) = s.lib.asset(id)?;
        let audio = is_audio(&s.lib.cache(), path);
        if as_jacket && audio && custom::can_embed(&ext) {
            let it = s.lib.rewrite_asset(id, |f| custom::embed(f, &ext, png))?;
            custom::remove(s.lib.root(), id)?;
            return Ok((it, Applied::Jacket));
        }
        s.lib.ensure_saved(id)?;
        custom::save(s.lib.root(), id, png, as_jacket && audio)?;
        Ok((stored_item(s, id)?, Applied::Thumbnail))
    })?;
    show_changed(core, cur, item)?;
    Ok(applied)
}

fn stored_item(s: &crate::session::Session, id: &str) -> Result<StoredItem, String> {
    s.lib
        .stored(id)?
        .ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))
}

fn show_changed(core: &Core, cur: &Current, item: StoredItem) -> Result<(), String> {
    let (thumbs, plugins, cache) = with_session(cur, |s| {
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    let mut items = vec![item];
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    for it in &items {
        cache.set_shown_thumb(it)?;
    }
    let changes = Changes {
        items,
        ..Changes::default()
    };
    core.emit("library-changed", &changes);
    if !jobs.is_empty() {
        let core = core.clone();
        background::spawn(move || make_thumbs(&core, &plugins, &cache, jobs));
    }
    Ok(())
}

/// 画面で選んだ画像を、id のサムネイルにする。
pub fn pick_custom_thumb(core: &Core, id: String, path: &Path) -> Result<Applied, String> {
    let cur = core.current();
    let image = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let png = thumb::shrink_bytes(&image, custom::EDGE)
        .map_err(|e| format!("画像の読み込みに失敗しました：{e}"))?;
    apply_custom(core, cur, &id, &png)
}

pub fn paste_custom_thumb(core: &Core, id: String) -> Result<Applied, String> {
    let cur = core.current();
    let png = custom::clipboard_png()?;
    apply_custom(core, cur, &id, &png)
}

pub fn clear_custom_thumb(core: &Core, id: String) -> Result<(), String> {
    let cur = core.current();
    let item = with_session(cur, |s| {
        custom::remove(s.lib.root(), &id)?;
        stored_item(s, &id)
    })?;
    show_changed(core, cur, item)
}

/// 画面が作ったショートカットのサムネイルを置く。URL ごとに受け持つもの（link のスクリプトか本体）が作る。
pub fn put_thumbnail(core: &Core, raw: Raw) -> Result<(), String> {
    let cur = core.current();
    let image = raw.body;
    let head = raw.head;
    let id = head("id").ok_or("ID が指定されていません")?.to_owned();
    let num = |k: &str| head(k).and_then(|v| v.parse::<u32>().ok());
    let original = num("width").zip(num("height"));
    let reads = Reads::new();
    let (src, out, cache) = with_session(cur, |s| {
        let (path, ext) = s.lib.asset(&id)?;
        if !s.plugins.by_link(&ext, Part::Thumbnail) {
            return Err(format!(
                "「.{ext}」のサムネイルは画面で作成するものではありません"
            ));
        }
        let out = thumb::path_for(&s.thumbs, &id, path, &reads)
            .ok_or_else(|| format!("{} の読み込みに失敗しました", path.display()))?;
        Ok((path.to_owned(), out, s.lib.cache()))
    })?;
    let size =
        thumb::place(image, original, &out).map_err(|e| format!("{}: {e}", src.display()))?;
    tell_thumb(core, &cache, &id, &src, &out, size, &reads);
    Ok(())
}

/// 音声の項目のうち、波形がまだないもの。
pub fn missing_waveforms(core: &Core, ids: Vec<String>) -> Result<Vec<String>, String> {
    let cur = core.current();
    with_session(cur, |s| {
        let cache = s.lib.cache();
        Ok(ids
            .into_iter()
            .filter(|id| {
                s.lib.asset(id).is_ok_and(|(path, _)| {
                    is_audio(&cache, path)
                        && thumb::wave_path(&s.thumbs, id, path).is_some_and(|p| !p.exists())
                })
            })
            .collect())
    })
}

fn is_audio(cache: &Cache, path: &Path) -> bool {
    cache.thumb_info(path).ok().flatten().and_then(|i| i.media) == Some(Media::Audio)
}

pub fn waveform(core: &Core, id: String) -> Result<Vec<u8>, String> {
    let cur = core.current();
    let path = with_session(cur, |s| {
        let (path, _) = s.lib.asset(&id)?;
        Ok(thumb::wave_path(&s.thumbs, &id, path))
    })?;
    let bytes = path.and_then(|p| std::fs::read(p).ok()).unwrap_or_default();
    Ok(bytes)
}

pub fn put_waveform(core: &Core, raw: Raw) -> Result<(), String> {
    let cur = core.current();
    let wave = raw.body;
    if wave.is_empty() || wave.len() > 1 << 16 {
        return Err(format!("波形のデータの長さ（{}）が不正です", wave.len()));
    }
    let id = (raw.head)("id")
        .ok_or("ID が指定されていません")?
        .to_owned();
    let (src, ext, thumbs, plugins, cache) = with_session(cur, |s| {
        let (path, ext) = s.lib.asset(&id)?;
        if !is_audio(&s.lib.cache(), path) {
            return Err(format!(
                "{} は音声として読み込まれていません",
                path.display()
            ));
        }
        Ok((
            path.to_owned(),
            ext,
            s.thumbs.clone(),
            Arc::clone(&s.plugins),
            s.lib.cache(),
        ))
    })?;
    let err = || format!("{} の読み込みに失敗しました", src.display());
    thumb::keep(&thumb::wave_path(&thumbs, &id, &src).ok_or_else(err)?, wave);
    if thumb::is_making(&src) {
        return Ok(());
    }
    wave_thumb(core, &cache, &plugins, &thumbs, &id, &src, &ext)
}
