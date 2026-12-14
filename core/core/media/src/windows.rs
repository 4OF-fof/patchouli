//! 画像は WIC、動画と音声は Media Foundation の Source Reader で読む。

use std::path::Path;
use std::sync::OnceLock;

use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_WICPixelFormat32bppPRGBA, GUID_WICPixelFormat32bppRGBA,
    IWICBitmapSource, IWICFormatConverter, IWICImagingFactory, IWICPalette,
    WICBitmapDitherTypeNone, WICBitmapInterpolationModeHighQualityCubic,
    WICBitmapPaletteTypeCustom, WICDecodeMetadataCacheOnDemand,
};
use windows::Win32::Media::MediaFoundation::{
    IMF2DBuffer, IMFMediaType, IMFSample, IMFSourceReader, MF_MT_AUDIO_NUM_CHANNELS,
    MF_MT_AUDIO_SAMPLES_PER_SECOND, MF_MT_DEFAULT_STRIDE, MF_MT_FRAME_SIZE, MF_MT_MAJOR_TYPE,
    MF_MT_SUBTYPE, MF_MT_VIDEO_ROTATION, MF_PD_DURATION, MF_SOURCE_READER_ALL_STREAMS,
    MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, MF_SOURCE_READER_FIRST_AUDIO_STREAM,
    MF_SOURCE_READER_FIRST_VIDEO_STREAM, MF_SOURCE_READER_MEDIASOURCE,
    MF_SOURCE_READERF_ENDOFSTREAM, MF_SOURCE_READERF_ERROR, MF_VERSION, MFAudioFormat_Float,
    MFCreateAttributes, MFCreateMediaType, MFCreateSourceReaderFromURL, MFMediaType_Audio,
    MFMediaType_Video, MFSTARTUP_NOSOCKET, MFStartup, MFVideoFormat_RGB32,
};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::core::{GUID, HSTRING, Interface, Param, w};

use super::{Frame, Info, Resampler, orient, rotate};

/// 100 ナノ秒の数。
const UNIT: f64 = 10_000_000.0;

/// COM を使うあいだ持つ。
struct Com(bool);

impl Com {
    fn new() -> Com {
        // ほかで別の方式で初期化したスレッドでは失敗するが、そのまま使える
        Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

/// 読むたびに始め直すと遅いため、一度始めたらアプリを閉じるまで終えない。
static MF: OnceLock<Result<(), String>> = OnceLock::new();

/// COM と Media Foundation を使うあいだ持つ。
struct Session {
    _com: Com,
}

impl Session {
    fn new() -> Result<Session, String> {
        let session = Session { _com: Com::new() };
        MF.get_or_init(|| unsafe { MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET) }.map_err(err))
            .clone()?;
        Ok(session)
    }
}

fn err(e: windows::core::Error) -> String {
    e.message()
}

pub fn image(bytes: &[u8], edge: u32) -> Result<Frame, String> {
    let _com = Com::new();
    unsafe {
        let f: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        let stream = f.CreateStream().map_err(err)?;
        stream.InitializeFromMemory(bytes).map_err(err)?;
        let frame = f
            .CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand)
            .and_then(|d| d.GetFrame(0))
            .map_err(err)?;
        let (mut width, mut height) = (0, 0);
        frame.GetSize(&mut width, &mut height).map_err(err)?;
        if width == 0 || height == 0 {
            return Err("画像のサイズを取得できません".into());
        }
        let orientation = frame.GetMetadataQueryReader().ok().and_then(|r| {
            let mut v = PROPVARIANT::default();
            r.GetMetadataByName(w!("System.Photo.Orientation"), &mut v)
                .ok()?;
            u16::try_from(&v).ok()
        });
        let full = (width, height);
        let (width, height) = fit(width, height, edge);
        let out = if (width, height) == full {
            convert(&f, &frame, &GUID_WICPixelFormat32bppRGBA)?
        } else {
            // 透明なところの色がにじまないよう、乗算済みにしてから縮める
            let premultiplied = convert(&f, &frame, &GUID_WICPixelFormat32bppPRGBA)?;
            let scaler = f.CreateBitmapScaler().map_err(err)?;
            scaler
                .Initialize(
                    &premultiplied,
                    width,
                    height,
                    WICBitmapInterpolationModeHighQualityCubic,
                )
                .map_err(err)?;
            convert(&f, &scaler, &GUID_WICPixelFormat32bppRGBA)?
        };
        let mut rgba = vec![0u8; width as usize * height as usize * 4];
        out.CopyPixels(std::ptr::null(), width * 4, &mut rgba)
            .map_err(err)?;
        Ok(orient(
            Frame {
                width,
                height,
                rgba,
            },
            orientation.unwrap_or(1),
        ))
    }
}

