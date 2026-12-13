pub mod api;
pub mod custom;

use crate::store;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};

use crate::background::{Kind, Policy, Scene};
use crate::library::shortcut;
use crate::link;
use crate::plugin::{Fit, Media, Reads, Registry, Runner};
use crate::priority;

/// WASM の thumbnail が返した、項目の出し方。画像を返さなくても残す。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Info {
    pub fit: Fit,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<Media>,
}

/// サムネイルの長いほうの辺。設定で変える。
static EDGE: AtomicU32 = AtomicU32::new(512);

static THREADS: AtomicU32 = AtomicU32::new(0);

/// サムネイルを作るスレッドの数。0 は CPU の半分。
pub fn set_threads(n: u32) {
    THREADS.store(n, Ordering::Relaxed);
}

pub fn set_large(large: bool) {
    EDGE.store(if large { 1024 } else { 512 }, Ordering::Relaxed);
}

pub fn edge() -> u32 {
    EDGE.load(Ordering::Relaxed)
}

/// 裏で作るもの。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Work {
    /// 形式を受け持つプラグインの thumbnail。
    Thumbnail,
    /// ショートカットのサムネイル。URL を受け持つ link のプラグインの link-thumbnail か、本体がページの OGP から作る。
    Link,
    /// 音声の波形。形式を受け持つプラグインの waveform。
    Wave,
}

pub struct Job {
    pub id: String,
    pub src: PathBuf,
    pub ext: String,
    pub dir: PathBuf,
    pub mtime: f64,
    pub work: Work,
    /// 編集のたびに作り直すもの。画面の実行中の処理には出さない。
    pub quiet: bool,
}

/// 波形の区間の数。
pub const WAVE_POINTS: u32 = 4000;

/// WASM の waveform で波形を作り、いちばん大きい区間を 255 にそろえる。limit は秒で、0 なら上限なし。
/// 受け持つものがなければ None。
pub fn make_wave(
    runner: &mut Runner,
    ext: &str,
    path: &Path,
    limit: u32,
) -> Option<Result<Vec<u8>, String>> {
    let r = runner.waveform(ext, path, WAVE_POINTS, limit)?;
    Some(r.and_then(|v| {
        if v.is_empty() || v.len() > 1 << 16 {
            return Err(format!("波形の区間の数（{}）が不正です", v.len()));
        }
        let v: Vec<f32> = v
            .into_iter()
            .map(|x| if x.is_finite() && x > 0.0 { x } else { 0.0 })
            .collect();
        let top = v.iter().fold(0.0f32, |m, &x| m.max(x));
        let scale = if top > 0.0 { 255.0 / top } else { 0.0 };
        Ok(v.iter().map(|x| (x * scale).round() as u8).collect())
    }))
}

/// 置き場所の名前に使う、版をまたいでも変わらないハッシュ（FNV-1a）。
pub fn fnv(parts: &[&[u8]]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for p in parts {
        for b in *p {
            h = (h ^ u64::from(*b)).wrapping_mul(0x100000001b3);
        }
    }
    h
}

pub fn dir_for(cache: &Path, root: &Path) -> PathBuf {
    cache.join("thumbs").join(format!(
        "{:016x}",
        fnv(&[root.as_os_str().as_encoded_bytes()])
    ))
}

pub fn decoded_dir(thumbs: &Path, id: &str, format: &str) -> PathBuf {
    thumbs.join(DECODED).join(format!(
        "{:016x}",
        fnv(&[id.as_bytes(), b"\0", format.as_bytes()])
    ))
}

const DECODED: &str = "decoded";

pub fn wave_path(thumbs: &Path, id: &str, src: &Path) -> Option<PathBuf> {
    wave_path_of(thumbs, id, &Stamp::at(src)?)
}

pub fn wave_path_of(thumbs: &Path, id: &str, m: &Stamp) -> Option<PathBuf> {
    path_of(&thumbs.join(WAVES), id, m, &Reads::new()).map(|p| p.with_extension("wave"))
}

const WAVES: &str = "waves";

/// 波形から描いたサムネイルの場所。プラグインが作るサムネイル（音声ならジャケット）と分けて置く。
pub fn wave_thumb_path(thumbs: &Path, id: &str, src: &Path) -> Option<PathBuf> {
    path_for(&thumbs.join(WAVE_THUMBS), id, src, &Reads::new())
}

