use symphonia::core::meta::{StandardVisualKey, Visual};

use crate::patchouli::plugin::types::File;
use crate::pcm;

/// タグに入っている絵（表のジャケットを優先）。縮めるのはアプリが行い、読めなければ波形にする。絵がなければ none。
pub fn cover(f: &File) -> Result<Option<Vec<u8>>, String> {
    let mut format = pcm::reader(&f.ext, f)?;
    let mut meta = format.metadata();
    let mut all: Vec<Visual> = Vec::new();
    loop {
        if let Some(rev) = meta.current() {
            all.extend(rev.media.visuals.iter().cloned());
        }
        if meta.pop().is_none() {
            break;
        }
    }
    let front = all
        .iter()
        .position(|v| v.usage == Some(StandardVisualKey::FrontCover));
    let cover = all.into_iter().nth(front.unwrap_or(0));
    Ok(cover.map(|v| v.data.into()))
}
