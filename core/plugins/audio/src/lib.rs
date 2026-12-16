wit_bindgen::generate!({
    inline: "
        package local:audio;

        world audio {
            include patchouli:plugin/thumbnail-role@0.23.0;
            include patchouli:plugin/details-role@0.23.0;
            include patchouli:plugin/excerpt-role@0.23.0;
            include patchouli:plugin/waveform-role@0.23.0;
        }
    ",
    path: "../../../sdk/plugin/wit",
    world: "local:audio/audio",
    generate_all,
});

use exports::patchouli::plugin as role;
use patchouli::plugin::host;
use patchouli::plugin::types::{
    Detail, DetailsResult, ExcerptBudget, ExcerptPart, File, Fit, Media, ThumbnailResult,
};

#[path = "../../shared/clock.rs"]
mod clock;
#[path = "../../shared/excerpt.rs"]
mod excerpt;
#[path = "../../shared/pcm.rs"]
mod pcm;

mod analyze;
mod bpm;
mod cover;
mod wave;

struct Audio;

impl role::thumbnail::Guest for Audio {
    /// タグに入っているジャケット。なければ画像は返さず、アプリが波形を描く。
    fn thumbnail(_format: String, f: File, _edge: u32) -> Result<Option<ThumbnailResult>, String> {
        Ok(Some(ThumbnailResult {
            image: cover::cover(&f).ok().flatten(),
            size: None,
            fit: Fit::Center,
            media: Some(Media::Audio),
        }))
    }
}

fn row(label: &str, value: String) -> Detail {
    Detail {
        label: label.into(),
        value,
        filter: None,
    }
}

impl role::details::Guest for Audio {
    /// symphonia で読めなければ、再生時間だけを OS のメディア機能で読む。
    fn details(format: String, f: File) -> Result<DetailsResult, String> {
        let rows = match analyze::analyze(&format, &f) {
            Ok(a) => {
                let bpm = a.bpm.map_or("—".into(), |b| format!("{b:.0}"));
                let kbps = a.kbps.map_or("—".into(), |k| format!("{k:.0} kbps"));
                vec![
                    row("BPM", bpm),
                    row("再生時間", clock::clock(a.secs)),
                    row("ビットレート", kbps),
                ]
            }
            Err(e) => {
                let m = host::media_info(&f).map_err(|e2| format!("{e} / {e2}"))?;
                vec![row("再生時間", clock::clock(m.duration))]
            }
        };
        Ok(DetailsResult { rows, text: None })
    }
}

impl role::excerpt::Guest for Audio {
    /// symphonia で読めなければ、OS のメディア機能で読む。
    fn excerpt(format: String, f: File, budget: ExcerptBudget) -> Result<Vec<ExcerptPart>, String> {
        pcm::audio(&format, &f, &budget).or_else(|e| {
            let m = host::media_info(&f).map_err(|e2| format!("{e} / {e2}"))?;
            Ok(excerpt::decoded(&f, m.duration, &budget))
        })
    }
}

impl role::waveform::Guest for Audio {
    fn waveform(format: String, f: File, count: u32) -> Result<Vec<f32>, String> {
        wave::waveform(&format, &f, count)
    }
}

export!(Audio);