pub fn wave_thumb_path_of(thumbs: &Path, id: &str, m: &Stamp) -> Option<PathBuf> {
    path_of(&thumbs.join(WAVE_THUMBS), id, m, &Reads::new())
}

pub fn is_wave_thumb(file: &Path) -> bool {
    file.parent()
        .and_then(Path::file_name)
        .is_some_and(|n| n == WAVE_THUMBS)
}

const WAVE_THUMBS: &str = "wave-thumbs";

/// フォルダ → 項目（place_of）→ その項目のファイルの名前。前の版を探すたびにフォルダを読み直さないよう覚えておく。
type Places = HashMap<PathBuf, HashMap<String, Vec<String>>>;

static PLACES: LazyLock<Mutex<Places>> = LazyLock::new(Default::default);

fn places() -> MutexGuard<'static, Places> {
    PLACES.lock().unwrap_or_else(PoisonError::into_inner)
}

/// name と同じ項目の、前の版のファイル。
fn outdated(dir: &Path, name: &str) -> Vec<PathBuf> {
    let Some(place) = place_of(name) else {
        return Vec::new();
    };
    let mut all = places();
    let known = all.entry(dir.to_owned()).or_insert_with(|| {
        let mut m: HashMap<String, Vec<String>> = HashMap::new();
        for e in store::read_dir(dir).into_iter().flatten() {
            if let Some(n) = e.name.to_str()
                && let Some(p) = place_of(n)
            {
                m.entry(p.to_owned()).or_default().push(n.to_owned());
            }
        }
        m
    });
    known
        .insert(place.to_owned(), vec![name.to_owned()])
        .into_iter()
        .flatten()
        .filter(|n| n != name)
        .map(|n| dir.join(n))
        .collect()
}

pub fn keep(out: &Path, bytes: &[u8]) {
    let (Some(dir), Some(name)) = (out.parent(), out.file_name().and_then(|n| n.to_str())) else {
        return;
    };
    let tmp = store::vault::temp_beside(out);
    let r = store::create_dir_all(dir)
        .and_then(|()| store::write(&tmp, bytes))
        .and_then(|()| store::rename(&tmp, out));
    if let Err(e) = r {
        log::warn!("キャッシュに保存できない: {}: {e}", out.display());
        let _ = store::remove_file(&tmp);
        return;
    }
    for p in outdated(dir, name) {
        let _ = store::remove_file(&p);
    }
}

/// 置き場所の名前は項目の ID から決め、名前を変えたり移したりしても同じものを使う。中身の版は元の更新日時と大きさで決める。
pub fn path_for(dir: &Path, id: &str, src: &Path, reads: &Reads) -> Option<PathBuf> {
    path_of(dir, id, &Stamp::at(src)?, reads)
}

/// 中身の版を決める、元の更新日時と大きさ。1 つの素材の形のフォルダは、中のものから作る。
#[derive(Debug, Clone, Copy)]
pub struct Stamp {
    nanos: u128,
    len: u64,
}

impl Stamp {
    /// m は src の情報。
    pub fn of(src: &Path, m: &store::Meta) -> Option<Stamp> {
        let (t, len) = if m.is_dir() {
            crate::library::folder::stamp(src)
        } else {
            (m.modified().ok()?, m.len())
        };
        Some(Stamp {
            nanos: t.duration_since(UNIX_EPOCH).ok()?.as_nanos(),
            len,
        })
    }

    pub fn at(src: &Path) -> Option<Stamp> {
        Stamp::of(src, &store::metadata(src).ok()?)
    }
}

/// path_for の、元の版をもう持っているときのもの
pub fn path_of(dir: &Path, id: &str, m: &Stamp, reads: &Reads) -> Option<PathBuf> {
    let place = fnv(&[id.as_bytes()]);
    let settings = serde_json::to_vec(reads).ok()?;
    let version = fnv(&[
        &m.nanos.to_le_bytes(),
        &m.len.to_le_bytes(),
        &settings,
        &edge().to_le_bytes(),
    ]);
    Some(dir.join(format!("{place:016x}-{version:016x}.png")))
}

