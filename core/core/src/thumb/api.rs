use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use crate::Core;
use crate::background;
use crate::library::cache::Cache;
use crate::library::trash::{self, Trashed};
use crate::library::{Changes, CustomThumb, StoredItem, content_version, shortcut};
use crate::link;
use crate::plugin::{By, Fit, Media, Part, Reads, Registry, Runner};
use crate::session::{Current, with_session};
use crate::store;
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
            store::read_dir(dir)
                .map(|rd| rd.into_iter().map(|e| e.name).collect())
                .unwrap_or_default()
        })
    }

    fn has(&mut self, p: &Path) -> bool {
        match (p.parent(), p.file_name()) {
            (Some(dir), Some(name)) => self.names(dir).contains(name),
            _ => store::exists(p),
        }
    }
}

/// 元のファイルの更新日時と大きさ。Windows ではフォルダを読んだときに届くので、フォルダごとに一度に読む
#[derive(Default)]
struct Stats(HashMap<PathBuf, HashMap<std::ffi::OsString, store::Meta>>);

impl Stats {
    fn of(&mut self, p: &Path) -> Option<store::Meta> {
        if let (Some(dir), Some(name)) = (p.parent(), p.file_name()) {
            let list = self.0.entry(dir.to_owned()).or_insert_with(|| {
                store::read_dir(dir)
                    .map(|rd| {
                        rd.into_iter()
                            .filter_map(|e| Some((e.name, e.meta?)))
                            // リンクは、たどった先を問い合わせる
                            .filter(|(_, m)| !m.is_symlink())
                            .collect()
                    })
                    .unwrap_or_default()
            });
            if let Some(m) = list.get(name) {
                return Some(m.clone());
            }
        }
        store::metadata(p).ok()
    }
}

/// サムネイルの場所を決めるのに使う、写しに残した値と利用者が設定したサムネイル。
struct Known {
    reads: HashMap<String, Reads>,
    infos: HashMap<String, thumb::Info>,
    customs: custom::Names,
}

impl Known {
    /// 前に読んだ値が分からないと場所を決められないので、読めなければ Err にする。
    fn all(cache: &Cache) -> Result<Known, String> {
        let reads = cache.thumb_reads()?;
        let infos = cache.thumb_infos().unwrap_or_else(|e| {
            log::warn!("{e}");
            HashMap::new()
        });
        Ok(Known {
            reads,
            infos,
            customs: custom::Names::read(cache.library_root()),
        })
    }

    fn of<'a>(cache: &Cache, ids: impl IntoIterator<Item = &'a str>) -> Result<Known, String> {
        let (mut reads, mut infos) = (HashMap::new(), HashMap::new());
        for id in ids {
            if let Some(r) = cache.thumb_read(id)? {
                reads.insert(id.to_owned(), r);
            }
            match cache.thumb_info(id) {
                Ok(Some(i)) => {
                    infos.insert(id.to_owned(), i);
                }
                Ok(None) => {}
                Err(e) => log::warn!("{e}"),
            }
        }
        Ok(Known {
            reads,
            infos,
            customs: custom::Names::read(cache.library_root()),
        })
    }
}

pub fn plan_thumbs<'a>(
    plugins: &Registry,
    thumbs: &Path,
    cache: &Cache,
    items: impl IntoIterator<Item = &'a mut StoredItem>,
) -> (Vec<thumb::Job>, Vec<PathBuf>, bool) {
    let known = match Known::all(cache) {
        Ok(known) => known,
        // 写しにある場所のまま、作りも片付けもしない
        Err(e) => {
            log::warn!("{e}");
            return (Vec::new(), Vec::new(), false);
        }
    };
    let planned = look(plugins, thumbs, &known, items);
    for j in planned.0.iter().filter(|j| j.work == thumb::Work::Thumbnail) {
        thumb::start_making(&j.src);
    }
    planned
}

/// 削除済みの項目に、作ってあるサムネイルを添える。完全に削除するまで片付けずに出し、新しくは作らない。
/// ふつうのフォルダは除く。2 つめはサムネイルの場所で、片付けるときに残すもの。
pub fn trashed_items(
    plugins: &Registry,
    thumbs: &Path,
    cache: &Cache,
    list: &[Trashed],
) -> Result<(Vec<StoredItem>, Vec<PathBuf>), String> {
    let mut items: Vec<StoredItem> = list.iter().filter_map(Trashed::item).collect();
    let known = Known::of(cache, items.iter().map(|it| it.id.as_str()))?;
    let (_, current, _) = look(plugins, thumbs, &known, &mut items);
    Ok((items, current))
}

