//! 画像は ImageIO、動画と音声は AVFoundation で読む。
// 非同期の API は完了を待つ仕組みが要るため、同期の API（新しい OS で非推奨になったもの）を使う
#![allow(deprecated)]

use std::ffi::c_void;
use std::path::Path;
use std::ptr::NonNull;

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::AnyObject;
use objc2_av_foundation::{
    AVAsset, AVAssetImageGenerator, AVAssetReader, AVAssetReaderOutput, AVAssetReaderStatus,
    AVAssetReaderTrackOutput, AVAssetTrack, AVMediaType, AVMediaTypeAudio, AVMediaTypeVideo,
    AVURLAsset,
};
use objc2_avf_audio::{
    AVFormatIDKey, AVLinearPCMBitDepthKey, AVLinearPCMIsBigEndianKey, AVLinearPCMIsFloatKey,
    AVLinearPCMIsNonInterleaved, AVNumberOfChannelsKey, AVSampleRateKey,
};
use objc2_core_foundation::{
    CFBoolean, CFData, CFDictionary, CFNumber, CFString, CFType, CGPoint, CGRect, CGSize,
};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGBitmapInfo, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo,
};
use objc2_core_media::{CMTime, CMTimeRange, kCMTimePositiveInfinity, kCMTimeZero};
use objc2_foundation::{NSArray, NSDictionary, NSError, NSNumber, NSString, NSURL};
use objc2_image_io::{
    CGImageSource, kCGImageSourceCreateThumbnailFromImageAlways,
    kCGImageSourceCreateThumbnailWithTransform, kCGImageSourceThumbnailMaxPixelSize,
};

use super::{Frame, Info, too_long};

/// kAudioFormatLinearPCM
const LINEAR_PCM: u32 = u32::from_be_bytes(*b"lpcm");
const TIMESCALE: i32 = 48_000;

fn ns(e: Retained<NSError>) -> String {
    e.localizedDescription().to_string()
}

fn asset(path: &Path) -> Result<Retained<AVURLAsset>, String> {
    if !path.is_file() {
        return Err(format!("{}: ファイルがありません", path.display()));
    }
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    Ok(unsafe { AVURLAsset::URLAssetWithURL_options(&url, None) })
}

fn tracks(a: &AVAsset, kind: Option<&'static AVMediaType>) -> Retained<NSArray<AVAssetTrack>> {
    match kind {
        Some(k) => unsafe { a.tracksWithMediaType(k) },
        None => NSArray::new(),
    }
}

fn seconds(t: CMTime) -> f64 {
    let s = unsafe { t.seconds() };
    if s.is_finite() { s.max(0.0) } else { 0.0 }
}

fn at(secs: f64) -> CMTime {
    unsafe { CMTime::with_seconds(secs, TIMESCALE) }
}

/// 回転を反映した見た目の大きさ。
fn shown(t: &AVAssetTrack) -> (u32, u32) {
    let s = unsafe { t.naturalSize() };
    let m = unsafe { t.preferredTransform() };
    let w = (m.a * s.width + m.c * s.height).abs();
    let h = (m.b * s.width + m.d * s.height).abs();
    (w.round() as u32, h.round() as u32)
}

pub fn image(bytes: &[u8], edge: u32) -> Result<Frame, String> {
    let data = CFData::from_bytes(bytes);
    let source = unsafe { CGImageSource::with_data(&data, None) }.ok_or("画像を読み取れません")?;
    let yes: &CFType = CFBoolean::new(true);
    let max = CFNumber::new_i64(i64::from(edge));
    let mut keys: Vec<&CFString> = unsafe {
        vec![
            kCGImageSourceCreateThumbnailFromImageAlways,
            kCGImageSourceCreateThumbnailWithTransform,
        ]
    };
    let mut values = vec![yes, yes];
    if edge > 0 {
        keys.push(unsafe { kCGImageSourceThumbnailMaxPixelSize });
        values.push(&max);
    }
    let options = CFDictionary::<CFString, CFType>::from_slices(&keys, &values);
    let image = unsafe { source.thumbnail_at_index(0, Some(options.as_opaque())) }
        .ok_or("画像を読み取れません")?;
    rgba(&image)
}

pub fn info(path: &Path) -> Result<Info, String> {
    autoreleasepool(|_| {
        let a = asset(path)?;
        let video = tracks(&a, unsafe { AVMediaTypeVideo });
        let audio = tracks(&a, unsafe { AVMediaTypeAudio });
        if video.is_empty() && audio.is_empty() {
            return Err(format!(
                "{}: 動画と音声のどちらも読み取れません",
                path.display()
            ));
        }
        Ok(Info {
            duration: seconds(unsafe { a.duration() }),
            video: video.firstObject().map(|t| shown(&t)),
            audio: !audio.is_empty(),
        })
    })
}

