use std::sync::{Arc, OnceLock};

use super::{
    Loaded, Manifest, SCRIPT, error, files, icons, models_of, runtime::Prepared, settings_of,
};

const ALL: [(&str, &str, Option<&[u8]>); 6] = [
    (
        "image",
        include_str!("../../../../plugins/image/plugin.json"),
        Some(include_bytes!(concat!(env!("OUT_DIR"), "/image.wasm"))),
    ),
    (
        "video",
        include_str!("../../../../plugins/video/plugin.json"),
        Some(include_bytes!(concat!(env!("OUT_DIR"), "/video.wasm"))),
    ),
    (
        "audio",
        include_str!("../../../../plugins/audio/plugin.json"),
        Some(include_bytes!(concat!(env!("OUT_DIR"), "/audio.wasm"))),
    ),
    (
        "archive",
        include_str!("../../../../plugins/archive/plugin.json"),
        Some(include_bytes!(concat!(env!("OUT_DIR"), "/archive.wasm"))),
    ),
    (
        "youtube",
        include_str!("../../../../plugins/youtube/plugin.json"),
        Some(include_bytes!(concat!(env!("OUT_DIR"), "/youtube.wasm"))),
    ),
    (
        "mermaid",
        include_str!("../../../../plugins/mermaid/plugin.json"),
        None,
    ),
];

const UI_FILES: &[(&str, &str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/ui_files.rs"));

fn embedded(dir: &str, rel: &str) -> Option<&'static [u8]> {
    let rel = files::normal(rel)?;
    UI_FILES
        .iter()
        .find(|(d, r, _)| *d == dir && *r == rel)
        .map(|(_, _, b)| *b)
}

pub(super) fn file(id: &str, rel: &str) -> Option<&'static [u8]> {
    static DIRS: OnceLock<Vec<(String, &str)>> = OnceLock::new();
    let dirs = DIRS.get_or_init(|| {
        ALL.iter()
            .filter_map(|(dir, json, _)| Some((Manifest::parse(json).ok()?.id, *dir)))
            .collect()
    });
    let (_, dir) = dirs.iter().find(|(i, _)| i == id)?;
    embedded(dir, rel)
}

type Slot = Option<Result<Arc<Prepared>, String>>;

/// WASM を動かせるようにするのは時間がかかるので、最初の一度だけにする。
fn prepared() -> &'static [Slot] {
    static P: OnceLock<Vec<Slot>> = OnceLock::new();
    P.get_or_init(|| {
        ALL.iter()
            .map(|(_, json, wasm)| {
                let manifest = Manifest::parse(json).map_err(|e| e.to_string());
                wasm.map(|b| manifest.and_then(|m| Prepared::new(b, &m).map(Arc::new)))
            })
            .collect()
    })
}

pub(super) fn load() -> Vec<Loaded> {
    ALL.iter()
        .zip(prepared())
        .map(|((dir, json, _), pre)| {
            let manifest = Manifest::parse(json).expect("コア機能の plugin.json が読めない");
            let mut problems = Vec::new();
            let wasm = match pre {
                Some(Ok(p)) => Some(Arc::clone(p)),
                Some(Err(e)) => {
                    problems.push(error(format!("plugin.wasm の読み込みに失敗しました：{e}")));
                    None
                }
                None => None,
            };
            // コア機能のスクリプトは build.rs の UI_PLUGINS に書いたものだけビルドする
            let script = embedded(dir, SCRIPT).map(|_| SCRIPT.to_owned());
            let settings = settings_of(&manifest, &mut problems);
            let models = models_of(&manifest, &mut problems);
            let icons = icons::load(&manifest, |rel| file(&manifest.id, rel).map(<[u8]>::to_vec));
            Loaded {
                manifest,
                builtin: true,
                dir: None,
                wasm,
                script,
                settings,
                problems,
                source: None,
                recorded: None,
                blocked: false,
                off: Default::default(),
                dev: false,
                installed: 0,
                icons,
                models,
            }
        })
        .collect()
}

pub(super) fn ids() -> Vec<String> {
    ALL.iter()
        .filter_map(|(_, json, _)| Manifest::parse(json).ok())
        .map(|m| m.id)
        .collect()
}