/// 削除済みの id の項目に、作ってあるサムネイルを添えたもの。
pub fn trashed_item(
    plugins: &Registry,
    thumbs: &Path,
    cache: &Cache,
    id: &str,
) -> Result<Option<StoredItem>, String> {
    let found: Vec<Trashed> = trash::list(cache)?
        .into_iter()
        .filter(|t| t.id == id)
        .collect();
    Ok(trashed_items(plugins, thumbs, cache, &found)?.0.pop())
}

/// 項目のサムネイルを探して入れ、ないものを作る仕事を返す。2 つめはいまのサムネイルの場所、3 つめはすべての場所を決められたか。
fn look<'a>(
    plugins: &Registry,
    thumbs: &Path,
    known: &Known,
    items: impl IntoIterator<Item = &'a mut StoredItem>,
) -> (Vec<thumb::Job>, Vec<PathBuf>, bool) {
    let Known {
        reads,
        infos,
        customs,
    } = known;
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
        let link = it.ext == shortcut::EXT;
        let info = infos.get(&it.id).filter(|_| by == Some(By::Wasm));
        it.fit = info.map(|i| i.fit);
        it.media = info.and_then(|i| i.media);
        let chosen = customs.find(&it.id);
        // 波形を作る形式は、波形をサムネイルにすることがある
        let waves = plugins.handles(&it.ext, Part::Waveform) == Some(By::Wasm);
        if by.is_none() && !waves {
            if let Some(c) = chosen {
                show_custom(it, c);
            }
            continue;
        }
        // 値が変わっていれば、場所が変わって作り直しになる
        let now = reads_now(plugins, reads.get(&it.id), &it.ext);
        let Some(src) = stats
            .of(&it.file)
            .and_then(|m| thumb::Stamp::of(&it.file, &m))
        else {
            all = false;
            continue;
        };
        let Some(out) = thumb::path_of(thumbs, &it.id, &src, &now) else {
            all = false;
            continue;
        };
        current.push(out.clone());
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
                && let Some(s) = store::open(&found)
                    .ok()
                    .and_then(|f| imagesize::reader_size(std::io::BufReader::new(f)).ok())
            {
                (it.width, it.height) = (Some(s.width as u32), Some(s.height as u32));
            }
            it.wave_thumb = thumb::is_wave_thumb(&found);
            it.thumb = Some(found);
        }
        let job = |work| thumb::Job {
            id: it.id.clone(),
            src: it.file.clone(),
            ext: it.ext.clone(),
            dir: thumbs.to_owned(),
            mtime: it.mtime,
            work,
            quiet: false,
        };
        if it.thumb.is_none() && link {
            jobs.push(job(thumb::Work::Link));
        } else if (it.thumb.is_none() || ask) && by == Some(By::Wasm) {
            jobs.push(job(thumb::Work::Thumbnail));
        }
        if waves && thumb::wave_path_of(thumbs, &it.id, &src).is_some_and(|p| !made.has(&p)) {
            jobs.push(job(thumb::Work::Wave));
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

/// 裏でサムネイルと波形を作るよう、core のライブラリの待ち行列に入れる。
/// 自動分類はサムネイルから内容を読むので、作り終えたらベクトルを作り直す。
pub fn make_thumbs(
    core: &Core,
    plugins: &Arc<Registry>,
    cache: &Arc<Cache>,
    jobs: Vec<thumb::Job>,
) {
    thumb::queue(core, plugins, cache, jobs);
}

/// 作ったものを画面へ知らせる。サムネイルを作れなかったものも知らせる。
/// プラグインが画像を作らなかったもので、波形がもうあれば、波形をサムネイルにする。
pub(super) fn made(
    core: &Core,
    plugins: &Arc<Registry>,
    cache: &Cache,
    j: &thumb::Job,
    p: Result<Option<thumb::Placed>, String>,
) {
    let p = p.unwrap_or_else(|e| {
        let kind = if j.work == thumb::Work::Wave {
            log::warn!("波形を作れない: {e}");
            crate::work::Kind::Waveform
        } else {
            log::warn!("サムネイルを作れない: {e}");
            crate::work::Kind::Thumbnail
        };
        if !j.quiet {
            crate::work::failed(core, kind, &j.id, &e);
        }
        if j.work == thumb::Work::Thumbnail {
            core.emit(
                patchouli_proto::event::THUMBNAIL,
                serde_json::json!({ "id": j.id, "failed": true }),
            );
        }
        None
    });
    let made = match j.work {
        thumb::Work::Thumbnail => {
            thumb::end_making(&j.src);
            let out = p.and_then(|p| {
                tell_info(core, cache, &j.id, &j.src, p.info, p.size);
                Some((p.out?, p.size?, p.reads))
            });
            match out {
                Some((out, size, reads)) => {
                    tell_thumb(core, cache, &j.id, &j.src, &out, size, &reads);
                    Ok(())
                }
                None => wave_thumb(core, cache, plugins, &j.dir, &j.id, &j.src, &j.ext),
            }
        }
        thumb::Work::Link => {
            if let Some((out, size, reads)) = p.and_then(|p| Some((p.out?, p.size?, p.reads))) {
                tell_thumb(core, cache, &j.id, &j.src, &out, size, &reads);
            }
            Ok(())
        }
        thumb::Work::Wave if thumb::is_making(&j.src) => Ok(()),
        thumb::Work::Wave => wave_thumb(core, cache, plugins, &j.dir, &j.id, &j.src, &j.ext),
    };
    if let Err(e) = made {
        log::warn!("波形をサムネイルにできない: {e}");
    }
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
            patchouli_proto::event::THUMBNAIL,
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
    let Some(wave) = thumb::wave_path(thumbs, id, src).and_then(|p| store::read(&p).ok()) else {
        return Ok(());
    };
    let reads = reads_now(plugins, cache.thumb_read(id)?.as_ref(), ext);
    // プラグインが作ったもの（音声ならジャケット）があれば、そちらをサムネイルにする
    if store::exists(&thumb::path_for(thumbs, id, src, &reads).ok_or_else(err)?) {
        return Ok(());
    }
    let out = thumb::wave_thumb_path(thumbs, id, src).ok_or_else(err)?;
    if store::exists(&out) {
        return Ok(());
    }
    let png = thumb::draw_wave(&wave, plugins.ratio_of(ext))?;
    let size = imagesize::blob_size(&png).map_err(|e| format!("{}: {e}", src.display()))?;
    thumb::keep(&out, &png);
    if !store::exists(&out) {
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
            let shown = it.thumb.as_deref().unwrap_or(file);
            let standard = it.standard_thumb.as_deref();
            ThumbReady {
                id,
                thumb: content_version(shown, c.stamp),
                thumb_path: shown,
                width: c.width,
                height: c.height,
                wave: false,
                custom: Some(c),
                standard_thumb: standard.map(|p| content_version(p, 0.0)),
                standard_thumb_path: standard,
            }
        }
        None => ThumbReady {
            id,
            thumb: content_version(file, 0.0),
            thumb_path: file,
            width,
            height,
            wave: thumb::is_wave_thumb(file),
            custom: None,
            standard_thumb: None,
            standard_thumb_path: None,
        },
    };
    core.emit(patchouli_proto::event::THUMBNAIL, ready);
}

