use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::library::cache::Row;
use crate::library::{
    ID_KEY, NOTE_EXT, PRINT_KEY, PROJECT_TYPE, PROJECTS_DIR, STATE_DIR, TAG_INDEX, TAGS_DIR,
    TYPE_KEY, cards_dir, check_name, listed_entry, meta_path, name_of, read_json, write_json,
};
use crate::library::{folder, note};
use crate::store::{self, DirItem};

const EDGE: u64 = 8 * 1024;

/// 大きさと、先頭と末尾の一部のハッシュ。外で名前を変えた素材を見分けるのに使う。
pub fn print(path: &Path) -> Option<String> {
    let len = store::metadata(path).ok()?.len();
    let mut f = store::open(path).ok()?;
    let mut h = Sha256::new();
    let mut buf = vec![0; EDGE.min(len) as usize];
    f.read_exact(&mut buf).ok()?;
    h.update(&buf);
    if len > EDGE {
        f.seek(SeekFrom::Start(len.saturating_sub(EDGE).max(EDGE)))
            .ok()?;
        buf.clear();
        f.read_to_end(&mut buf).ok()?;
        h.update(&buf);
    }
    let hex: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
    Some(format!("{len}:{hex}"))
}

/// 直下の項目とグループの ID を並べ替えてまとめたハッシュ。外で名前を変えたグループを見分けるのに使う。
pub fn group_print(mut ids: Vec<String>) -> String {
    ids.sort();
    let mut h = Sha256::new();
    for id in &ids {
        h.update(id.as_bytes());
        h.update(b"\n");
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn child_ids(dir: &Path) -> Vec<String> {
    let l = listing(&store::read_dir(dir).unwrap_or_default());
    l.files
        .iter()
        .filter_map(|f| {
            if is_note(f) {
                let text = store::read_to_string(f).ok()?;
                let v = note::front_values(note::split(&text).front).ok()?;
                note::str_of(&v, ID_KEY)
            } else {
                id_of(&meta_path(f))
            }
        })
        .chain(l.dirs.iter().filter_map(|d| id_of(&meta_path(d))))
        .collect()
}

/// reprint を裏の 1 本のスレッドで順に行う。待っているものと同じフォルダは足さない。
pub fn queue_reprint(dirs: Vec<PathBuf>) {
    static QUEUE: Mutex<VecDeque<PathBuf>> = Mutex::new(VecDeque::new());
    static WORKING: AtomicBool = AtomicBool::new(false);
    {
        let mut q = QUEUE.lock().unwrap_or_else(PoisonError::into_inner);
        for d in dirs {
            if !q.contains(&d) {
                q.push_back(d);
            }
        }
    }
    if WORKING.swap(true, Ordering::AcqRel) {
        return;
    }
    crate::background::spawn(|| {
        loop {
            let next = QUEUE
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .pop_front();
            let Some(d) = next else {
                WORKING.store(false, Ordering::Release);
                // 空と見てから WORKING を戻すまでに入ったものは、ここで拾う
                let more = !QUEUE
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .is_empty();
                if more && !WORKING.swap(true, Ordering::AcqRel) {
                    continue;
                }
                return;
            };
            if let Err(e) = reprint(&d) {
                log::warn!("照合用の値を書けない: {e}");
            }
        }
    });
}

/// フォルダの中身を読み直して、.meta の照合用の値を書き直す。.meta のないフォルダは、次に読むときに書く。
pub fn reprint(dir: &Path) -> Result<(), String> {
    let meta = meta_path(dir);
    let Some(mut m) = read_json(&meta)? else {
        return Ok(());
    };
    let print = json!(group_print(child_ids(dir)));
    if m.get(PRINT_KEY) == Some(&print) {
        return Ok(());
    }
    m.insert(PRINT_KEY.into(), print);
    write_json(&meta, &m)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OrphanKind {
    Asset,
    Project,
    Folder,
    Group,
}

/// 本体が見つからない .meta。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Orphan {
    pub meta: PathBuf,
    pub name: String,
    /// ある場所。ライブラリからのフォルダの並びを / でつないだもの
    pub place: Option<String>,
    pub kind: OrphanKind,
    /// つなぎ直せる先。素材なら同じフォルダのタグもメモもない素材、グループなら種類のないグループ
    pub candidates: Vec<String>,
}

struct Listing {
    files: Vec<PathBuf>,
    dirs: Vec<PathBuf>,
    metas: Vec<PathBuf>,
    /// フォルダにあるものすべての名前
    names: HashSet<OsString>,
}

fn listing(entries: &[DirItem]) -> Listing {
    let mut l = Listing {
        files: vec![],
        dirs: vec![],
        metas: vec![],
        names: HashSet::new(),
    };
    for e in entries {
        let path = e.path.clone();
        l.names.insert(e.name.clone());
        let name = e.name.to_string_lossy().into_owned();
        if name.ends_with(".meta") && !name.starts_with('.') {
            l.metas.push(path);
        } else if listed_entry(e) {
            if e.is_dir() {
                l.dirs.push(path);
            } else {
                l.files.push(path);
            }
        }
    }
    l.files.sort();
    l.dirs.sort();
    l.metas.sort();
    l
}

fn owner_of(meta: &Path) -> PathBuf {
    let s = meta.as_os_str().to_string_lossy();
    PathBuf::from(s.strip_suffix(".meta").unwrap_or(&s))
}

/// .meta の持ち主があるか。まず読んだフォルダの名前から探し、ないときだけ確かめる（大文字と小文字だけ違うものなど）
fn owned(l: &Listing, meta: &Path) -> bool {
    let owner = owner_of(meta);
    owner.file_name().is_some_and(|n| l.names.contains(n)) || store::exists(&owner)
}

fn is_note(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case(NOTE_EXT))
}

fn id_of(meta: &Path) -> Option<String> {
    read_json(meta)
        .ok()??
        .get(ID_KEY)?
        .as_str()
        .map(str::to_owned)
}

/// keys のほかに何も書いていない .meta（取り込んだときや、見つけたときに書いたまま）。
fn bare(meta: &Path, keys: &[&str]) -> bool {
    match read_json(meta) {
        Ok(Some(m)) => m.keys().all(|k| keys.contains(&k.as_str())),
        Ok(None) => true,
        Err(_) => false,
    }
}

fn place_of(root: &Path, dir: &Path) -> Option<String> {
    let parts: Vec<String> = dir
        .strip_prefix(root)
        .ok()?
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// 照合用の値が同じものが、どちらにも 1 つだけあれば、.meta をその名前に変える。
/// 名前を変えたものがあれば true。
fn rename_unique(
    lost: &[(&PathBuf, String)],
    fresh: &[(&PathBuf, String)],
    problems: &mut Vec<String>,
) -> bool {
    let mut renamed = false;
    for (m, p) in lost {
        let hits: Vec<_> = fresh.iter().filter(|(_, q)| q == p).collect();
        let rivals = lost.iter().filter(|(_, q)| q == p).count();
        if let ([(to, _)], 1) = (hits.as_slice(), rivals) {
            match store::rename(m, &meta_path(to)) {
                Ok(()) => renamed = true,
                Err(e) => problems.push(format!("{}: {e}", m.display())),
            }
        }
    }
    renamed
}

/// ライブラリを読むときに、フォルダごとに .meta をつなぎ直し、持ち主のないものを集める。
pub struct Tend<'a> {
    root: &'a Path,
    known: &'a HashMap<PathBuf, Row>,
    by_id: HashMap<&'a str, &'a Row>,
    empty: String,
    pub orphans: Vec<Orphan>,
}

impl<'a> Tend<'a> {
    pub fn new(root: &'a Path, known: &'a HashMap<PathBuf, Row>) -> Tend<'a> {
        Tend {
            root,
            known,
            by_id: known.values().map(|r| (r.item.id.as_str(), r)).collect(),
            empty: group_print(vec![]),
            orphans: Vec::new(),
        }
    }

    /// dir を読んだ中身を受け取り、つなぎ直したあとの中身を返す。
    pub fn visit(
        &mut self,
        dir: &Path,
        entries: Vec<DirItem>,
        problems: &mut Vec<String>,
    ) -> Vec<DirItem> {
        let l = listing(&entries);
        if !self.relink(&l, problems) {
            self.find(dir, &l);
            return entries;
        }
        let entries = store::read_dir(dir).unwrap_or_default();
        self.find(dir, &listing(&entries));
        entries
    }

    /// ライブラリとしては読まないフォルダの中も、同じように見ておく。
    pub fn tree(&mut self, dir: &Path, problems: &mut Vec<String>) {
        let entries = self.visit(dir, store::read_dir(dir).unwrap_or_default(), problems);
        for d in listing(&entries).dirs {
            self.tree(&d, problems);
        }
    }

    /// 写しで同じ中身だったと分かる素材と、直下の ID が同じだと分かるグループが、
    /// 同じフォルダに 1 つだけあれば、.meta をその名前に変える。
    fn relink(&self, l: &Listing, problems: &mut Vec<String>) -> bool {
        let mut renamed = false;
        // 拡張フォルダは中のファイルから、グループとプロジェクトは直下の ID から照合用の値を作る
        let mut lost_dirs: Vec<(&PathBuf, String)> = Vec::new();
        let mut lost_folders: Vec<(&PathBuf, String)> = Vec::new();
        for m in l.metas.iter().filter(|m| !owned(l, m)) {
            let Some(map) = read_json(m).ok().flatten() else {
                continue;
            };
            let Some(p) = map.get(PRINT_KEY).and_then(Value::as_str) else {
                continue;
            };
            if p == self.empty {
                continue;
            }
            match folder::closed_kind(&map) {
                Some(_) => lost_folders.push((m, p.to_owned())),
                None => lost_dirs.push((m, p.to_owned())),
            }
        }
        let bare_dirs = || l.dirs.iter().filter(|d| !store::exists(&meta_path(d)));
        if !lost_dirs.is_empty() {
            let fresh: Vec<(&PathBuf, String)> = bare_dirs()
                .map(|d| (d, group_print(child_ids(d))))
                .collect();
            renamed |= rename_unique(&lost_dirs, &fresh, problems);
        }
        if !lost_folders.is_empty() {
            let fresh: Vec<(&PathBuf, String)> = bare_dirs()
                .map(|d| (d, folder::print(&folder::files(d))))
                .collect();
            renamed |= rename_unique(&lost_folders, &fresh, problems);
        }
        let lost: Vec<(&PathBuf, String)> = l
            .metas
            .iter()
            .filter(|m| !owned(l, m))
            .filter_map(|m| {
                let row = self.known.get(&owner_of(m)).or_else(|| {
                    let id = id_of(m)?;
                    self.by_id.get(id.as_str()).copied()
                })?;
                Some((m, row.item.print.clone()?))
            })
            .collect();
        if lost.is_empty() {
            return renamed;
        }
        let fresh: Vec<(&PathBuf, String)> = l
            .files
            .iter()
            .filter(|f| !is_note(f) && !store::exists(&meta_path(f)))
            .filter_map(|f| Some((f, print(f)?)))
            .collect();
        renamed | rename_unique(&lost, &fresh, problems)
    }

    fn find(&mut self, dir: &Path, l: &Listing) {
        for m in l.metas.iter().filter(|m| !owned(l, m)) {
            let map = read_json(m).ok().flatten().unwrap_or_default();
            let kind = if !map.contains_key(PRINT_KEY) && !map.contains_key(TYPE_KEY) {
                OrphanKind::Asset
            } else if dir == self.root
                && (map.get(TYPE_KEY).and_then(Value::as_str) == Some(PROJECT_TYPE)
                    || folder::holds_assets(&map) && folder::kind_of(&map).is_some())
            {
                OrphanKind::Project
            } else if dir == self.root && folder::kind_of(&map).is_some() {
                OrphanKind::Folder
            } else {
                OrphanKind::Group
            };
            let candidates = if kind == OrphanKind::Asset {
                l.files
                    .iter()
                    .filter(|f| !is_note(f) && bare(&meta_path(f), &[ID_KEY]))
                    .map(|f| name_of(f))
                    .collect()
            } else {
                l.dirs
                    .iter()
                    .filter(|d| bare(&meta_path(d), &[ID_KEY, PRINT_KEY]))
                    .map(|d| name_of(d))
                    .collect()
            };
            self.orphans.push(Orphan {
                meta: m.clone(),
                name: name_of(&owner_of(m)),
                place: place_of(self.root, dir),
                kind,
                candidates,
            });
        }
    }
}

