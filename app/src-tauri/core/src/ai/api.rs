use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde::Serialize;

use crate::Core;
use crate::ai::{content, decisions, embed, search, suggest};
use crate::library::StoredItem;
use crate::session::{root_of, with_session};
use crate::settings;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoTag {
    enabled: bool,
    installed: bool,
    downloading: bool,
    /// これからダウンロードする大きさ
    need: u64,
    /// AI が使える GPU。空なら CPU で動かす。入れる前は None
    gpus: Option<Vec<String>>,
    suggest: settings::TagSuggest,
    search: bool,
}

pub fn auto_tag(core: &Core) -> Result<AutoTag, String> {
    {
        let installed = embed::installed();
        let gpus = installed
            .then(embed::gpus)
            .transpose()
            .inspect_err(|e| log::warn!("GPU を調べられない: {e}"))
            .ok()
            .flatten();
        Ok(AutoTag {
            enabled: settings::auto_tag(core)?,
            installed,
            downloading: embed::install::downloading(),
            need: embed::install::need(),
            gpus,
            suggest: settings::tag_suggest(core)?,
            search: settings::content_search(core)?,
        })
    }
}

#[derive(Clone, Serialize)]
struct DownloadProgress<'a> {
    file: &'a str,
    done: u64,
    total: u64,
}

/// 有効にするときは、なければモデルをダウンロードし終えてから、いまのライブラリのベクトルを作り始める。
pub fn set_auto_tag(core: &Core, on: bool) -> Result<(), String> {
    {
        if !on {
            settings::set_auto_tag(core, false)?;
            content::stop(core);
            embed::shutdown();
            return Ok(());
        }
        if !embed::installed() {
            embed::install::install(&mut |p| {
                core.emit(
                    patchouli_proto::event::AI_CHANGED,
                    DownloadProgress {
                        file: p.file,
                        done: p.done,
                        total: p.total,
                    },
                );
            })?;
        }
        settings::set_auto_tag(core, true)?;
        collect_current(core);
        Ok(())
    }
}

/// 開いているライブラリの全項目で、変わったもののベクトルを作り直す。自動分類が無効なら何もしない。
pub fn collect_current(core: &Core) {
    if !settings::auto_tag(core).unwrap_or(false) {
        return;
    }
    let open = with_session(core.current(), |s| {
        Ok((
            Arc::clone(&s.plugins),
            s.lib.snapshot()?.items,
            s.thumbs.clone(),
        ))
    });
    if let Ok((plugins, items, thumbs)) = open {
        content::collect(core, &plugins, &items, &thumbs);
    }
}

pub fn cancel_auto_tag_download() {
    embed::install::cancel();
}

/// コアの窓に見せる AI の様子。
pub fn status(core: &Core) -> Result<AutoTag, String> {
    auto_tag(core)
}

/// p の enabled・suggest・search のうち、渡したものを変える。enabled を有効にするときは、モデルがあるときだけ。
pub fn set(core: &Core, p: &serde_json::Value) -> Result<(), String> {
    if let Some(on) = p.get("enabled").and_then(serde_json::Value::as_bool) {
        if on && !embed::installed() {
            return Err("先にモデルをダウンロードしてください".into());
        }
        let whole = core.whole();
        set_auto_tag(&whole, on)?;
        if on {
            for at in core.libraries() {
                collect_current(&at);
            }
        }
    }
    if let Some(v) = p.get("suggest") {
        let mode = serde_json::from_value(v.clone()).map_err(|e| e.to_string())?;
        settings::set_tag_suggest(core, mode)?;
        for at in core.libraries() {
            refresh_suggestions(&at, false);
        }
    }
    if let Some(on) = p.get("search").and_then(serde_json::Value::as_bool) {
        settings::set_content_search(core, on)?;
    }
    Ok(())
}

/// モデルを裏でダウンロードする。進み具合は ai.changed で知らせる。
pub fn download(core: &Core) -> Result<(), String> {
    if embed::installed() || embed::install::downloading() {
        return Ok(());
    }
    let core = core.whole();
    std::thread::spawn(move || {
        let r = embed::install::install(&mut |p| {
            core.emit(
                patchouli_proto::event::AI_CHANGED,
                DownloadProgress {
                    file: p.file,
                    done: p.done,
                    total: p.total,
                },
            );
        });
        if let Err(e) = r {
            log::warn!("AI のモデルをダウンロードできない: {e}");
        }
        core.emit(patchouli_proto::event::AI_CHANGED, serde_json::Value::Null);
    });
    Ok(())
}

pub fn cancel_download() {
    embed::install::cancel();
}

/// lib のライブラリのベクトルを作り直す。
pub fn rebuild(core: &Core, lib: &str) -> Result<(), String> {
    let at = core
        .opened(lib)
        .ok_or_else(|| format!("ID「{lib}」のライブラリは開かれていません"))?;
    collect_current(&at);
    Ok(())
}

pub fn set_tag_suggest(core: &Core, mode: settings::TagSuggest) -> Result<(), String> {
    {
        settings::set_tag_suggest(core, mode)?;
        refresh_suggestions(core, false);
        Ok(())
    }
}