fn place_of(name: &str) -> Option<&str> {
    let stem = name
        .strip_suffix(".png")
        .or_else(|| name.strip_suffix(".wave"))?;
    let (place, version) = stem.split_once('-')?;
    let hex = |s: &str| s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit());
    (hex(place) && hex(version)).then_some(place)
}

/// 使われていないと確かに分かるサムネイルを消す。current はいまの画像すべてのサムネイルの場所。
/// - 元が更新された画像の、前のサムネイル
/// - いまの名前の形でない、知らない形のファイル
/// - all_found のとき（ライブラリを残らず読めたとき）は、ライブラリにもうない画像のもの
///
/// 書きかけ（.tmp）と、since より後に書いたもの（current を作るために読んでいるあいだに取り込んだものなど）には触らない。
pub fn prune(dir: &Path, current: &[PathBuf], all_found: bool, since: SystemTime) {
    places().retain(|d, _| !d.starts_with(dir));
    let Ok(rd) = store::read_dir(dir) else { return };
    let names: HashSet<&str> = current
        .iter()
        .filter_map(|p| p.file_name()?.to_str())
        .collect();
    let places: HashSet<&str> = names.iter().filter_map(|n| place_of(n)).collect();
    for e in rd {
        let Some(name) = e.name.to_str() else {
            continue;
        };
        if e.meta.as_ref().is_some_and(store::Meta::is_dir) {
            if name == DECODED && all_found {
                prune_decoded(&e.path, &places, since);
            } else if (name == WAVES || name == WAVE_THUMBS) && all_found {
                prune_gone(&e.path, &places, since);
            }
            continue;
        }
        if names.contains(name) || name.ends_with(".tmp") || newer(&e, since) {
            continue;
        }
        let stale = match place_of(name) {
            Some(place) => places.contains(place) || all_found,
            None => true,
        };
        if stale && let Err(err) = store::remove_file(&e.path) {
            log::warn!("古いサムネイルを消せない: {}: {err}", e.path.display());
        }
    }
}

fn newer(e: &store::DirItem, since: SystemTime) -> bool {
    e.meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .is_some_and(|t| t >= since)
}

fn prune_decoded(dir: &Path, places: &HashSet<&str>, since: SystemTime) {
    for d in store::read_dir(dir).into_iter().flatten() {
        prune_gone(&d.path, places, since);
    }
}

fn prune_gone(dir: &Path, places: &HashSet<&str>, since: SystemTime) {
    for e in store::read_dir(dir).into_iter().flatten() {
        let Some(name) = e.name.to_str() else {
            continue;
        };
        if name.ends_with(".tmp")
            || place_of(name).is_some_and(|p| places.contains(p))
            || newer(&e, since)
        {
            continue;
        }
        if let Err(err) = store::remove_file(&e.path) {
            log::warn!("古いキャッシュを消せない: {}: {err}", e.path.display());
        }
    }
}

pub fn shrink(src: &Path, edge: u32) -> Result<Vec<u8>, String> {
    let err = |e: String| format!("{}: {e}", src.display());
    let bytes = store::read(src).map_err(|e| err(e.to_string()))?;
    shrink_bytes(&bytes, edge).map_err(err)
}

pub fn shrink_bytes(bytes: &[u8], edge: u32) -> Result<Vec<u8>, String> {
    let err = |e: image::ImageError| e.to_string();
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let jpeg = reader.format() == Some(ImageFormat::Jpeg);
    let mut dec = match reader.into_decoder() {
        Ok(dec) => dec,
        Err(image::ImageError::Unsupported(_)) => return shrink_by_os(bytes, edge),
        Err(e) => return Err(err(e)),
    };
    let orientation = dec.orientation().map_err(err)?;
    let mut img = match jpeg.then(|| scaled_jpeg(bytes, edge)).flatten() {
        Some(img) => img,
        None => DynamicImage::from_decoder(dec).map_err(err)?,
    };
    img.apply_orientation(orientation);
    encode(img, edge)
}

/// image が読めない形式（AVIF など）は、OS の機能で読む。
fn shrink_by_os(bytes: &[u8], edge: u32) -> Result<Vec<u8>, String> {
    let f = patchouli_media::image(bytes, edge)?;
    let img = image::RgbaImage::from_raw(f.width, f.height, f.rgba)
        .ok_or("画像のサイズが一致しません")?;
    encode(DynamicImage::ImageRgba8(img), edge)
}