/// ids の素材のサムネイルと波形のうち、ないものを作り直す。core は 1 つのライブラリに絞ったもの。
pub fn remake(core: &Core, ids: &[String]) -> Result<(), String> {
    let (thumbs, plugins, cache) = with_session(core.current(), |s| {
        Ok((s.thumbs.clone(), Arc::clone(&s.plugins), s.lib.cache()))
    })?;
    let mut items: Vec<StoredItem> = cache.rows_by_id(ids)?.into_iter().map(|r| r.item).collect();
    let (jobs, _, _) = plan_thumbs(&plugins, &thumbs, &cache, &mut items);
    make_thumbs(core, &plugins, &cache, jobs);
    Ok(())
}

pub fn spawn_thumbs(
    core: &Core,
    plugins: &Arc<Registry>,
    cache: &Arc<Cache>,
    thumbs: &Path,
    (jobs, mut current, _): (Vec<thumb::Job>, Vec<PathBuf>, bool),
    all_found: bool,
    since: std::time::SystemTime,
) {
    let dir = thumbs.to_owned();
    let (p, c) = (Arc::clone(plugins), Arc::clone(cache));
    background::spawn(core, &thumb::WORK, move || {
        let trashed =
            trash::list(&c).and_then(|list| trashed_items(&p, &dir, &c, &list).map(|t| t.1));
        // 削除済みのものが分からなければ、ライブラリにないものは片付けない
        let all_found = match trashed {
            Ok(t) => {
                current.extend(t);
                all_found
            }
            Err(e) => {
                log::warn!("{e}");
                false
            }
        };
        thumb::prune(&dir, &current, all_found, since);
    });
    make_thumbs(core, plugins, cache, jobs);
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
#[serde(rename_all = "camelCase")]
struct ThumbReady<'a> {
    id: &'a str,
    thumb: String,
    thumb_path: &'a Path,
    width: u32,
    height: u32,
    wave: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom: Option<CustomThumb>,
    #[serde(skip_serializing_if = "Option::is_none")]
    standard_thumb: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    standard_thumb_path: Option<&'a Path>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Applied {
    Thumbnail,
    Jacket,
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
    core.emit(patchouli_proto::event::LIBRARY_CHANGED, &changes);
    if !jobs.is_empty() {
        make_thumbs(core, &plugins, &cache, jobs);
    }
    Ok(())
}

