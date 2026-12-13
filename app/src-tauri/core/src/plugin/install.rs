use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::{MANIFEST, Manifest, PluginStatus, files, icons};

/// id に使えるのは、英小文字・数字と「. _ -」だけ。
pub fn check_id(id: &str) -> Result<(), String> {
    if super::rules().id_ok(id) {
        Ok(())
    } else {
        Err(format!("プラグイン ID「{id}」の形式が正しくありません"))
    }
}

/// 広げて、まだ置いていないもの。捨てると広げたものも消える。
pub struct Staged {
    pub manifest: Manifest,
    pub hash: String,
    work: Work,
}

/// 広げる場所。捨てると中身ごと消す。
struct Work(PathBuf);

impl Drop for Work {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

impl Staged {
    /// 入れる前に見せるもの。icons の合わない SVG は、入れたあとに読み込むときにログに出す。
    pub fn preview(&self) -> PluginStatus {
        let mut s = super::idle(&self.manifest, false, true, None, Vec::new());
        let root = self.work.0.join("x");
        s.icons = icons::read(&self.manifest, |rel| files::read(&root, rel)).0;
        s
    }
}

/// zip を dir の中に広げ、入れてよいものかを確かめる。
pub fn stage(zip: &Path, dir: &Path, builtin: &[String]) -> Result<Staged, String> {
    if zip.is_dir() {
        return Err(format!("{}: ZIP ファイルを選択してください", zip.display()));
    }
    let bytes = fs::read(zip).map_err(|e| format!("{}: {e}", zip.display()))?;
    let work = Work(dir.join(format!(".install-{}", uuid::Uuid::new_v4().simple())));
    fs::create_dir_all(&work.0).map_err(|e| format!("{}: {e}", work.0.display()))?;
    let hash = hash_of(&bytes);
    let root = work.0.join("x");
    unzip(&bytes, &root)?;
    if !root.join(MANIFEST).is_file() {
        return Err(format!("アーカイブの最上位に {MANIFEST} が見つかりません"));
    }
    let m = Manifest::read(&root)?;
    check_id(&m.id)?;
    if builtin.contains(&m.id) {
        return Err(format!("「{}」はコア機能と ID が重複しています", m.id));
    }
    Ok(Staged {
        manifest: m,
        hash,
        work,
    })
}

fn hash_of(bytes: &[u8]) -> String {
    let hex: String = Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("sha256:{hex}")
}

pub fn unpack(zip: &Path, out: &Path) -> Result<(), String> {
    let bytes = fs::read(zip).map_err(|e| format!("{}: {e}", zip.display()))?;
    unzip(&bytes, out).map_err(|e| format!("{}: {e}", zip.display()))?;
    if out.join(MANIFEST).is_file() {
        Ok(())
    } else {
        Err(format!(
            "{}: アーカイブの最上位に {MANIFEST} が見つかりません",
            zip.display()
        ))
    }
}

fn unzip(bytes: &[u8], out: &Path) -> Result<(), String> {
    let mut z = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    z.extract(out).map_err(|e| e.to_string())
}

/// 広げたものを dir/<id> に置く。
pub fn place(s: &Staged, dir: &Path) -> Result<(), String> {
    let root = s.work.0.join("x");
    let dest = dir.join(&s.manifest.id);
    // 新しいものを置けなかったときに戻せるよう、古いものは置き終えてから消す
    let old = dir.join(format!(".old-{}", uuid::Uuid::new_v4().simple()));
    let had = dest.exists();
    if had {
        fs::rename(&dest, &old).map_err(|e| format!("{}: {e}", dest.display()))?;
    }
    if let Err(e) = fs::rename(&root, &dest) {
        if had {
            let _ = fs::rename(&old, &dest);
        }
        return Err(format!("{}: {e}", dest.display()));
    }
    if had {
        let _ = fs::remove_dir_all(&old);
    }
    Ok(())
}