/// 長いほうの辺が edge を超えるときに、縦横の比を保って edge に収めた大きさ。
fn fit(width: u32, height: u32, edge: u32) -> (u32, u32) {
    if edge == 0 || (width <= edge && height <= edge) {
        return (width, height);
    }
    let r = f64::from(edge) / f64::from(width.max(height));
    let scale = |v: u32| ((f64::from(v) * r).round() as u32).max(1);
    (scale(width), scale(height))
}

fn convert(
    f: &IWICImagingFactory,
    source: impl Param<IWICBitmapSource>,
    to: &GUID,
) -> Result<IWICFormatConverter, String> {
    unsafe {
        let c = f.CreateFormatConverter().map_err(err)?;
        c.Initialize(
            source,
            to,
            WICBitmapDitherTypeNone,
            None::<&IWICPalette>,
            0.0,
            WICBitmapPaletteTypeCustom,
        )
        .map_err(err)?;
        Ok(c)
    }
}

fn reader(path: &Path, video: bool) -> Result<IMFSourceReader, String> {
    let mut attrs = None;
    unsafe { MFCreateAttributes(&mut attrs, 1) }.map_err(err)?;
    let attrs = attrs.ok_or("Media Foundation の属性を作れません")?;
    if video {
        unsafe { attrs.SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1) }.map_err(err)?;
    }
    unsafe { MFCreateSourceReaderFromURL(&HSTRING::from(path.as_os_str()), &attrs) }
        .map_err(|e| format!("{}: {}", path.display(), err(e)))
}

const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
const AUDIO: u32 = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;

fn duration(r: &IMFSourceReader) -> f64 {
    unsafe { r.GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE.0 as u32, &MF_PD_DURATION) }
        .ok()
        .and_then(|v| u64::try_from(&v).ok())
        .map_or(0.0, |t| t as f64 / UNIT)
}

fn native(r: &IMFSourceReader, stream: u32) -> Option<IMFMediaType> {
    unsafe { r.GetNativeMediaType(stream, 0) }.ok()
}

/// 時計回りの回転の角度。
fn rotation(t: &IMFMediaType) -> u32 {
    unsafe { t.GetUINT32(&MF_MT_VIDEO_ROTATION) }.unwrap_or(0)
}

fn frame_size(t: &IMFMediaType) -> Option<(u32, u32)> {
    let s = unsafe { t.GetUINT64(&MF_MT_FRAME_SIZE) }.ok()?;
    Some(((s >> 32) as u32, s as u32))
}

pub fn info(path: &Path) -> Result<Info, String> {
    let _s = Session::new()?;
    let r = reader(path, false)?;
    let video = native(&r, VIDEO).and_then(|t| {
        let (w, h) = frame_size(&t)?;
        Some(if rotation(&t) % 180 == 90 {
            (h, w)
        } else {
            (w, h)
        })
    });
    Ok(Info {
        duration: duration(&r),
        video,
        audio: native(&r, AUDIO).is_some(),
    })
}

