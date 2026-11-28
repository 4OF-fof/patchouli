//! モデルをダウンロードする。版とハッシュは固定し、途中で切れたら続きから読む。

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use super::{dir, models};

struct Asset {
    url: &'static str,
    name: &'static str,
    size: u64,
    sha256: &'static str,
}

const MODELS: [Asset; 2] = [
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

const MARGIN: u64 = 64 << 20;

static BUSY: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

pub struct Progress<'a> {
    pub file: &'a str,
    pub done: u64,
    pub total: u64,
}

pub fn downloading() -> bool {
    BUSY.load(Ordering::Relaxed)
}

pub fn cancel() {
    CANCEL.store(true, Ordering::Relaxed);
}

fn part_of(to: &Path) -> PathBuf {
    let mut name = to.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    to.with_file_name(name)
}

/// まだダウンロードしていないもの（ダウンロードした先と、もの）。
fn missing() -> Vec<(PathBuf, &'static Asset)> {
    MODELS
        .iter()
        .map(|m| (models().join(m.name), m))
        .filter(|(to, _)| !to.is_file())
        .collect()
}

/// これからダウンロードする大きさ。途中まで読んだものは、その分を引く。
pub fn need() -> u64 {
    missing()
        .iter()
        .map(|(to, a)| {
            let have = fs::metadata(part_of(to)).map_or(0, |m| m.len());
            a.size.saturating_sub(have)
        })
        .sum()
}

/// 空き容量を調べられるよう、いちばん近くにある親のフォルダ。
fn existing(mut p: &Path) -> &Path {
    while !p.exists() {
        match p.parent() {
            Some(q) => p = q,
            None => break,
        }
    }
    p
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
    let todo = missing();
    let room = need() + MARGIN;
    let free = fs4::available_space(existing(&dir())).map_err(|e| e.to_string())?;
    if free < room {
        return Err(format!(
            "空き容量が足りません（必要な容量：{} MB）",
            room.div_ceil(1 << 20)
        ));
    }
    for (to, a) in todo {
        download(a, &to, progress)?;
    }
    Ok(())
}

fn download(a: &Asset, to: &Path, progress: &mut dyn FnMut(Progress)) -> Result<(), String> {
    let failed = |e: &dyn std::fmt::Display| {
        format!("ファイル「{}」のダウンロードに失敗しました：{e}", a.name)
    };
    if let Some(d) = to.parent() {
        fs::create_dir_all(d).map_err(|e| failed(&e))?;
    }
    let part = part_of(to);
    let mut have = fs::metadata(&part).map_or(0, |m| m.len());
    if have > a.size {
        fs::remove_file(&part).map_err(|e| failed(&e))?;
        have = 0;
    }
    if have < a.size {
        // 大きいので全体の長さは区切らず、止まったときに CANCEL を見に戻れるよう、読むごとに区切る
        let mut req = ureq::get(a.url)
            .config()
            .timeout_connect(Some(Duration::from_secs(30)))
            .timeout_per_read(Some(Duration::from_secs(30)))
            .build();
        if have > 0 {
            req = req.header("Range", format!("bytes={have}-"));
        }
        let res = req.call().map_err(|e| failed(&e))?;
        let mut out = if res.status() == 206 {
            fs::OpenOptions::new().append(true).open(&part)
        } else {
            have = 0;
            File::create(&part)
        }
        .map_err(|e| failed(&e))?;
        let mut r = res.into_body().into_reader();
        let mut buf = vec![0u8; 1 << 20];
        let mut told = Instant::now();
        loop {
            if CANCEL.load(Ordering::Relaxed) {
                return Err("ダウンロードをキャンセルしました".into());
            }
            let n = r.read(&mut buf).map_err(|e| failed(&e))?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n]).map_err(|e| failed(&e))?;
            have += n as u64;
            if told.elapsed() > Duration::from_millis(200) {
                told = Instant::now();
                progress(Progress {
                    file: a.name,
                    done: have,
                    total: a.size,
                });
            }
        }
    }
    let mut h = Sha256::new();
    let mut f = File::open(&part).map_err(|e| failed(&e))?;
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).map_err(|e| failed(&e))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    let got: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if got != a.sha256 {
        let _ = fs::remove_file(&part);
        return Err(format!("ファイル「{}」のハッシュ値が一致しません", a.name));
    }
    fs::rename(&part, to).map_err(|e| failed(&e))
}
