//! 項目の書き出し。1 件はそのままファイルに、2 件以上は ZIP にまとめる。秘匿ライブラリの項目は復号して書き出す。
//! ノートは設定に応じて、リンクしている項目を「名前_assets」フォルダに入れ、本文のリンク先をそこへの相対パスにする。

use std::collections::{HashMap, HashSet};
use std::fmt::Display;
use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use super::{Library, name_of, numbered, text};
use crate::Core;
use crate::session::with;
use crate::settings::{self, AppSettings};
use crate::store;

struct Src {
    id: String,
    path: PathBuf,
    /// ノートの全文。素材は None
    text: Option<String>,
    /// ノートと一緒に書き出す、リンク先の項目
    deps: Vec<Src>,
}

enum Body<'a> {
    Text(String),
    File(&'a Path),
}

/// 選んだ項目を書き出し、書き出した場所を返す。保存先を選ぶのをやめたら None。
pub fn export_items(core: &Core, ids: &[String]) -> Result<Option<PathBuf>, String> {
    let s = settings::app_settings(core)?;
    let srcs = with(core.current(), |l| {
        ids.iter()
            .map(|id| src_of(l, id, Some(&s)))
            .collect::<Result<Vec<_>, _>>()
    })?;
    match srcs.as_slice() {
        [] => Err("項目が選択されていません".into()),
        [one] => export_one(core, one),
        all => export_zip(core, all),
    }
}

/// deps を渡したときだけ、ノートのリンク先を設定に沿って集める。
fn src_of(l: &Library, id: &str, deps: Option<&AppSettings>) -> Result<Src, String> {
    let (path, _, note) = l.file(id)?;
    let path = path.to_owned();
    let text = if note { Some(read_text(&path)?) } else { None };
    let deps = match (&text, deps) {
        (Some(t), Some(s)) => text::links_of(t)
            .into_iter()
            .filter(|x| x != id)
            .filter(|x| {
                l.file(x).is_ok_and(|(_, _, n)| {
                    if n {
                        s.export_linked_notes
                    } else {
                        s.export_note_assets
                    }
                })
            })
            .map(|x| src_of(l, &x, None))
            .collect::<Result<_, _>>()?,
        _ => Vec::new(),
    };
    Ok(Src {
        id: id.to_owned(),
        path,
        text,
        deps,
    })
}

fn read_text(p: &Path) -> Result<String, String> {
    store::read_to_string(p).map_err(|e| format!("「{}」の読み込みに失敗しました：{e}", name_of(p)))
}

fn export_one(core: &Core, src: &Src) -> Result<Option<PathBuf>, String> {
    let Some(to) = core.host().save_file(&name_of(&src.path)) else {
        return Ok(None);
    };
    if same(&src.path, &to) {
        return Err("書き出し先が元のファイルと同じです".into());
    }
    let dir = to.parent().ok_or("書き出し先のフォルダを取得できません")?;
    let file = name_of(&to);
    let folder = assets_dir(split(&file).0);
    for (rel, body) in bundle(src, &file, &folder) {
        let path = rel.iter().fold(dir.to_owned(), |p, x| p.join(x));
        let fail =
            |e: &dyn Display| format!("「{}」への書き出しに失敗しました：{e}", path.display());
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| fail(&e))?;
        }
        match body {
            Body::Text(t) => std::fs::write(&path, t),
            // 元のファイルに書き出すと、読む前に中身を消してしまう
            Body::File(from) if same(from, &path) => Ok(()),
            Body::File(from) if store::is_dir(from) => store::copy_dir(from, &path),
            Body::File(from) => File::create(&path).and_then(|mut f| copy_to(from, &mut f)),
        }
        .map_err(|e| fail(&e))?;
    }
    Ok(Some(to))
}

fn export_zip(core: &Core, srcs: &[Src]) -> Result<Option<PathBuf>, String> {
    let first = name_of(&srcs[0].path);
    let Some(to) = core.host().save_file(&format!("{}.zip", split(&first).0)) else {
        return Ok(None);
    };
    if srcs
        .iter()
        .flat_map(|s| std::iter::once(s).chain(&s.deps))
        .any(|s| same(&s.path, &to))
    {
        return Err("書き出し先が元のファイルと同じです".into());
    }
    let fail = |e: &dyn Display| format!("「{}」への書き出しに失敗しました：{e}", to.display());
    let file = File::create(&to).map_err(|e| fail(&e))?;
    let done = write_zip(BufWriter::new(file), srcs);
    if let Err(e) = &done {
        let _ = std::fs::remove_file(&to);
        return Err(fail(e));
    }
    Ok(Some(to))
}