fn only(r: &IMFSourceReader, stream: u32) -> Result<(), String> {
    unsafe {
        r.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)
            .map_err(err)?;
        r.SetStreamSelection(stream, true).map_err(err)
    }
}

fn output(
    r: &IMFSourceReader,
    stream: u32,
    major: GUID,
    sub: GUID,
) -> Result<IMFMediaType, String> {
    unsafe {
        let t = MFCreateMediaType().map_err(err)?;
        t.SetGUID(&MF_MT_MAJOR_TYPE, &major).map_err(err)?;
        t.SetGUID(&MF_MT_SUBTYPE, &sub).map_err(err)?;
        r.SetCurrentMediaType(stream, None, &t).map_err(err)?;
        r.GetCurrentMediaType(stream).map_err(err)
    }
}

fn seek(r: &IMFSourceReader, secs: f64) -> Result<(), String> {
    let at = PROPVARIANT::from((secs * UNIT) as i64);
    unsafe { r.SetCurrentPosition(&GUID::zeroed(), &at) }.map_err(err)
}

/// 次のサンプルと、その始まり（秒）。終わりなら None。
fn next(r: &IMFSourceReader, stream: u32) -> Result<Option<(IMFSample, f64)>, String> {
    loop {
        let mut flags = 0u32;
        let mut at = 0i64;
        let mut sample = None;
        unsafe {
            r.ReadSample(
                stream,
                0,
                None,
                Some(&mut flags),
                Some(&mut at),
                Some(&mut sample),
            )
        }
        .map_err(err)?;
        if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 {
            return Err("メディアの読み取りに失敗しました".into());
        }
        if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
            return Ok(None);
        }
        // 形式が変わったときなどは中身のないものが届く
        if let Some(s) = sample {
            return Ok(Some((s, at as f64 / UNIT)));
        }
    }
}

/// サンプルの中身を読む。
fn bytes<R>(s: &IMFSample, f: impl FnOnce(&[u8]) -> R) -> Result<R, String> {
    unsafe {
        let buf = s.ConvertToContiguousBuffer().map_err(err)?;
        let mut p = std::ptr::null_mut();
        let mut len = 0u32;
        buf.Lock(&mut p, None, Some(&mut len)).map_err(err)?;
        let r = f(std::slice::from_raw_parts(p, len as usize));
        buf.Unlock().map_err(err)?;
        Ok(r)
    }
}

pub fn video_frame(path: &Path, at: f64, _edge: u32) -> Result<Frame, String> {
    let _s = Session::new()?;
    let r = reader(path, true)?;
    let turn = native(&r, VIDEO)
        .map(|t| rotation(&t))
        .ok_or_else(|| format!("{}: 映像がありません", path.display()))?;
    only(&r, VIDEO)?;
    let t = output(&r, VIDEO, MFMediaType_Video, MFVideoFormat_RGB32)?;
    let (w, h) = frame_size(&t).ok_or("映像のサイズを取得できません")?;
    let end = duration(&r);
    let at = if end > 0.0 { at.min(end) } else { at };
    seek(&r, at)?;
    // 戻った先のキーフレームから、at に届くまで読み進める。最後まで届かなければ最後のフレームを使う
    let mut last = None;
    while let Some((s, t)) = next(&r, VIDEO)? {
        let reached = t + 0.001 >= at;
        last = Some(s);
        if reached {
            break;
        }
    }
    let s = last.ok_or_else(|| format!("{}: フレームを読み取れません", path.display()))?;
    // デコーダーが行数や行の幅を 16 の倍数に切り上げると、読み始めてから形式が変わる。行の幅はそのあとの形式から取る
    let now = unsafe { r.GetCurrentMediaType(VIDEO) }.map_err(err)?;
    let stride = unsafe { now.GetUINT32(&MF_MT_DEFAULT_STRIDE) }.map_or_else(
        |_| frame_size(&now).map_or(w, |(fw, _)| fw) as i32 * 4,
        |s| s as i32,
    );
    let rgba = bgrx_to_rgba(&s, w as usize, h as usize, stride)?;
    Ok(rotate(
        Frame {
            width: w,
            height: h,
            rgba,
        },
        turn,
    ))
}