/// JPEG を 1/2・1/4・1/8 に縮めながらデコードする。長いほうの辺は edge 以上に残る。
/// 対応しない色の形式（CMYK など）や読めないものは none にして、image でデコードし直す。
fn scaled_jpeg(bytes: &[u8], edge: u32) -> Option<DynamicImage> {
    let mut d = jpeg_decoder::Decoder::new(bytes);
    let e = u16::try_from(edge).ok()?;
    let (w, h) = d.scale(e, e).ok()?;
    let px = d.decode().ok()?;
    let (w, h) = (u32::from(w), u32::from(h));
    match d.info()?.pixel_format {
        jpeg_decoder::PixelFormat::RGB24 => {
            image::RgbImage::from_raw(w, h, px).map(DynamicImage::ImageRgb8)
        }
        jpeg_decoder::PixelFormat::L8 => {
            image::GrayImage::from_raw(w, h, px).map(DynamicImage::ImageLuma8)
        }
        _ => None,
    }
}

pub fn encode(mut img: DynamicImage, edge: u32) -> Result<Vec<u8>, String> {
    if img.width() > edge || img.height() > edge {
        img = img.thumbnail(edge, edge);
    }
    let mut png = Vec::new();
    img.write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(png)
}

/// サムネイルの波形の棒の数。「今週」の大きさで、詳細と同じ幅 5px・間 2px ほどになる。
const WAVE_BARS: usize = 27;

/// 棒の幅と、棒と次の棒の間の比。src/components/media/AudioPlayer の詳細の表示と合わせる。
const WAVE_BAR: f32 = 5.0;
const WAVE_GAP: f32 = 2.0;

pub fn draw_wave(wave: &[u8], ratio: f64) -> Result<Vec<u8>, String> {
    if wave.is_empty() {
        return Err("波形のデータが空です".into());
    }
    let ratio = ratio.clamp(0.25, 4.0);
    let (w, h) = if ratio >= 1.0 {
        (edge(), (f64::from(edge()) / ratio).round() as u32)
    } else {
        ((f64::from(edge()) * ratio).round() as u32, edge())
    };
    // 背景は透かし、暗い地にも明るい地にも見える中間の灰色（tokens.css の --muted）で描く
    let [r, g, b] = [0x8e, 0x92, 0x9a];
    let mut img = image::RgbaImage::new(w, h);
    let bars = bar_levels(wave, WAVE_BARS);
    let pitch = w as f32 / WAVE_BARS as f32;
    let bw = pitch * WAVE_BAR / (WAVE_BAR + WAVE_GAP);
    let rad = bw / 2.0;
    let mid = h as f32 / 2.0;
    // 角を滑らかにするため、1 px を 4×4 に分けて覆う割合を数える
    const SUB: u32 = 4;
    for (k, &level) in bars.iter().enumerate() {
        let len = (level * h as f32).max(bw);
        let (left, top) = (k as f32 * pitch + (pitch - bw) / 2.0, mid - len / 2.0);
        let (right, bottom) = (left + bw, top + len);
        let inside = |x: f32, y: f32| {
            if x < left || x > right || y < top || y > bottom {
                return false;
            }
            let cy = y.clamp(top + rad, (bottom - rad).max(top + rad));
            let (dx, dy) = (x - (left + rad), y - cy);
            dx * dx + dy * dy <= rad * rad
        };
        for y in top.floor().max(0.0) as u32..(bottom.ceil() as u32).min(h) {
            for x in left.floor().max(0.0) as u32..(right.ceil() as u32).min(w) {
                let hits = (0..SUB * SUB)
                    .filter(|i| {
                        let sx = x as f32 + ((i % SUB) as f32 + 0.5) / SUB as f32;
                        let sy = y as f32 + ((i / SUB) as f32 + 0.5) / SUB as f32;
                        inside(sx, sy)
                    })
                    .count();
                if hits > 0 {
                    let a = (hits * 255 / (SUB * SUB) as usize) as u8;
                    img.put_pixel(x, y, image::Rgba([r, g, b, a]));
                }
            }
        }
    }
    encode(DynamicImage::ImageRgba8(img), edge())
}

