//! 大きなファイルをダウンロードする。版とハッシュは固定し、途中で切れたら続きから読む。

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

/// ダウンロードするもの。
pub struct Asset<'a> {
    pub url: &'a str,
    /// 置くときのファイル名。
    pub name: &'a str,
    pub size: u64,
    /// 小文字の 16 進数。
    pub sha256: &'a str,
}

pub struct Progress<'a> {
    pub file: &'a str,
    pub done: u64,
    pub total: u64,
}

/// 空き容量に足しておく分。
const MARGIN: u64 = 64 << 20;

/// 読んでいる途中のファイル。
pub fn part_of(to: &Path) -> PathBuf {
    let mut name = to.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    to.with_file_name(name)
}

/// to に置くためにこれからダウンロードする大きさ。途中まで読んだものは、その分を引く。
pub fn need(a: &Asset, to: &Path) -> u64 {
    if to.is_file() {
        return 0;
    }
    let have = fs::metadata(part_of(to)).map_or(0, |m| m.len());
    a.size.saturating_sub(have)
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

/// dir に need バイト置けるか。
pub fn check_room(dir: &Path, need: u64) -> Result<(), String> {
    let room = need + MARGIN;
    let free = fs4::available_space(existing(dir)).map_err(|e| e.to_string())?;
    if free < room {
        return Err(format!(
            "空き容量が足りません（必要な容量：{} MB）",
            room.div_ceil(1 << 20)
        ));
    }
    Ok(())
}

/// a をダウンロードして to に置く。cancel が立ったらやめる。読んだところまでは残し、次は続きから読む。
pub fn download(
    a: &Asset,
    to: &Path,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(Progress),
) -> Result<(), String> {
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
        // 大きいので全体の長さは区切らず、止まったときに cancel を見に戻れるよう、読むごとに区切る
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
        progress(Progress {
            file: a.name,
            done: have,
            total: a.size,
        });
        loop {
            if cancel.load(Ordering::Relaxed) {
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