fn write_zip(out: BufWriter<File>, srcs: &[Src]) -> Result<(), String> {
    let mut zip = ZipWriter::new(out);
    let mut taken = HashSet::new();
    for src in srcs {
        let name = unique(&name_of(&src.path), !src.deps.is_empty(), &mut taken);
        for (rel, body) in bundle(src, &name, &assets_dir(split(&name).0)) {
            let entry = rel.join("/");
            let at = |e: &dyn Display| format!("{entry}: {e}");
            match body {
                Body::Text(t) => {
                    let o = SimpleFileOptions::default()
                        .compression_method(CompressionMethod::Deflated);
                    zip.start_file(&entry, o).map_err(|e| at(&e))?;
                    zip.write_all(t.as_bytes()).map_err(|e| at(&e))?;
                }
                Body::File(p) if store::is_dir(p) => {
                    for f in crate::library::folder::files(p) {
                        let inner = format!("{entry}/{}", f.path);
                        let at = |e: &dyn Display| format!("{inner}: {e}");
                        zip.start_file(&inner, stored(f.size)).map_err(|e| at(&e))?;
                        copy_to(&p.join(&f.path), &mut zip).map_err(|e| at(&e))?;
                    }
                }
                Body::File(p) => {
                    let len = store::metadata(p).map_err(|e| at(&e))?.len();
                    zip.start_file(&entry, stored(len)).map_err(|e| at(&e))?;
                    copy_to(p, &mut zip).map_err(|e| at(&e))?;
                }
            }
        }
    }
    zip.finish()
        .map_err(|e| e.to_string())?
        .flush()
        .map_err(|e| e.to_string())
}

/// 素材の多くはすでに圧縮した形式のため、圧縮し直さずに入れる
fn stored(len: u64) -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .large_file(len >= u64::from(u32::MAX))
}

fn copy_to(from: &Path, out: &mut impl Write) -> io::Result<()> {
    io::copy(&mut store::open(from)?, out).map(drop)
}

/// 書き出す項目と、書き出し先の中での場所。ノートは、まとめて書き出す項目へのリンクを相対パスにする。
fn bundle<'a>(src: &'a Src, file: &str, folder: &str) -> Vec<(Vec<String>, Body<'a>)> {
    let mut at: HashMap<&str, Vec<String>> =
        HashMap::from([(src.id.as_str(), vec![file.to_owned()])]);
    let mut taken = HashSet::new();
    for d in &src.deps {
        let name = unique(&name_of(&d.path), false, &mut taken);
        at.insert(&d.id, vec![folder.to_owned(), name]);
    }
    let body = |s: &'a Src| match &s.text {
        Some(t) => {
            let from = &at[s.id.as_str()];
            Body::Text(text::relink(t, |id| {
                at.get(id).map(|to| dest(&relative(from, to)))
            }))
        }
        None => Body::File(&s.path),
    };
    std::iter::once(src)
        .chain(&src.deps)
        .map(|s| (at[s.id.as_str()].clone(), body(s)))
        .collect()
}

fn assets_dir(stem: &str) -> String {
    format!("{stem}_assets")
}

fn split(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    }
}

/// 同じ場所で名前が重なったら「名前 2」にする。folder なら「名前_assets」も空いている名前にする。
/// Windows に合わせて、大文字と小文字は区別しない。
fn unique(name: &str, folder: bool, taken: &mut HashSet<String>) -> String {
    let (stem, ext) = split(name);
    let names = |c: &str| {
        let mut v = vec![format!("{c}{ext}").to_lowercase()];
        if folder {
            v.push(assets_dir(c).to_lowercase());
        }
        v
    };
    let pick = numbered(stem, |c| names(c).iter().any(|n| taken.contains(n)));
    taken.extend(names(&pick));
    format!("{pick}{ext}")
}

/// from のファイルから見た to の場所。
fn relative(from: &[String], to: &[String]) -> String {
    let dir = &from[..from.len() - 1];
    let same = dir.iter().zip(to).take_while(|(a, b)| a == b).count();
    let mut parts = vec![".."; dir.len() - same];
    parts.extend(to[same..].iter().map(String::as_str));
    parts.join("/")
}

/// 空白や括弧を含むリンク先は、Markdown で 1 つのリンク先として読まれるよう <> で囲む。
fn dest(p: &str) -> String {
    if p.contains(|c: char| c.is_whitespace() || c == '(' || c == ')') {
        format!("<{p}>")
    } else {
        p.to_owned()
    }
}

fn same(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}