/// RGB32（B・G・R・使わない 1 バイト）のフレームの左上の w × h を RGBA にする。
/// 行の幅（stride、バイト）は映像の幅より広いことがあり、負なら下の行から並んでいる。
fn bgrx_to_rgba(s: &IMFSample, w: usize, h: usize, stride: i32) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(w * h * 4);
    unsafe {
        let mut put = |top: *const u8, pitch: isize| {
            for y in 0..h {
                let row = std::slice::from_raw_parts(top.offset(y as isize * pitch), w * 4);
                for px in row.as_chunks::<4>().0 {
                    out.extend_from_slice(&[px[2], px[1], px[0], 255]);
                }
            }
        };
        let buf = s.ConvertToContiguousBuffer().map_err(err)?;
        if let Ok(b2) = buf.cast::<IMF2DBuffer>() {
            let mut p = std::ptr::null_mut();
            let mut pitch = 0i32;
            b2.Lock2D(&mut p, &mut pitch).map_err(err)?;
            if pitch.unsigned_abs() as usize >= w * 4 {
                put(p, pitch as isize);
            }
            b2.Unlock2D().map_err(err)?;
        } else {
            let mut p = std::ptr::null_mut();
            let mut len = 0u32;
            buf.Lock(&mut p, None, Some(&mut len)).map_err(err)?;
            let pitch = stride.unsigned_abs() as usize;
            let rows = len as usize / pitch.max(1);
            if pitch >= w * 4 && h > 0 && h <= rows {
                if stride < 0 {
                    put(p.add((h - 1) * pitch), -(pitch as isize));
                } else {
                    put(p, pitch as isize);
                }
            }
            buf.Unlock().map_err(err)?;
        }
    }
    if out.len() != w * h * 4 {
        return Err("フレームのサイズが一致しません".into());
    }
    Ok(out)
}

pub fn decode_audio(
    path: &Path,
    start: f64,
    end: Option<f64>,
    rate: u32,
    max: usize,
) -> Result<Vec<f32>, String> {
    let _s = Session::new()?;
    let r = reader(path, false)?;
    if native(&r, AUDIO).is_none() {
        return Err(format!("{}: 音声がありません", path.display()));
    }
    only(&r, AUDIO)?;
    let t = output(&r, AUDIO, MFMediaType_Audio, MFAudioFormat_Float)?;
    let channels = unsafe { t.GetUINT32(&MF_MT_AUDIO_NUM_CHANNELS) }.map_err(err)? as usize;
    let from = unsafe { t.GetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND) }.map_err(err)?;
    if channels == 0 || from == 0 {
        return Err("音声の形式を取得できません".into());
    }
    if start > 0.0 {
        seek(&r, start)?;
    }
    let mut out = Resampler::new(from, rate, max);
    while let Some((s, at)) = next(&r, AUDIO)? {
        if end.is_some_and(|e| at >= e) {
            break;
        }
        let floats = bytes(&s, |b| {
            b.as_chunks::<4>()
                .0
                .iter()
                .map(|x| f32::from_le_bytes(*x))
                .collect::<Vec<f32>>()
        })?;
        let frames = floats.len() / channels;
        // サンプルの中で start より前と end より後ろを除く
        let skip = (((start - at) * f64::from(from)).ceil().max(0.0) as usize).min(frames);
        let take = end.map_or(frames, |e| {
            (((e - at) * f64::from(from)).ceil().max(0.0) as usize).min(frames)
        });
        if take > skip {
            out.push(&floats[skip * channels..take * channels], channels)?;
        }
    }
    Ok(out.finish())
}
