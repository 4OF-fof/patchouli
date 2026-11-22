//! ノートの本文の 3-way マージと、画面に送る変更の範囲。行ごとに合わせる。

use std::path::Path;

use serde::Serialize;
use similar::{Algorithm, DiffOp, capture_diff_slices};

use super::{ItemPatch, Library, Place, StoredItem, read_note, save_note};

/// 本文を書き換えるもの。
#[derive(Clone, Copy)]
pub enum Writer<'a> {
    /// 本体の画面。重なったら画面の変更を残し、アプリの外の本文は競合したコピーに残す。
    Screen,
    /// プラグインのフックとメニュー。重なったら書き換えない。
    Plugin(&'a str),
    /// CLI・拡張機能など。最後に読んだ本文を持たないので、そのまま書く。
    Outside,
}

/// プラグインが書き換えた本文。画面の保存と重なったら、この書き換えを取り消す。
pub(super) struct PluginWrite {
    plugin: String,
    before: String,
    after: String,
}

#[derive(Serialize)]
pub struct Synced {
    /// ファイルにある本文。
    body: String,
    /// 送った本文を body にする書き換え。
    changes: Vec<Edit>,
    /// アプリの外の本文を残したノート。
    pub copy: Option<StoredItem>,
    /// 書き換えを取り消したプラグイン。
    dropped: Option<String>,
    item: Option<StoredItem>,
    /// ファイルを書き換えたか。
    #[serde(skip)]
    pub written: bool,
}

/// 改行を LF にそろえる。画面の編集欄も LF で持つ。
fn lf(s: &str) -> String {
    s.replace("\r\n", "\n")
}

/// ファイルにあるノートの本文。
pub fn file_body(path: &Path) -> Result<String, String> {
    Ok(lf(&read_note(path)?.body.unwrap_or_default()))
}

impl Library {
    /// 最後に読んだ本文 base から body への変更を、ファイルの本文に合わせて書く。
    pub fn sync_note(
        &mut self,
        id: &str,
        base: Option<&str>,
        body: &str,
        by: Writer,
    ) -> Result<Synced, String> {
        let e = self.entry(id)?;
        if !e.note {
            return Err("ノートではありません".into());
        }
        let path = e.path.clone();
        let body = lf(body);
        // 先頭の空行はファイルに残らないので、外して合わせてから戻す
        let ours = body.trim_start_matches('\n');
        let lead = &body[..body.len() - ours.len()];
        let now = file_body(&path)?;
        let mut copy = None;
        let mut dropped = None;
        let merged = match base.map(lf) {
            None => ours.to_owned(),
            Some(b) => {
                let b = b.trim_start_matches('\n');
                let m = merge3(b, ours, &now);
                match by {
                    _ if !m.conflict => m.text,
                    Writer::Plugin(_) => {
                        let name = self.stored(id)?.map(|it| it.name).unwrap_or_default();
                        return Err(format!(
                            "「{name}」の本文が編集中の内容と重なったため、変更を破棄しました"
                        ));
                    }
                    Writer::Screen | Writer::Outside => {
                        match self.plugin_writes.get(id).filter(|w| w.after == now) {
                            Some(w) => {
                                let m = merge3(b, ours, &w.before);
                                dropped = Some(w.plugin.clone());
                                copy = m.conflict.then(|| w.before.clone());
                                m.text
                            }
                            None => {
                                copy = Some(now.clone());
                                m.text
                            }
                        }
                    }
                }
            }
        };
        let written = merged != now;
        let item = if !written {
            self.stored(id)?
        } else {
            let patch = ItemPatch {
                body: Some(merged.clone()),
                ..ItemPatch::default()
            };
            save_note(&path, id, &patch)?;
            if let Some(e) = self.entries.get_mut(id) {
                e.saved = true;
            }
            self.refresh(id)
        };
        match by {
            Writer::Plugin(plugin) if written => {
                let w = PluginWrite {
                    plugin: plugin.to_owned(),
                    before: now,
                    after: file_body(&path)?,
                };
                self.plugin_writes.insert(id.to_owned(), w);
            }
            Writer::Plugin(_) => {}
            Writer::Screen | Writer::Outside => {
                self.plugin_writes.remove(id);
            }
        }
        let copy = match copy {
            Some(text) => Some(self.conflict_copy(id, text)?),
            None => None,
        };
        let text = format!("{lead}{merged}");
        Ok(Synced {
            written,
            changes: edits(&body, &text),
            body: text,
            copy,
            dropped,
            item,
        })
    }