fn bar_levels(wave: &[u8], n: usize) -> Vec<f32> {
    let len = wave.len();
    let bars: Vec<f32> = (0..n)
        .map(|k| {
            let from = (k * len / n).min(len - 1);
            let to = ((k + 1) * len / n).clamp(from + 1, len);
            let sq: f32 = wave[from..to].iter().map(|&v| f32::from(v).powi(2)).sum();
            (sq / (to - from) as f32).sqrt()
        })
        .collect();
    let top = bars.iter().fold(0.0f32, |m, &v| m.max(v));
    bars.iter()
        .map(|&v| if top > 0.0 { v / top } else { 0.0 })
        .collect()
}

pub struct Placed {
    /// 置いた画像。プラグインが画像を返さなかったときは None。
    pub out: Option<PathBuf>,
    /// 元の大きさ。分からなければ画像の大きさ。
    pub size: Option<(u32, u32)>,
    pub info: Info,
    pub reads: Reads,
}

fn make(runner: &mut Runner, job: &Job) -> Result<Option<Placed>, String> {
    let err = |e: &dyn std::fmt::Display| format!("{}: {e}", job.src.display());
    let Some(made) = runner.thumbnail(&job.ext, &job.src, edge())? else {
        return Ok(None);
    };
    let info = Info {
        fit: made.fit,
        media: made.media,
    };
    let original = made.size.filter(|(w, h)| *w > 0 && *h > 0);
    // 音声のジャケットが壊れていたら、画像なしにして波形を出す
    let image = match made.image {
        Some(image) if made.media == Some(Media::Audio) => fitted(&image)
            .inspect_err(|e| log::warn!("{}", err(&format!("ジャケットを読めない: {e}"))))
            .ok(),
        image => image,
    };
    let (out, size) = match &image {
        Some(image) => {
            let out = path_for(&job.dir, &job.id, &job.src, &made.reads)
                .ok_or_else(|| err(&"読み込みに失敗しました"))?;
            let size = place(image, original, &out).map_err(|e| err(&e))?;
            (Some(out), Some(size))
        }
        None => (None, original),
    };
    Ok(Some(Placed {
        out,
        size,
        info,
        reads: made.reads,
    }))
}

fn make_link(runner: &mut Runner, job: &Job) -> Result<Option<Placed>, String> {
    let err = |e: &dyn std::fmt::Display| format!("{}: {e}", job.src.display());
    let url = shortcut::url_of(&job.src).ok_or_else(|| err(&"URL を読み取れません"))?;
    let (image, original) = match runner.link_thumbnail(&url, edge()) {
        Some(made) => match made
            .map_err(|e| err(&e))?
            .and_then(|m| Some((m.image?, m.size)))
        {
            Some(t) => t,
            None => return Ok(None),
        },
        None => match link::thumbnail(&url, edge()).map_err(|e| err(&e))? {
            Some((png, size)) => (png, Some(size)),
            None => return Ok(None),
        },
    };
    // URL を受け持つプラグインの設定は、形式のサムネイルの置き場所に関わらない
    let reads = Reads::new();
    let out = path_for(&job.dir, &job.id, &job.src, &reads)
        .ok_or_else(|| err(&"読み込みに失敗しました"))?;
    let size = place(&image, original, &out).map_err(|e| err(&e))?;
    Ok(Some(Placed {
        out: Some(out),
        size: Some(size),
        info: Info {
            fit: Fit::Center,
            media: None,
        },
        reads,
    }))
}

fn make_wave_job(runner: &mut Runner, job: &Job, limit: u32) {
    let Some(out) = wave_path(&job.dir, &job.id, &job.src) else {
        return;
    };
    if store::exists(&out) {
        return;
    }
    match make_wave(runner, &job.ext, &job.src, limit) {
        Some(Ok(wave)) => keep(&out, &wave),
        Some(Err(e)) => log::warn!("波形を作れない: {}: {e}", job.src.display()),
        None => {}
    }
}

