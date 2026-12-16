//! モデルをダウンロードする。版とハッシュは固定し、途中で切れたら続きから読む。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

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
static FAILED: Mutex<Option<String>> = Mutex::new(None);

pub fn downloading() -> bool {
    BUSY.load(Ordering::Relaxed)
}

/// 最後のダウンロードに失敗した理由。中止したときは None。
pub fn failed() -> Option<String> {
    FAILED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

fn set_failed(e: Option<String>) {
    *FAILED.lock().unwrap_or_else(PoisonError::into_inner) = e;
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

/// モデル全体の大きさ。
pub fn size() -> u64 {
    MODELS.iter().map(|m| m.size).sum()
}

/// 1 回分のダウンロード。持っているあいだは downloading が true になる。
pub struct Job(());

impl Drop for Job {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Relaxed);
    }
}

/// ダウンロードを始める。すでに始まっていれば None。
pub fn begin() -> Option<Job> {
    if BUSY.swap(true, Ordering::Relaxed) {
        return None;
    }
    CANCEL.store(false, Ordering::Relaxed);
    set_failed(None);
    Some(Job(()))
}

impl Job {
    /// ないものをダウンロードする。
    pub fn run(self, progress: &mut dyn FnMut(Progress)) -> Result<(), String> {
        let r = fetch(progress);
        if let Err(e) = &r
            && !CANCEL.load(Ordering::Relaxed)
        {
            set_failed(Some(e.clone()));
        }
        r
    }
}

fn fetch(progress: &mut dyn FnMut(Progress)) -> Result<(), String> {
    download::check_room(&dir(), need())?;
    for (to, a) in missing() {
        download::download(a, &to, &CANCEL, progress)?;
    }
    Ok(())
}
