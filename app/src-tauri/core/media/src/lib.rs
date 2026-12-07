//! 画像と動画のフレームと音声のデコード。OS のメディア機能（Windows は WIC と Media Foundation、macOS は ImageIO と AVFoundation）を使う。
//! macOS の型を Windows でも確かめられるよう、C のビルドを含むクレートには依存しない。

use std::path::Path;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "macos")]
use macos as os;
#[cfg(windows)]
use windows as os;

pub struct Info {
    /// 長さ（秒）。
    pub duration: f64,
    /// 映像の見た目の大きさ。回転を反映する。
    pub video: Option<(u32, u32)>,
    pub audio: bool,
}

/// 画像や動画のフレーム。並びは乗算済みでない RGBA で、向きを反映する。
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// 静止画の 1 枚目。長いほうの辺が edge を超えるときは edge に縮める。edge が 0 なら縮めない。
pub fn image(bytes: &[u8], edge: u32) -> Result<Frame, String> {
    #[cfg(any(windows, target_os = "macos"))]
    return os::image(bytes, edge);
    #[cfg(not(any(windows, target_os = "macos")))]
    return Err("この OS では画像を読み取れません".into());
}

pub fn info(path: &Path) -> Result<Info, String> {
    #[cfg(any(windows, target_os = "macos"))]
    return os::info(path);
    #[cfg(not(any(windows, target_os = "macos")))]
    return Err(unsupported(path));
}

/// at 秒のフレーム。edge は長いほうの辺の目安で、OS が縮められるときだけ縮める。
pub fn video_frame(path: &Path, at: f64, edge: u32) -> Result<Frame, String> {
    #[cfg(any(windows, target_os = "macos"))]
    return os::video_frame(path, at.max(0.0), edge);
    #[cfg(not(any(windows, target_os = "macos")))]
    return Err(unsupported(path));
}

/// start 秒から end 秒までの音声を、rate の周波数のモノラルにしたもの。max サンプルを超えるときは失敗にする。
pub fn decode_audio(
    path: &Path,
    start: f64,
    end: Option<f64>,
    rate: u32,
    max: usize,
) -> Result<Vec<f32>, String> {
    if rate == 0 {
        return Err("サンプリング周波数は 1 以上にしてください".into());
    }
    if !start.is_finite() || end.is_some_and(f64::is_nan) {
        return Err("音声の範囲が不正です".into());
    }
    let start = start.max(0.0);
    if end.is_some_and(|e| e <= start) {
        return Ok(Vec::new());
    }
    #[cfg(any(windows, target_os = "macos"))]
    return os::decode_audio(path, start, end, rate, max).map(|mut v| {
        // 圧縮した音声は、戻すと 1 をわずかに超えることがある
        for x in &mut v {
            *x = x.clamp(-1.0, 1.0);
        }
        v
    });
    #[cfg(not(any(windows, target_os = "macos")))]
    return Err(unsupported(path));
}

#[cfg(not(any(windows, target_os = "macos")))]
fn unsupported(path: &Path) -> String {
    format!("{}: この OS では動画と音声を読み取れません", path.display())
}

#[cfg(any(windows, target_os = "macos"))]
fn too_long(max: usize) -> String {
    format!("音声の範囲が長すぎます（{max} サンプルまで）。範囲を分けて読み取ってください")
}

/// 音声を rate の周波数のモノラルにする。縮めるときは区間の平均、広げるときは直線で補う。
#[cfg(windows)]
struct Resampler {
    /// 出す 1 サンプルあたりの、元のサンプルの数。
    step: f64,
    /// 次に出すサンプルの、元のサンプルでの位置。
    next: f64,
    /// 受け取った元のサンプルの数。
    taken: u64,
    prev: f32,
    sum: f64,
    count: u32,
    max: usize,
    out: Vec<f32>,
}

