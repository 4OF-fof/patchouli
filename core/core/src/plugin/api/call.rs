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
    id: String,
    size: u64,
    rows: Vec<plugin::Row>,
    /// ショートカットが指す URL。
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

/// ファイルの大きさとプラグインの details の行を、ids の順に返す。行は写しにあればそれを使い、ノートには付けない。
/// ショートカットの行は、URL を受け持つ link のプラグインの link-details か、本体がページの OGP から作る。
/// 1 件だけのときは開くたびに裏で取り直し、まとめて取るときは写しにあるものだけを返す。
pub fn item_details(core: &Core, ids: Vec<String>) -> Result<Vec<Details>, String> {
    let fetch = ids.len() == 1;
    ids.into_iter().map(|id| details(core, id, fetch)).collect()
}

fn details(core: &Core, id: String, fetch: bool) -> Result<Details, String> {
    let cur = core.current();
    let (path, note) = with_session(cur, |s| {
        let (path, _, note) = s.lib.file(&id)?;
        Ok((path.to_owned(), note))
    })?;
    let m = crate::store::metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let size = if m.is_dir() {
        crate::library::folder::stamp(&path).1
    } else {
        m.len()
    };
    if note {
        return Ok(Details {
            id,
            size,
            rows: Vec::new(),
            url: None,
        });
    }
    let t = Target::of(cur, &id)?;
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
        |it| t.runner(|r| inspect::details_rows(core, r, &cache, &it, fetch)),
    );
    Ok(Details {
        id,
        size,
        rows: rows.unwrap_or_else(|e| {
            log::warn!("詳細を足せない: {}: {e}", t.path.display());
            Vec::new()
        }),
        url,
    })
}

/// アプリが表示できる PNG にした素材。view のあるプラグインがなければ、画像は本体と OS の機能で読む。
pub fn item_decoded(core: &Core, id: String) -> Result<Vec<u8>, String> {
    let cur = core.current();
    let t = Target::of(cur, &id)?;
    let Some((plugin, format)) = t.plugins.keeps_decoded(&t.ext) else {
        // 動画のような大きなファイルを丸ごと読まないよう、先に画像かを確かめる
        crate::library::image_size(&t.path).ok_or("画像として読み取れません")?;
        return thumb::shrink(&t.path, u32::MAX);
    };
    let dir = thumb::decoded_dir(&t.thumbs, plugin, format);
    let keep = thumb::path_for(&dir, &t.id, &t.path, &Reads::new());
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
