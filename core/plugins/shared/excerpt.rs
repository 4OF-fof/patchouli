use crate::patchouli::plugin::host;
use crate::patchouli::plugin::types::File;
use crate::patchouli::plugin::types::{ExcerptBudget, ExcerptMedia, ExcerptPart};

/// secs を len 秒ずつに分けた区間の始まり。max より多ければ、全体から均等に max 個選ぶ。
pub fn starts(secs: f64, len: f64, max: u32) -> Vec<f64> {
    if max == 0 || !secs.is_finite() {
        return Vec::new();
    }
    let n = ((secs / len).ceil() as u64).max(1);
    let max = u64::from(max);
    let picked: Vec<u64> = if n <= max {
        (0..n).collect()
    } else {
        (0..max).map(|i| i * n / max).collect()
    };
    picked.into_iter().map(|i| i as f64 * len).collect()
}

pub fn part(start: f64, end: f64, media: ExcerptMedia) -> ExcerptPart {
    ExcerptPart {
        start: Some(start),
        end: Some(end),
        media,
    }
}

const RATE: f64 = 16_000.0;

/// rate のモノラルを、区切りごとの平均で 16 kHz に落とした WAV にする。
pub fn wav(mono: &[f32], rate: f64) -> Vec<u8> {
    let step = rate / RATE;
    let n = (mono.len() as f64 / step) as usize;
    let mut out = Vec::with_capacity(44 + n * 2);
    let data = (n * 2) as u32;
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&(RATE as u32).to_le_bytes());
    out.extend_from_slice(&(RATE as u32 * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for k in 0..n {
        let (a, b) = ((k as f64 * step) as usize, ((k + 1) as f64 * step) as usize);
        let s = &mono[a..b.clamp(a + 1, mono.len())];
        let v = s.iter().sum::<f32>() / s.len() as f32;
        out.extend_from_slice(&((v.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    out
}

/// OS のメディア機能で読む、max-audio-secs ごとの 16 kHz・モノラルの WAV。symphonia で読めない形式に使う。
/// secs は全体の長さ。最後の区間は短くても、1 秒あれば読む。
pub fn decoded(f: &File, secs: f64, budget: &ExcerptBudget) -> Vec<ExcerptPart> {
    let len = budget.max_audio_secs.max(1.0);
    let mut out = Vec::new();
    if !secs.is_finite() || secs <= 0.0 {
        return out;
    }
    for s in starts(secs, len, budget.max_audio_parts) {
        let end = (s + len).min(secs);
        match host::decode_audio(f, s, Some(end), RATE as u32) {
            Ok(mono) if mono.len() as f64 >= RATE => {
                out.push(part(s, end, ExcerptMedia::Audio(wav(&mono, RATE))));
            }
            Ok(_) => {}
            Err(e) => {
                host::log(&e);
                break;
            }
        }
    }
    out
}