pub fn set_content_search(core: &Core, on: bool) -> Result<(), String> {
    settings::set_content_search(core, on)
}

/// 内容での検索に入ったときに呼ぶ。AI の子プロセスが起動し終えるまで待つ。
pub fn prepare_content_search(core: &Core) -> Result<(), String> {
    {
        if !settings::auto_tag(core)? {
            return Err("AI 機能が無効になっています".into());
        }
        if !settings::content_search(core)? {
            return Err("AI 検索が無効になっています".into());
        }
        embed::warm()
    }
}

pub fn search_content(core: &Core, query: String) -> Result<Vec<search::Hit>, String> {
    let cur = core.current();
    let thumbs = with_session(cur, |s| Ok(s.thumbs.clone()))?;
    search::search(&thumbs, &query)
}

/// 項目に内容が近い項目。AI 検索を使わない設定のときは空にする。
pub fn near_items(core: &Core, id: String) -> Result<Vec<search::Hit>, String> {
    if !settings::auto_tag(core)? || !settings::content_search(core)? {
        return Ok(Vec::new());
    }
    let cur = core.current();
    let thumbs = with_session(cur, |s| Ok(s.thumbs.clone()))?;
    search::near(&thumbs, &id)
}

#[derive(Clone, Serialize)]
struct Suggestions {
    /// 画面で、選択済みの候補をそのまま付ける
    apply: bool,
    items: HashMap<String, suggest::Suggestion>,
}

/// いまのライブラリのタグ候補を作り直し、できたら画面に渡す。
/// all でなければ、前に作ったときから変わった項目だけを読み直す。
pub fn refresh_suggestions(core: &Core, all: bool) {
    if !settings::auto_tag(core).unwrap_or(false) || !embed::installed() {
        return;
    }
    let off = |core: &Core| {
        core.emit(
            patchouli_proto::event::LIBRARY_CHANGED,
            serde_json::json!({ "suggestions": Suggestions {
                apply: false,
                items: HashMap::new(),
            } }),
        );
    };
    if settings::tag_suggest(core).unwrap_or_default() == settings::TagSuggest::Off {
        off(core);
        return;
    }
    let cur = core.current();
    let Ok((root, thumbs, cache)) = with_session(cur, |s| {
        Ok((s.lib.root().to_owned(), s.thumbs.clone(), s.lib.cache()))
    }) else {
        return;
    };
    let read = || -> Result<_, String> {
        let (generation, changed) = match suggest::built(&root).filter(|_| !all) {
            Some(g) => cache.changed_since(g),
            None => (cache.generation(), None),
        };
        let source = match changed {
            Some(ids) => {
                let items: Vec<StoredItem> = cache
                    .rows_by_id(&ids)?
                    .into_iter()
                    .map(|r| r.item)
                    .collect();
                let found: HashSet<&str> = items.iter().map(|it| it.id.as_str()).collect();
                let removed = ids
                    .iter()
                    .filter(|id| !found.contains(id.as_str()))
                    .cloned()
                    .collect();
                suggest::Source::Changed { items, removed }
            }
            None => suggest::Source::All(cache.rows()?.into_values().map(|r| r.item).collect()),
        };
        // 項目より先に読むと、その間にできたフォルダが抜ける
        let tops = crate::ops::Refs::new(&cache.folders()?).tops();
        Ok((generation, source, tops))
    };
    let Ok((generation, source, tops)) = read() else {
        return;
    };
    let at = core.clone();
    // 作っている間に設定が変わることがあるので、渡すときに読み直す
    suggest::refresh(core, &root, &thumbs, source, tops, generation, move |s| {
        match settings::tag_suggest(&at).unwrap_or_default() {
            settings::TagSuggest::Off => off(&at),
            mode => {
                at.emit(
                    patchouli_proto::event::LIBRARY_CHANGED,
                    serde_json::json!({ "suggestions": Suggestions {
                        apply: mode == settings::TagSuggest::Auto,
                        items: s,
                    } }),
                );
            }
        }
    });
}

/// 分類の確認で承認した item の判断を残す。chosen は付けたタグ、rejected は外した候補。
pub fn record_tags(
    core: &Core,
    item: String,
    chosen: Vec<String>,
    rejected: Vec<String>,
) -> Result<(), String> {
    {
        decisions::record(
            &root_of(core.current())?,
            &settings::device(core)?,
            &item,
            &chosen,
            &rejected,
        )?;
        refresh_suggestions(core, false);
        Ok(())
    }
}

pub fn undo_tags(core: &Core, item: String) -> Result<(), String> {
    {
        decisions::undo(&root_of(core.current())?, &settings::device(core)?, &item)?;
        refresh_suggestions(core, false);
        Ok(())
    }
}

/// core のライブラリで、id のタグを付ける欄に出す候補。
pub fn suggest_tags(core: &Core, id: &str) -> Vec<String> {
    root_of(core.current()).map_or_else(|_| Vec::new(), |root| suggest::suggest_tags(&root, id))
}