    /// 重なったアプリの外の本文を、同じ場所の「{名前}（競合したコピー）」に書く。
    fn conflict_copy(&mut self, id: &str, body: String) -> Result<StoredItem, String> {
        let it = self
            .stored(id)?
            .ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))?;
        let place = Place {
            project: it.project,
            group: it.group,
        };
        let copy = self.create_note(&format!("{}（競合したコピー）", it.name), &place)?;
        let patch = ItemPatch {
            body: Some(body),
            ..ItemPatch::default()
        };
        save_note(&copy.file, &copy.id, &patch)?;
        Ok(self.refresh(&copy.id).unwrap_or(copy))
    }
}

/// 改行を行に含めて分ける。
fn lines(s: &str) -> Vec<&str> {
    s.split_inclusive('\n').collect()
}

/// base の行ごとの、other で同じ行の番号。
fn matches(base: &[&str], other: &[&str]) -> Vec<Option<usize>> {
    let mut out = vec![None; base.len()];
    for op in capture_diff_slices(Algorithm::Myers, base, other) {
        if let DiffOp::Equal {
            old_index,
            new_index,
            len,
        } = op
        {
            for k in 0..len {
                out[old_index + k] = Some(new_index + k);
            }
        }
    }
    out
}

pub struct Merged {
    pub text: String,
    /// 両方が同じところを違うように変えていた。そこは ours を残している。
    pub conflict: bool,
}

/// base から ours と theirs への変更を合わせる。
pub fn merge3(base: &str, ours: &str, theirs: &str) -> Merged {
    let clean = |text: &str| Merged {
        text: text.to_owned(),
        conflict: false,
    };
    if ours == theirs || base == theirs {
        return clean(ours);
    }
    if base == ours {
        return clean(theirs);
    }
    let (o, a, b) = (lines(base), lines(ours), lines(theirs));
    let (ma, mb) = (matches(&o, &a), matches(&o, &b));
    let mut text = String::with_capacity(ours.len().max(theirs.len()));
    let mut conflict = false;
    let (mut i, mut ia, mut ib) = (0, 0, 0);
    loop {
        if i < o.len() && ma[i] == Some(ia) && mb[i] == Some(ib) {
            text.push_str(o[i]);
            (i, ia, ib) = (i + 1, ia + 1, ib + 1);
            continue;
        }
        // 次に両方が base のまま残している行までを、ひとかたまりで合わせる
        let next = (i..o.len()).find_map(|k| Some((k, ma[k]?, mb[k]?)));
        let (ek, ea, eb) = next.unwrap_or((o.len(), a.len(), b.len()));
        let (co, ca, cb) = (&o[i..ek], &a[ia..ea], &b[ib..eb]);
        let take = if co == ca {
            cb
        } else if co == cb || ca == cb {
            ca
        } else {
            conflict = true;
            ca
        };
        for l in take {
            text.push_str(l);
        }
        if next.is_none() {
            break;
        }
        (i, ia, ib) = (ek, ea, eb);
    }
    Merged { text, conflict }
}

/// 画面の本文を書き換える範囲。位置は UTF-16 で、書き換える前の本文のもの。
#[derive(Debug, Serialize)]
pub struct Edit {
    from: usize,
    to: usize,
    insert: String,
}

/// from を to にする、行ごとの書き換え。前から順に、重ならず並ぶ。
pub fn edits(from: &str, to: &str) -> Vec<Edit> {
    if from == to {
        return Vec::new();
    }
    let (a, b) = (lines(from), lines(to));
    let u16_len = |ls: &[&str]| ls.iter().map(|l| l.encode_utf16().count()).sum::<usize>();
    let mut out = Vec::new();
    for op in capture_diff_slices(Algorithm::Myers, &a, &b) {
        let (oi, ol, ni, nl) = match op {
            DiffOp::Equal { .. } => continue,
            DiffOp::Delete {
                old_index,
                old_len,
                new_index,
            } => (old_index, old_len, new_index, 0),
            DiffOp::Insert {
                old_index,
                new_index,
                new_len,
            } => (old_index, 0, new_index, new_len),
            DiffOp::Replace {
                old_index,
                old_len,
                new_index,
                new_len,
            } => (old_index, old_len, new_index, new_len),
        };
        let at = u16_len(&a[..oi]);
        out.push(Edit {
            from: at,
            to: at + u16_len(&a[oi..oi + ol]),
            insert: b[ni..ni + nl].concat(),
        });
    }
    out
}