/// 画面で選んだ画像を、id のサムネイルにする。jacket なら、音声ではジャケットにも使う。
pub fn pick_custom_thumb(
    core: &Core,
    id: String,
    path: &Path,
    jacket: bool,
) -> Result<Applied, String> {
    let cur = core.current();
    let image = store::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let png = thumb::shrink_bytes(&image, custom::EDGE)
        .map_err(|e| format!("画像の読み込みに失敗しました：{e}"))?;
    let (item, applied) = with_session(cur, |s| {
        let (_, ext) = s.lib.asset(&id)?;
        let jacket = jacket && is_audio(&s.lib.cache(), &id);
        if jacket && custom::can_embed(&ext) {
            let it = s.lib.rewrite_asset(&id, |f| custom::embed(f, &ext, &png))?;
            custom::remove(s.lib.root(), &id)?;
            return Ok((it, Applied::Jacket));
        }
        s.lib.ensure_saved(&id)?;
        custom::save(s.lib.root(), &id, &png, jacket)?;
        Ok((stored_item(s, &id)?, Applied::Thumbnail))
    })?;
    show_changed(core, cur, item)?;
    Ok(applied)
}

pub fn clear_custom_thumb(core: &Core, id: String) -> Result<(), String> {
    let cur = core.current();
    let item = with_session(cur, |s| {
        custom::remove(s.lib.root(), &id)?;
        stored_item(s, &id)
    })?;
    show_changed(core, cur, item)
}

fn is_audio(cache: &Cache, id: &str) -> bool {
    cache.thumb_info(id).ok().flatten().and_then(|i| i.media) == Some(Media::Audio)
}

pub fn waveform(core: &Core, id: String) -> Result<Vec<u8>, String> {
    let cur = core.current();
    let path = with_session(cur, |s| {
        let (path, _) = s.lib.asset(&id)?;
        Ok(thumb::wave_path(&s.thumbs, &id, path))
    })?;
    let bytes = path.and_then(|p| store::read(&p).ok()).unwrap_or_default();
    Ok(bytes)
}

/// ノートに埋め込んだ URL のカードに出す、ページの OGP。
pub fn link_page(url: String) -> Result<link::Page, String> {
    link::page(&url)
}

/// ノートの URL に出す、ショートカットと同じ作り方のサムネイル。サイトアイコンしかなければ空にする。
pub fn link_thumbnail(core: &Core, url: String) -> Result<Vec<u8>, String> {
    let plugins = with_session(core.current(), |s| Ok(Arc::clone(&s.plugins)))?;
    let made = match Runner::new(plugins).link_thumbnail(&url, thumb::edge()) {
        Some(made) => made?.and_then(|m| m.image),
        None => link::thumbnail(&url, thumb::edge())?
            .filter(|(_, size)| *size != (link::SITE_ICON, link::SITE_ICON))
            .map(|(png, _)| png),
    };
    made.map_or(Ok(Vec::new()), |image| thumb::fitted(&image))
}