/// edge に収まる PNG はそのまま、ほかは縮めて PNG にする。
pub fn fitted(image: &[u8]) -> Result<Vec<u8>, String> {
    let fits = imagesize::image_type(image).ok() == Some(imagesize::ImageType::Png)
        && imagesize::blob_size(image)
            .is_ok_and(|s| s.width as u32 <= edge() && s.height as u32 <= edge());
    if fits {
        Ok(image.to_vec())
    } else {
        shrink_bytes(image, edge())
    }
}

/// プラグインが返した画像を置く。edge に収まる PNG はそのまま、ほかはアプリが縮めて PNG にする。
pub fn place(image: &[u8], original: Option<(u32, u32)>, out: &Path) -> Result<(u32, u32), String> {
    let png =
        fitted(image).map_err(|e| format!("プラグインが返したサムネイルを読み込めません：{e}"))?;
    let size = imagesize::blob_size(&png).map_err(|e| e.to_string())?;
    let (w, h) = (size.width as u32, size.height as u32);
    if let Some(dir) = out.parent() {
        store::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = store::vault::temp_beside(out);
    store::write(&tmp, &png)
        .and_then(|()| store::rename(&tmp, out))
        .map_err(|e| {
            let _ = store::remove_file(&tmp);
            e.to_string()
        })?;
    Ok(original.filter(|(w, h)| *w > 0 && *h > 0).unwrap_or((w, h)))
}

/// プラグインにサムネイルを作らせている元の場所。作り終わるまでは、波形をサムネイルにしない（ジャケットを先にする）。
fn making() -> &'static Mutex<HashSet<PathBuf>> {
    static M: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

pub fn start_making(src: &Path) {
    if let Ok(mut m) = making().lock() {
        m.insert(src.to_owned());
    }
}

pub fn end_making(src: &Path) {
    if let Ok(mut m) = making().lock() {
        m.remove(src);
    }
}

pub fn is_making(src: &Path) -> bool {
    making().lock().is_ok_and(|m| m.contains(src))
}

/// 待っているものの分け方。サムネイルは形式とショートカットのもので、Quiet は画面の実行中の処理に出さないもの。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Lane {
    Thumbs,
    Quiet,
    Waves,
}

impl Lane {
    fn of(job: &Job) -> Lane {
        match job.work {
            Work::Wave => Lane::Waves,
            _ if job.quiet => Lane::Quiet,
            _ => Lane::Thumbs,
        }
    }
}

/// 作っている途中か、作るのを待っている項目の ID。
fn pending_ids(lane: Lane) -> &'static Mutex<HashSet<String>> {
    static THUMBS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    static QUIET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    static WAVES: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    match lane {
        Lane::Thumbs => &THUMBS,
        Lane::Quiet => &QUIET,
        Lane::Waves => &WAVES,
    }
    .get_or_init(Default::default)
}

fn items_of(lane: Lane) -> Vec<String> {
    pending_ids(lane)
        .lock()
        .map(|p| p.iter().cloned().collect())
        .unwrap_or_default()
}

pub fn pending_items() -> Vec<String> {
    items_of(Lane::Thumbs)
}

pub fn pending_quiet() -> Vec<String> {
    items_of(Lane::Quiet)
}

pub fn pending_waves() -> Vec<String> {
    items_of(Lane::Waves)
}

pub fn wave_pending(id: &str) -> bool {
    pending_ids(Lane::Waves)
        .lock()
        .is_ok_and(|p| p.contains(id))
}

/// 止めた回数。make_all は、始めたときと違っていたらその種類の残りを捨てる。
static STOPS: AtomicUsize = AtomicUsize::new(0);
static WAVE_STOPS: AtomicUsize = AtomicUsize::new(0);

pub fn stop() {
    stop_thumbs();
    stop_waves();
}

/// サムネイルと波形を作る裏の処理。プラグインを読み直すときは、頼まれたら作り終えるのを待つ。
pub static WORK: Kind = Kind {
    stop: |_| stop(),
    policy: |s| match s {
        Scene::Plugins { wait: true } => Policy::Wait,
        Scene::Plugins { wait: false } | Scene::Library => Policy::Stop,
        Scene::Exit => Policy::Keep,
    },
};

pub fn stop_thumbs() {
    STOPS.fetch_add(1, Ordering::Relaxed);
}

pub fn stop_waves() {
    WAVE_STOPS.fetch_add(1, Ordering::Relaxed);
}