pub fn video_frame(path: &Path, secs: f64, edge: u32) -> Result<Frame, String> {
    autoreleasepool(|_| {
        let a = asset(path)?;
        if tracks(&a, unsafe { AVMediaTypeVideo }).is_empty() {
            return Err(format!("{}: 映像がありません", path.display()));
        }
        let end = seconds(unsafe { a.duration() });
        let secs = if end > 0.0 { secs.min(end) } else { secs };
        let image = unsafe {
            let g = AVAssetImageGenerator::assetImageGeneratorWithAsset(&a);
            g.setAppliesPreferredTrackTransform(true);
            if edge > 0 {
                g.setMaximumSize(CGSize::new(f64::from(edge), f64::from(edge)));
            }
            g.setRequestedTimeToleranceBefore(kCMTimeZero);
            g.setRequestedTimeToleranceAfter(kCMTimeZero);
            g.copyCGImageAtTime_actualTime_error(at(secs), std::ptr::null_mut())
        }
        .map_err(|e| format!("{}: {}", path.display(), ns(e)))?;
        rgba(&image)
    })
}

fn rgba(image: &CGImage) -> Result<Frame, String> {
    let w = CGImage::width(Some(image));
    let h = CGImage::height(Some(image));
    if w == 0 || h == 0 {
        return Err("フレームのサイズを取得できません".into());
    }
    let mut buf = vec![0u8; w * h * 4];
    let space = CGColorSpace::new_device_rgb();
    let info = CGImageAlphaInfo::PremultipliedLast.0 | CGBitmapInfo::ByteOrder32Big.bits();
    let ctx = unsafe {
        CGBitmapContextCreate(
            buf.as_mut_ptr().cast::<c_void>(),
            w,
            h,
            8,
            w * 4,
            space.as_deref(),
            info,
        )
    }
    .ok_or("フレームを描けません")?;
    CGContext::draw_image(
        Some(&ctx),
        CGRect::new(CGPoint::ZERO, CGSize::new(w as f64, h as f64)),
        Some(image),
    );
    drop(ctx);
    // ビットマップのコンテキストは乗算済みでしか描けないので、描いたあとで戻す
    for px in buf.chunks_exact_mut(4) {
        let a = u32::from(px[3]);
        if a > 0 && a < 255 {
            for c in &mut px[..3] {
                *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    Ok(Frame {
        width: w as u32,
        height: h as u32,
        rgba: buf,
    })
}

fn settings(rate: u32) -> Result<Retained<NSDictionary<NSString, AnyObject>>, String> {
    let keys = unsafe {
        [
            AVFormatIDKey,
            AVSampleRateKey,
            AVNumberOfChannelsKey,
            AVLinearPCMBitDepthKey,
            AVLinearPCMIsFloatKey,
            AVLinearPCMIsBigEndianKey,
            AVLinearPCMIsNonInterleaved,
        ]
    };
    let keys: Vec<&NSString> = keys
        .into_iter()
        .collect::<Option<_>>()
        .ok_or("音声形式の名前を取得できません")?;
    let format = NSNumber::numberWithUnsignedInt(LINEAR_PCM);
    let rate = NSNumber::numberWithDouble(f64::from(rate));
    let mono = NSNumber::numberWithUnsignedInt(1);
    let bits = NSNumber::numberWithUnsignedInt(32);
    let yes = NSNumber::numberWithBool(true);
    let no = NSNumber::numberWithBool(false);
    let values: [&AnyObject; 7] = [&format, &rate, &mono, &bits, &yes, &no, &no];
    Ok(NSDictionary::from_slices(&keys, &values))
}

pub fn decode_audio(
    path: &Path,
    start: f64,
    end: Option<f64>,
    rate: u32,
    max: usize,
) -> Result<Vec<f32>, String> {
    autoreleasepool(|_| {
        let a = asset(path)?;
        let track = tracks(&a, unsafe { AVMediaTypeAudio })
            .firstObject()
            .ok_or_else(|| format!("{}: 音声がありません", path.display()))?;
        let reader = unsafe { AVAssetReader::assetReaderWithAsset_error(&a) }
            .map_err(|e| format!("{}: {}", path.display(), ns(e)))?;
        let settings = settings(rate)?;
        let output = unsafe {
            AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(
                &track,
                Some(&settings),
            )
        };
        let output: &AVAssetReaderOutput = &output;
        let length = end.map_or(unsafe { kCMTimePositiveInfinity }, |e| at(e - start));
        unsafe {
            output.setAlwaysCopiesSampleData(false);
            reader.setTimeRange(CMTimeRange::new(at(start), length));
            if !reader.canAddOutput(output) {
                return Err(format!("{}: 音声を読み取れません", path.display()));
            }
            reader.addOutput(output);
            if !reader.startReading() {
                return Err(reader
                    .error()
                    .map_or_else(|| "音声を読み取れません".into(), ns));
            }
        }
        let mut out = Vec::new();
        while let Some(sample) = unsafe { output.copyNextSampleBuffer() } {
            let Some(block) = (unsafe { sample.data_buffer() }) else {
                continue;
            };
            let len = unsafe { block.data_length() };
            let mut bytes = vec![0u8; len];
            let Some(dst) = NonNull::new(bytes.as_mut_ptr().cast::<c_void>()) else {
                continue;
            };
            if unsafe { block.copy_data_bytes(0, len, dst) } != 0 {
                return Err("音声を読み取れません".into());
            }
            out.extend(
                bytes
                    .chunks_exact(4)
                    .map(|x| f32::from_le_bytes([x[0], x[1], x[2], x[3]])),
            );
            if out.len() > max {
                return Err(too_long(max));
            }
        }
        if unsafe { reader.status() } == AVAssetReaderStatus::Failed {
            return Err(unsafe { reader.error() }.map_or_else(|| "音声を読み取れません".into(), ns));
        }
        Ok(out)
    })
}
