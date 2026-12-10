//! 音声の波形。全体を等分した区間ごとの音の大きさ（二乗平均の平方根）。

use symphonia::core::errors::Error;
use symphonia::core::formats::TrackType;

use crate::patchouli::plugin::host;
use crate::patchouli::plugin::types::File;
use crate::pcm;

/// 長さがわからなくても等分できるよう、区切りごとの二乗の和を持つ。区切りが増えすぎたら、隣どうしをまとめて区切りを倍にする。
struct Meter {
    limit: usize,
    sums: Vec<f64>,
    size: u64,
    sum: f64,
    count: u64,
}

impl Meter {
    fn new(points: u32) -> Meter {
        Meter {
            limit: points as usize * 16,
            sums: Vec::new(),
            size: 1,
            sum: 0.0,
            count: 0,
        }
    }

    /// 1 サンプルの二乗。
    fn push(&mut self, v: f64) {
        self.sum += v;
        self.count += 1;
        if self.count < self.size {
            return;
        }
        self.sums.push(self.sum);
        self.sum = 0.0;
        self.count = 0;
        if self.sums.len() >= self.limit {
            self.sums = self.sums.chunks(2).map(|c| c.iter().sum()).collect();
            self.size *= 2;
        }
    }

    fn finish(mut self, points: u32) -> Vec<f32> {
        let points = points as usize;
        let mut sizes = vec![self.size; self.sums.len()];
        // 終わりの半端な区切りも、長さのぶんだけ入れる
        if self.count > 0 {
            self.sums.push(self.sum);
            sizes.push(self.count);
        }
        let len = self.sums.len();
        if len == 0 {
            return vec![0.0; points];
        }
        (0..points)
            .map(|p| {
                let from = (p * len / points).min(len - 1);
                let to = ((p + 1) * len / points).max(from + 1);
                let s: f64 = self.sums[from..to].iter().sum();
                let n: u64 = sizes[from..to].iter().sum();
                (s / n as f64).sqrt() as f32
            })
            .collect()
    }
}

fn by_symphonia(ext: &str, f: &File, count: u32) -> Result<Vec<f32>, String> {
    let mut format = pcm::reader(ext, f)?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or("音声がありません")?;
    let id = track.id;
    let params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .ok_or("音声の形式を取得できません")?
        .clone();
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&params, &Default::default())
        .map_err(|e| e.to_string())?;
    let mut meter = Meter::new(count);
    let mut buf = Vec::<f32>::new();
    let mut decoded = 0;
    loop {
        let packet = match format.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) | Err(Error::IoError(_)) => break,
            Err(Error::DecodeError(_)) => continue,
            Err(e) => return Err(e.to_string()),
        };
        if packet.track_id != id {
            continue;
        }
        let Ok(b) = decoder.decode(&packet) else {
            continue;
        };
        let ch = b.spec().channels().count().max(1);
        b.copy_to_vec_interleaved(&mut buf);
        for fr in buf.chunks_exact(ch) {
            let v: f32 = fr.iter().map(|x| x * x).sum();
            meter.push(f64::from(v / ch as f32));
        }
        decoded += 1;
    }
    if decoded == 0 {
        return Err("音声をデコードできません".into());
    }
    Ok(meter.finish(count))
}

const RATE: u32 = 16_000;

/// OS のメディア機能で、これだけの秒数ずつ読む。
const CHUNK: f64 = 60.0;

fn by_os(f: &File, count: u32) -> Result<Vec<f32>, String> {
    let secs = host::media_info(f)?.duration;
    if !secs.is_finite() || secs <= 0.0 {
        return Err("音声の長さを取得できません".into());
    }
    let mut meter = Meter::new(count);
    let mut at = 0.0;
    while at < secs {
        let end = (at + CHUNK).min(secs);
        for x in host::decode_audio(f, at, Some(end), RATE)? {
            meter.push(f64::from(x * x));
        }
        at = end;
    }
    Ok(meter.finish(count))
}

/// symphonia で読めなければ、OS のメディア機能で読む。
pub fn waveform(ext: &str, f: &File, count: u32) -> Result<Vec<f32>, String> {
    if count == 0 {
        return Ok(Vec::new());
    }
    by_symphonia(ext, f, count).or_else(|e| by_os(f, count).map_err(|e2| format!("{e} / {e2}")))
}
