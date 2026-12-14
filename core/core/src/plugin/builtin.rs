use std::sync::{Arc, OnceLock};

use super::{Loaded, Manifest, error, files, icons, runtime::Prepared, settings_of};

/// plugin.json と WASM と、icons に書いたファイル。
type Builtin = (
    &'static str,
    &'static [u8],
    &'static [(&'static str, &'static [u8])],
);

const ALL: [Builtin; 5] = [
    (
        include_str!("../../../../app/plugins/image/plugin.json"),
        include_bytes!(concat!(env!("OUT_DIR"), "/image.wasm")),
        &[],
    ),
    (
        include_str!("../../../../app/plugins/video/plugin.json"),
        include_bytes!(concat!(env!("OUT_DIR"), "/video.wasm")),
        &[],
    ),
    (
        include_str!("../../../../app/plugins/audio/plugin.json"),
        include_bytes!(concat!(env!("OUT_DIR"), "/audio.wasm")),
        &[],
    ),
    (
        include_str!("../../../../app/plugins/archive/plugin.json"),
        include_bytes!(concat!(env!("OUT_DIR"), "/archive.wasm")),
        &[],
    ),
    (
        include_str!("../../../../app/plugins/youtube/plugin.json"),
        include_bytes!(concat!(env!("OUT_DIR"), "/youtube.wasm")),
        &[(
            "youtube.svg",
            include_bytes!("../../../../app/plugins/youtube/youtube.svg"),
        )],
    ),
];

pub(super) fn file(id: &str, rel: &str) -> Option<&'static [u8]> {
    static IDS: OnceLock<Vec<String>> = OnceLock::new();
    let ids = IDS.get_or_init(|| {
        ALL.iter()
            .map(|(json, _, _)| Manifest::parse(json).map(|m| m.id).unwrap_or_default())
            .collect()
    });
    let at = ids.iter().position(|i| i == id)?;
    let rel = files::normal(rel)?;
    ALL[at].2.iter().find(|(r, _)| *r == rel).map(|(_, b)| *b)
}

type Slot = Result<Arc<Prepared>, String>;

/// WASM を動かせるようにするのは時間がかかるので、最初の一度だけにする。
fn prepared() -> &'static [Slot] {
    static P: OnceLock<Vec<Slot>> = OnceLock::new();
    P.get_or_init(|| {
        ALL.iter()
            .map(|(json, wasm, _)| {
                let m = Manifest::parse(json).map_err(|e| e.to_string())?;
                Prepared::new(wasm, &m).map(Arc::new)
            })
            .collect()
    })
}

pub(super) fn load() -> Vec<Loaded> {
    ALL.iter()
        .zip(prepared())
        .map(|((json, _, _), pre)| {
            let manifest = Manifest::parse(json).expect("コア機能の plugin.json が読めない");
            let mut problems = Vec::new();
            let wasm = match pre {
                Ok(p) => Some(Arc::clone(p)),
                Err(e) => {
                    problems.push(error(format!("plugin.wasm の読み込みに失敗しました：{e}")));
                    None
                }
            };
            let settings = settings_of(&manifest, &mut problems);
            let icons = icons::load(&manifest, |rel| file(&manifest.id, rel).map(<[u8]>::to_vec));
            Loaded {
                manifest,
                builtin: true,
                wasm,
                settings,
                problems,
                source: None,
                recorded: None,
                blocked: false,
                dev: false,
                installed: 0,
                icons,
            }
        })
        .collect()
}

pub(super) fn ids() -> Vec<String> {
    ALL.iter()
        .filter_map(|(json, _, _)| Manifest::parse(json).ok())
        .map(|m| m.id)
        .collect()
}
