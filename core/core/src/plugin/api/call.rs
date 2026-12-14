use std::collections::HashMap;

use serde::Serialize;

use crate::Core;
use crate::library::cache::ItemFilter;
use crate::library::shortcut;
use crate::plugin::api::Target;
use crate::plugin::{self, Part, Reads, ViewOut, inspect};
use crate::session::with_session;
use crate::thumb;

pub fn item_view(core: &Core, id: String) -> Result<Option<ViewOut>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    if t.plugins.by_link(&t.ext, Part::View) {
        return Ok(shortcut::url_of(&t.path).map(|url| ViewOut::Link { url }));
    }
    let media = with_session(cur, |s| s.lib.thumb_info(&id))?.and_then(|i| i.media);
    Ok(t.plugins.view(&t.ext, media))
}

#[derive(Serialize)]
pub struct Details {
    size: u64,
    rows: Vec<plugin::Row>,
    /// ショートカットが指す URL。
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

/// プラグインの details の行。写しにあればそれを使う。
/// ショートカットの行は、URL を受け持つ link のプラグインの link-details か、本体がページの OGP から作り、開くたびに裏で取り直す。
pub fn item_details(core: &Core, id: String) -> Result<Details, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let m = crate::store::metadata(&t.path).map_err(|e| format!("{}: {e}", t.path.display()))?;
    let size = if m.is_dir() {
        crate::library::folder::stamp(&t.path).1
    } else {
        m.len()
    };
    let url = t
        .plugins
        .by_link(&t.ext, Part::Details)
        .then(|| shortcut::url_of(&t.path))
        .flatten();
    let (cache, it) = with_session(cur, |s| {
        let it = s.lib.stored(&id)?.map(inspect::Subject::of);
        Ok((s.lib.cache(), it))
    })?;
    let rows = it.map_or_else(
        || Ok(Vec::new()),
        |it| t.runner(|r| inspect::details_rows(core, r, &cache, &it)),
    );
    Ok(Details {
        size,
        rows: rows.unwrap_or_else(|e| {
            log::warn!("詳細を足せない: {}: {e}", t.path.display());
            Vec::new()
        }),
        url,
    })
}

pub fn item_decoded(core: &Core, id: String) -> Result<Vec<u8>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let keep = t
        .plugins
        .keeps_decoded(&t.ext)
        .and_then(|(plugin, format)| {
            let dir = thumb::decoded_dir(&t.thumbs, plugin, format);
            thumb::path_for(&dir, &t.id, &t.path, &Reads::new())
        });
    if let Some(png) = keep.as_ref().and_then(|p| crate::store::read(p).ok()) {
        return Ok(png);
    }
    let png = t.run(|r, ext, path| r.decode(ext, path))?;
    if let Some(out) = keep {
        thumb::keep(&out, &png);
    }
    Ok(png)
}

/// 素材の詳細欄に足す、プラグインの inspect の節。
pub fn item_inspections(core: &Core, id: String) -> Result<Vec<inspect::Section>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let (cache, it) = with_session(cur, |s| {
        let it = s.lib.stored(&id)?.map(inspect::Subject::of);
        Ok((s.lib.cache(), it))
    })?;
    let it = it.ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))?;
    t.runner(|r| inspect::sections(r, &cache, &it))
}

/// 素材の ID ごとの、プラグインの details と inspect が詳細欄の行に付けた絞り込みの値。
pub fn item_filters(core: &Core) -> Result<HashMap<String, Vec<ItemFilter>>, String> {
    with_session(core.current(), |s| Ok(s.lib.cache()))?.item_filters(None)
}
