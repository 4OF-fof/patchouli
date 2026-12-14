//! モデルをダウンロードする。版とハッシュは固定し、途中で切れたら続きから読む。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

pub use crate::download::Progress;
use crate::download::{self, Asset};

use super::{dir, models};

const MODELS: [Asset<'static>; 2] = [
    Asset {
        url: "https://huggingface.co/ggml-org/embeddinggemma-2-GGUF/resolve/6ea3e3a309d12a4779cfda98b8c19800d2d5da71/embeddinggemma-2-Q8_0.gguf",
        name: super::MODEL_FILE,
        size: 309855456,
        sha256: "2188ac1deca4b77dffefd603c2776a9d76d9d74ec01841392982ebb840b09135",
    },
    Asset {
        url: "https://huggingface.co/ggml-org/embeddinggemma-2-GGUF/resolve/6ea3e3a309d12a4779cfda98b8c19800d2d5da71/mmproj-embeddinggemma-2-Q8_0.gguf",
        name: super::MMPROJ_FILE,
        size: 554821056,
        sha256: "0531309472a6bc6f4b146c3736eee7795ec9db1903c25490d3c937490cef6dd8",
    },
];

static BUSY: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

pub fn downloading() -> bool {
    BUSY.load(Ordering::Relaxed)
}

pub fn cancel() {
    CANCEL.store(true, Ordering::Relaxed);
}

/// まだダウンロードしていないもの（ダウンロードした先と、もの）。
fn missing() -> Vec<(PathBuf, &'static Asset<'static>)> {
    MODELS
        .iter()
        .map(|m| (models().join(m.name), m))
        .filter(|(to, _)| !to.is_file())
        .collect()
}

/// これからダウンロードする大きさ。途中まで読んだものは、その分を引く。
pub fn need() -> u64 {
    missing().iter().map(|(to, a)| download::need(a, to)).sum()
}

struct Busy;

impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Relaxed);
    }
}

/// ないものをダウンロードする。
pub fn install(progress: &mut dyn FnMut(Progress)) -> Result<(), String> {
    if BUSY.swap(true, Ordering::Relaxed) {
        return Err("現在ダウンロード中です".into());
    }
    let _busy = Busy;
    CANCEL.store(false, Ordering::Relaxed);
    download::check_room(&dir(), need())?;
    for (to, a) in missing() {
        download::download(a, &to, &CANCEL, progress)?;
    }
    Ok(())
}
