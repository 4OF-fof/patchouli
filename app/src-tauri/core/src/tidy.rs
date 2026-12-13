use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::Core;
use crate::session::{cache_dir, root_of};
use crate::store;

pub fn cache_usage(core: &Core) -> Result<Usage, String> {
    let root = root_of(core.current())?;
    Ok(usage(&cache_dir(core, &root), &root))
}

/// core のライブラリのキャッシュを消す。消すあいだは閉じ、消し終えたら開き直す。core は 1 つのライブラリに絞ったもの。
pub fn clear_cache(core: &Core, kind: Kind) -> Result<(), String> {
    let id = core
        .library_id()
        .ok_or("ライブラリが指定されていません")?
        .to_owned();
    let root = root_of(core.current())?;
    let whole = core.whole();
    crate::library::api::close_library(&whole, &id)?;
    let cleared = clear(&cache_dir(core, &root), &root, kind);
    crate::library::api::open_library(&whole, &id)?;
    cleared
}

/// サムネイルを消して作り直す。
pub fn clear_thumbs(core: &Core) -> Result<(), String> {
    clear_cache(core, Kind::Thumbs)
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Library,
    Thumbs,
    All,
}

#[derive(Debug, Clone, Serialize)]
pub struct Usage {
    pub library: u64,
    pub thumbs: u64,
}

fn size_of(path: &Path) -> u64 {
    let Ok(m) = store::symlink_metadata(path) else {
        return 0;
    };
    if !m.is_dir() {
        return m.len();
    }
    store::read_dir(path).map_or(0, |rd| rd.iter().map(|e| size_of(&e.path)).sum())
}

fn library_files(cache: &Path, root: &Path) -> Vec<PathBuf> {
    let main = crate::library::cache::path_for(cache, root);
    let (Some(dir), Some(stem)) = (main.parent(), main.file_stem().and_then(|s| s.to_str())) else {
        return Vec::new();
    };
    let Ok(rd) = store::read_dir(dir) else {
        return Vec::new();
    };
    rd.into_iter()
        .filter(|e| e.name.to_str().is_some_and(|n| n.starts_with(stem)))
        .map(|e| e.path)
        .collect()
}

pub fn usage(cache: &Path, root: &Path) -> Usage {
    Usage {
        library: library_files(cache, root).iter().map(|p| size_of(p)).sum(),
        thumbs: size_of(&crate::thumb::dir_for(cache, root))
            + size_of(&crate::archive::dir_for(cache, root)),
    }
}

fn remove(p: &Path) -> Result<(), String> {
    let r = if store::is_dir(p) {
        store::remove_dir_all(p)
    } else {
        store::remove_file(p)
    };
    match r {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{}: {e}", p.display())),
    }
}

pub fn clear(cache: &Path, root: &Path, kind: Kind) -> Result<(), String> {
    if matches!(kind, Kind::Thumbs | Kind::All) {
        let removed = remove(&crate::thumb::dir_for(cache, root));
        crate::ai::vectors::changed();
        removed?;
        remove(&crate::archive::dir_for(cache, root))?;
    }
    if matches!(kind, Kind::Library | Kind::All) {
        for p in library_files(cache, root) {
            remove(&p)?;
        }
    }
    Ok(())
}