#[cfg(windows)]
impl Resampler {
    fn new(from: u32, to: u32, max: usize) -> Resampler {
        Resampler {
            step: f64::from(from) / f64::from(to),
            next: 0.0,
            taken: 0,
            prev: 0.0,
            sum: 0.0,
            count: 0,
            max,
            out: Vec::new(),
        }
    }

    /// channels のチャンネルが交互に並んだもの。
    fn push(&mut self, interleaved: &[f32], channels: usize) -> Result<(), String> {
        for frame in interleaved.chunks_exact(channels.max(1)) {
            let x = frame.iter().sum::<f32>() / frame.len() as f32;
            self.push_one(x)?;
        }
        Ok(())
    }

    fn push_one(&mut self, x: f32) -> Result<(), String> {
        let i = self.taken as f64;
        self.taken += 1;
        if self.step >= 1.0 {
            self.sum += f64::from(x);
            self.count += 1;
            if self.taken as f64 >= self.next + self.step {
                if self.out.len() >= self.max {
                    return Err(too_long(self.max));
                }
                self.out.push((self.sum / f64::from(self.count)) as f32);
                self.sum = 0.0;
                self.count = 0;
                self.next += self.step;
            }
        } else {
            if i == 0.0 {
                self.prev = x;
            }
            while self.next <= i {
                if self.out.len() >= self.max {
                    return Err(too_long(self.max));
                }
                let t = (self.next - (i - 1.0)).clamp(0.0, 1.0) as f32;
                self.out.push(self.prev + (x - self.prev) * t);
                self.next += self.step;
            }
            self.prev = x;
        }
        Ok(())
    }

    fn finish(mut self) -> Vec<f32> {
        if self.count > 0 {
            self.out.push((self.sum / f64::from(self.count)) as f32);
        }
        self.out
    }
}

/// 回転（時計回りの角度）を反映する。
#[cfg(windows)]
fn rotate(f: Frame, degrees: u32) -> Frame {
    let (w, h) = (f.width as usize, f.height as usize);
    let at = |x: usize, y: usize| (y * w + x) * 4;
    match degrees % 360 {
        90 | 270 => {
            let mut out = vec![0u8; f.rgba.len()];
            for y in 0..h {
                for x in 0..w {
                    let (nx, ny) = if degrees % 360 == 90 {
                        (h - 1 - y, x)
                    } else {
                        (y, w - 1 - x)
                    };
                    let to = (ny * h + nx) * 4;
                    out[to..to + 4].copy_from_slice(&f.rgba[at(x, y)..at(x, y) + 4]);
                }
            }
            Frame {
                width: f.height,
                height: f.width,
                rgba: out,
            }
        }
        180 => {
            let mut rgba = f.rgba;
            let px: Vec<[u8; 4]> = rgba
                .chunks_exact(4)
                .rev()
                .map(|p| [p[0], p[1], p[2], p[3]])
                .collect();
            rgba = px.concat();
            Frame { rgba, ..f }
        }
        _ => f,
    }
}

/// Exif の Orientation（1〜8）を反映する。左右を返してから時計回りに回す。
#[cfg(windows)]
fn orient(f: Frame, orientation: u16) -> Frame {
    let (mirrored, degrees) = match orientation {
        2 => (true, 0),
        3 => (false, 180),
        4 => (true, 180),
        5 => (true, 270),
        6 => (false, 90),
        7 => (true, 90),
        8 => (false, 270),
        _ => (false, 0),
    };
    let f = if mirrored { mirror(f) } else { f };
    rotate(f, degrees)
}

#[cfg(windows)]
fn mirror(mut f: Frame) -> Frame {
    for row in f.rgba.chunks_exact_mut(f.width as usize * 4) {
        let px = row.len() / 4;
        for x in 0..px / 2 {
            let (l, r) = (x * 4, (px - 1 - x) * 4);
            for c in 0..4 {
                row.swap(l + c, r + c);
            }
        }
    }
    f
}