fn set_pending(job: &Job, on: bool) {
    if let Ok(mut p) = pending_ids(Lane::of(job)).lock() {
        let changed = if on {
            p.insert(job.id.clone())
        } else {
            p.remove(&job.id)
        };
        if changed {
            crate::news::work_changed();
        }
    }
}

fn set_pending_batch(jobs: &[Job], on: bool) {
    if jobs.is_empty() {
        return;
    }
    let mut changed = false;
    for lane in [Lane::Thumbs, Lane::Quiet, Lane::Waves] {
        if !jobs.iter().any(|j| Lane::of(j) == lane) {
            continue;
        }
        if let Ok(mut p) = pending_ids(lane).lock() {
            for j in jobs.iter().filter(|j| Lane::of(j) == lane) {
                changed |= if on {
                    p.insert(j.id.clone())
                } else {
                    p.remove(&j.id)
                };
            }
        }
    }
    if changed {
        crate::news::work_changed();
    }
}

/// 作らずに終えたもの。
fn drop_jobs(jobs: &[Job]) {
    if jobs.is_empty() {
        return;
    }
    if jobs.iter().any(|j| j.work == Work::Thumbnail)
        && let Ok(mut m) = making().lock()
    {
        for j in jobs.iter().filter(|j| j.work == Work::Thumbnail) {
            m.remove(&j.src);
        }
    }
    set_pending_batch(jobs, false);
}

struct Queue {
    jobs: VecDeque<Job>,
    /// 止めたものを捨て終えた種類。サムネイル・波形の順。
    stopped: [bool; 2],
}

/// 次に作るもの。優先度の高い項目を先に、同じ優先度なら波形より先にサムネイルを作る。止めた種類のものは捨てる。
fn next_job(queue: &Mutex<Queue>, started: [usize; 2]) -> Option<Job> {
    let mut q = queue.lock().ok()?;
    let stopped = [
        STOPS.load(Ordering::Relaxed) != started[0],
        WAVE_STOPS.load(Ordering::Relaxed) != started[1],
    ];
    if stopped != q.stopped {
        q.stopped = stopped;
        let (gone, keep): (Vec<Job>, Vec<Job>) = q
            .jobs
            .drain(..)
            .partition(|j| stopped[usize::from(j.work == Work::Wave)]);
        q.jobs = keep.into();
        drop_jobs(&gone);
    }
    priority::take_first(&mut q.jobs, |j| &j.id)
}

/// jobs を作る。wave_limit は波形 1 つにかける時間の上限（秒）で、0 なら上限なし。
pub fn make_all(
    reg: &Arc<Registry>,
    mut jobs: Vec<Job>,
    wave_limit: u32,
    done: impl Fn(&Job, Result<Option<Placed>, String>) + Sync,
) {
    // 波形は時間がかかり、サムネイルがなければ波形から描くので、サムネイルのあとにする
    jobs.sort_by(|a, b| {
        (a.work == Work::Wave)
            .cmp(&(b.work == Work::Wave))
            .then(b.mtime.total_cmp(&a.mtime))
    });
    set_pending_batch(&jobs, true);
    let started = [
        STOPS.load(Ordering::Relaxed),
        WAVE_STOPS.load(Ordering::Relaxed),
    ];
    let jobs = Mutex::new(Queue {
        jobs: VecDeque::from(jobs),
        stopped: [false; 2],
    });
    let width = match THREADS.load(Ordering::Relaxed) {
        0 => std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).max(1)),
        n => n as usize,
    };
    std::thread::scope(|s| {
        for _ in 0..width {
            s.spawn(|| {
                let mut runner = Runner::new(Arc::clone(reg));
                while !reg.stopped()
                    && let Some(job) = next_job(&jobs, started)
                {
                    let placed = match job.work {
                        Work::Thumbnail => make(&mut runner, &job),
                        Work::Link => make_link(&mut runner, &job),
                        Work::Wave => {
                            make_wave_job(&mut runner, &job, wave_limit);
                            Ok(None)
                        }
                    };
                    done(&job, placed);
                    set_pending(&job, false);
                }
            });
        }
    });
    let undone: Vec<Job> = jobs.into_inner().map(|q| q.jobs.into()).unwrap_or_default();
    drop_jobs(&undone);
}