pub fn relink_to(root: &Path, o: &Orphan, to: &str) -> Result<(), String> {
    check_name(to)?;
    if !o.candidates.iter().any(|c| c == to) {
        return Err(format!("「{to}」には再リンクできません"));
    }
    let target = o.meta.parent().unwrap_or(root).join(to);
    let meta = meta_path(&target);
    if store::exists(&meta) {
        store::trash(std::slice::from_ref(&meta))
            .map_err(|e| format!("{}: {e}", meta.display()))?;
    }
    store::rename(&o.meta, &meta).map_err(|e| format!("{}: {e}", o.meta.display()))
}

pub fn discard(root: &Path, o: &Orphan) -> Result<(), String> {
    let mut files = vec![o.meta.clone()];
    if o.kind == OrphanKind::Project
        && let Some(id) = id_of(&o.meta).filter(|id| check_name(id).is_ok())
        && store::is_dir(&cards_dir(root, &id))
    {
        files.push(cards_dir(root, &id));
    }
    store::trash(&files).map_err(|e| format!("{}: {e}", o.meta.display()))
}

/// どの .meta からも、タグの一覧からも指されていないカードのフォルダを、ごみ箱に移す。
pub fn sweep(root: &Path, problems: &mut Vec<String>) {
    let metas = listing(&store::read_dir(root).unwrap_or_default()).metas;
    let mut projects = HashSet::new();
    for m in &metas {
        match read_json(m) {
            Ok(m) => projects.extend(m.and_then(|m| m.get(ID_KEY)?.as_str().map(str::to_owned))),
            Err(_) => return,
        }
    }
    let projects_dir = root.join(STATE_DIR).join(PROJECTS_DIR);
    let tags_dir = root.join(STATE_DIR).join(TAGS_DIR);
    let index = match read_json(&tags_dir.join(TAG_INDEX)) {
        Ok(m) => m,
        Err(_) => return,
    };
    // 指すものが見つからないのは、消えたのではなく読めていないこともあるので、カードがあれば消さない
    let has_cards = |dir: &Path| {
        store::read_dir(dir)
            .into_iter()
            .flatten()
            .any(|e| e.is_dir())
    };
    let tags: Option<HashSet<String>> = match index {
        Some(m) => Some(
            m.values()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
        ),
        None if has_cards(&tags_dir) => {
            log::warn!(
                "{} がないので、タグの概要のカードは片付けない",
                tags_dir.join(TAG_INDEX).display()
            );
            None
        }
        None => Some(HashSet::new()),
    };
    let projects = if metas.is_empty() && has_cards(&projects_dir) {
        log::warn!("プロジェクトの .meta が見つからないので、プロジェクトのカードは片付けない");
        None
    } else {
        Some(projects)
    };
    for (dir, keep) in [(projects_dir, projects), (tags_dir, tags)] {
        let Some(keep) = keep else { continue };
        let Ok(rd) = store::read_dir(&dir) else {
            continue;
        };
        let gone: Vec<PathBuf> = rd
            .into_iter()
            .filter(|e| e.is_dir())
            .filter(|e| !keep.contains(&*e.name.to_string_lossy()))
            .map(|e| e.path)
            .collect();
        if !gone.is_empty()
            && let Err(e) = store::trash(&gone)
        {
            problems.push(format!("{}: {e}", dir.display()));
        }
    }
}
