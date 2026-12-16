wit_bindgen::generate!({
    inline: "
        package local:video;

        world video {
            include patchouli:plugin/thumbnail-role@0.23.0;
            include patchouli:plugin/details-role@0.23.0;
            include patchouli:plugin/excerpt-role@0.23.0;
        }
    ",
    path: "../../../sdk/plugin/wit",
    world: "local:video/video",
    generate_all,
});

use exports::patchouli::plugin as role;
use patchouli::plugin::host;
use patchouli::plugin::types::{
    Detail, DetailsResult, ExcerptBudget, ExcerptMedia, ExcerptPart, File, Fit, Media,
    ThumbnailResult,
};

#[path = "../../shared/clock.rs"]
mod clock;
#[path = "../../shared/excerpt.rs"]
mod excerpt;
#[path = "../../shared/pcm.rs"]
mod pcm;

/// 最初のコマは黒いことが多いので、サムネイルは 1 秒目から取る。それより短ければ最初のコマ。
const AT: f64 = 1.0;

/// 内容を読むときにコマを取る間隔と、コマをまとめる区間の長さ（秒）。
const EVERY: f64 = 5.0;
const SPAN: f64 = 15.0;

struct Video;

impl role::thumbnail::Guest for Video {
    /// OS のメディア機能でコマを取り出す。取り出せなくても、大きさと種類は返す。
    fn thumbnail(_format: String, f: File, edge: u32) -> Result<Option<ThumbnailResult>, String> {
        let meta = host::media_info(&f).ok();
        let at = if meta.as_ref().is_some_and(|m| m.duration > AT) {
            AT
        } else {
            0.0
        };
        Ok(Some(ThumbnailResult {
            image: host::video_frame(&f, at, edge).ok(),
            size: meta.and_then(|m| m.video),
            fit: Fit::Center,
            media: Some(Media::Video),
        }))
    }
}

impl role::details::Guest for Video {
    fn details(_format: String, f: File) -> Result<DetailsResult, String> {
        let m = host::media_info(&f)?;
        let size = m.video.map(|d| Detail {
            label: "解像度".into(),
            value: format!("{} × {}", d.width, d.height),
            filter: None,
        });
        let secs = (m.duration > 0.0).then(|| Detail {
            label: "再生時間".into(),
            value: clock::clock(m.duration),
            filter: None,
        });
        Ok(DetailsResult {
            rows: size.into_iter().chain(secs).collect(),
            text: None,
        })
    }
}

/// SPAN 秒の区間ごとに、EVERY 秒おきのコマ。
fn frames(f: &File, secs: f64, budget: &ExcerptBudget) -> Vec<ExcerptPart> {
    let mut out = Vec::new();
    for start in excerpt::starts(secs, SPAN, budget.max_image_parts) {
        let end = (start + SPAN).min(secs);
        let mut images = Vec::new();
        let mut t = start;
        while t < end && images.len() < budget.max_images as usize {
            match host::video_frame(f, t, budget.edge) {
                Ok(png) => images.push(png),
                Err(e) => {
                    host::log(&e);
                    return out;
                }
            }
            t += EVERY;
        }
        if !images.is_empty() {
            out.push(excerpt::part(start, end, ExcerptMedia::Images(images)));
        }
    }
    out
}

impl role::excerpt::Guest for Video {
    /// コマと音声。音声は symphonia で読めなければ、OS のメディア機能で読む。
    fn excerpt(format: String, f: File, budget: ExcerptBudget) -> Result<Vec<ExcerptPart>, String> {
        let meta = host::media_info(&f).ok();
        let secs = meta.as_ref().map_or(0.0, |m| m.duration);
        let mut parts = if meta.as_ref().is_some_and(|m| m.video.is_some()) && secs > 0.0 {
            frames(&f, secs, &budget)
        } else {
            Vec::new()
        };
        let audio = match pcm::audio(&format, &f, &budget) {
            Ok(a) => a,
            Err(_) if meta.as_ref().is_some_and(|m| m.audio) => excerpt::decoded(&f, secs, &budget),
            Err(_) => Vec::new(),
        };
        parts.extend(audio);
        Ok(parts)
    }
}

export!(Video);
