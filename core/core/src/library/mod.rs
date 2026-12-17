pub mod api;
pub mod cache;
pub mod cover;
pub mod export;
pub mod folder;
pub mod identity;
pub mod import;
pub mod merge;
pub mod note;
pub mod orphan;
pub mod shortcut;
pub mod text;
pub mod trash;
pub mod watch;

use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use cache::{Cache, Row, Sig};
pub use folder::StoredFolder;
use orphan::Orphan;
use patchouli_proto::CUSTOM_KEY;

use crate::background::{Kind, Policy, Scene};
use crate::plugin::{Fit, FormatInfo, IconSet, Media, Registry};
use crate::store::{self, DirItem};

pub const ID_KEY: &str = "patchouli-id";
pub const PRINT_KEY: &str = "patchouli-print";
/// ライブラリに追加した日時（RFC 3339）。
const ADDED_KEY: &str = "patchouli-added";
pub const STATE_DIR: &str = ".patchouli";
const STATE_FILE: &str = "library.json";
/// 先に読むファイルと、読み終える前に写しに書く項目の、ひとまとまりの数。
const PART: usize = 1000;
pub const TAGS_DIR: &str = "tags";
pub const TAG_INDEX: &str = "index.json";

pub const NOTE_EXT: &str = "md";

/// ライブラリを確かめ直す・キャッシュを片付けるなど、途中で止めない裏の処理。ライブラリを閉じるときは終わるのを待つ。
pub static WORK: Kind = Kind {
    stop: |_, _| {},
    policy: |s| match s {
        Scene::Library => Policy::Wait,
        Scene::Plugins { .. } | Scene::Exit => Policy::Keep,
    },
};

pub fn image_size(path: &Path) -> Option<(u32, u32)> {
    let mut r = BufReader::new(store::open(path).ok()?);
    let kind = imagesize::reader_type(&mut r).ok()?;
    let s = kind.reader_size(&mut r).ok()?;
    let (w, h) = (s.width as u32, s.height as u32);
    // HEIC と AVIF の向きは入れ物に書いてあり、読んだ大きさに含まれる。EXIF にも同じ向きが残るが、規格では使わない
    if matches!(kind, imagesize::ImageType::Heif(_)) {
        return Some((w, h));
    }
    let turned = store::open(path)
        .ok()
        .and_then(|f| {
            exif::Reader::new()
                .read_from_container(&mut BufReader::new(f))
                .ok()
        })
        .and_then(|e| {
            e.get_field(exif::Tag::Orientation, exif::In::PRIMARY)?
                .value
                .get_uint(0)
        })
        .is_some_and(|o| (5..=8).contains(&o));
    Some(if turned { (h, w) } else { (w, h) })
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredItem {
    pub id: String,
    pub note: bool,
    pub name: String,
    pub ext: String,
    /// 入っているいちばん内側のフォルダの ID。ライブラリの直下なら None
    pub folder: Option<String>,
    pub tags: Vec<String>,
    pub memo: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aliases: Option<Vec<String>>,
    /// ノートの本文。画面には送らず、写しには別の列で入れる。書き換えるときは set_body を使う。
    #[serde(skip)]
    pub body: Option<String>,
    /// ノートの本文を平文にした先頭。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<String>,
    /// ノートの本文にあるリンク先の ID。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<String>,
    pub mtime: f64,
    /// ライブラリに追加した日時（RFC 3339）。記録を始める前に追加したものは None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added: Option<String>,
    /// アプリごとの値。名前空間 → キー → 値
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub custom: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    pub file: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb: Option<PathBuf>,
    /// thumb を波形から描いたもの。音声のサムネイルは、これでなければジャケット
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub wave_thumb: bool,
    /// thumb が利用者の設定した画像のとき
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_thumb: Option<CustomThumb>,
    /// custom_thumb があるときの、素材から作ったサムネイル
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub standard_thumb: Option<PathBuf>,
    /// サムネイルを作ったプラグインが返した、サムネイルの出し方。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<Fit>,
    /// サムネイルを作ったプラグインが返した、本体がそのまま出す種類。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<Media>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub print: Option<String>,
}

impl StoredItem {
    /// 本文と、本文から作る抜粋とリンク先を入れる。
    pub fn set_body(&mut self, body: Option<String>) {
        self.excerpt = body.as_deref().and_then(text::excerpt_of);
        self.links = body.as_deref().map(text::links_of).unwrap_or_default();
        self.body = body;
    }

    /// AI の解析には素材の内容が要るので、利用者の設定した画像は使わない
    pub fn source_thumb(&self) -> Option<&PathBuf> {
        if self.custom_thumb.is_some() {
            self.standard_thumb.as_ref()
        } else {
            self.thumb.as_ref()
        }
    }

    /// 中身の場所の欄を m に入れる。サムネイルは作り直すと変わる版（thumb・standardThumb）と、
    /// パスで読む口だけに渡す場所（filePath・thumbPath・standardThumbPath）。
    pub fn put_content(&self, m: &mut Map<String, Value>) {
        m.insert("filePath".into(), json!(self.file));
        let stamp = self.custom_thumb.map_or(0.0, |c| c.stamp);
        for (key, path, stamp) in [
            ("thumb", &self.thumb, stamp),
            ("standardThumb", &self.standard_thumb, 0.0),
        ] {
            match path {
                Some(p) => {
                    m.insert(key.into(), json!(content_version(p, stamp)));
                    m.insert(format!("{key}Path"), json!(p));
                }
                None => {
                    m.remove(key);
                }
            }
        }
    }

    /// 口へ出す形。ディスクの場所は put_content の欄に移す。
    pub fn outgoing(&self) -> Value {
        let mut v = serde_json::to_value(self).unwrap_or_default();
        if let Some(m) = v.as_object_mut() {
            m.remove("file");
            self.put_content(m);
        }
        v
    }
}

/// サムネイルなどの版。場所は中身の版ごとに変わるので場所から決め、同じ場所に置き直すものは stamp で分ける。
pub fn content_version(path: &Path, stamp: f64) -> String {
    let h = crate::thumb::fnv(&[path.as_os_str().as_encoded_bytes(), &stamp.to_le_bytes()]);
    format!("{h:016x}")
}

fn outgoing_items<S: serde::Serializer>(items: &[StoredItem], s: S) -> Result<S::Ok, S::Error> {
    s.collect_seq(items.iter().map(StoredItem::outgoing))
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomThumb {
    pub width: u32,
    pub height: u32,
    pub jacket: bool,
    /// 同じ場所に置き直したときに古い画像が表示されないよう、URL に付ける更新日時
    pub stamp: f64,
}

/// 素材を置く場所。folder はフォルダの ID で、None ならライブラリの直下
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Place {
    pub folder: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub root: PathBuf,
    pub items: Vec<StoredItem>,
    pub folders: Vec<StoredFolder>,
    pub tag_covers: Map<String, Value>,
    pub orphans: Vec<Orphan>,
    pub formats: Vec<FormatInfo>,
    pub icons: Vec<IconSet>,
    pub problems: Vec<String>,
    /// ライブラリの ID と名前。開いたときに入れる
    pub library: Option<identity::Identity>,
    /// 秘匿ライブラリか。画面は、ファイルを専用の読み込み口から読む
    pub secret: bool,
}

pub struct Scan {
    pub items: Vec<Row>,
    pub folders: Vec<StoredFolder>,
    pub tag_covers: Map<String, Value>,
    pub orphans: Vec<Orphan>,
    pub trashed: Vec<trash::Trashed>,
    pub problems: Vec<String>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    #[serde(serialize_with = "outgoing_items")]
    pub items: Vec<StoredItem>,
    pub removed: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folders: Option<Vec<StoredFolder>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag_covers: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orphans: Option<Vec<Orphan>>,
    pub problems: Vec<String>,
    /// 名前が変わっていたものの ID と前の名前。
    #[serde(skip)]
    pub renamed: HashMap<String, String>,
    /// アプリの外で中身が変わっていたものの ID。ノートは本文、素材は print で比べる。
    #[serde(skip)]
    pub changed_files: Vec<String>,
    /// 削除済みの一覧が変わった。
    #[serde(skip)]
    pub trash: bool,
}

impl Changes {
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
            && self.removed.is_empty()
            && self.folders.is_none()
            && self.tag_covers.is_none()
            && self.orphans.is_none()
            && self.problems.is_empty()
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct ListDiff {
    pub add: Vec<String>,
    pub remove: Vec<String>,
}

impl ListDiff {
    fn apply(&self, mut list: Vec<String>) -> Vec<String> {
        list.retain(|x| !self.remove.contains(x));
        for x in &self.add {
            if !list.contains(x) {
                list.push(x.clone());
            }
        }
        list
    }
}

/// アプリごとの値の書き換え。space はアプリの名前空間で、values にあるキーだけを書き、null のキーは消す。
#[derive(Debug, Clone, Deserialize)]
pub struct CustomPatch {
    pub space: String,
    pub values: Map<String, Value>,
}

impl CustomPatch {
    fn apply(&self, m: &mut Map<String, Value>) {
        let mut all = custom_of(m);
        let mut own = all
            .get(&self.space)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        for (k, v) in &self.values {
            if v.is_null() {
                own.remove(k);
            } else {
                own.insert(k.clone(), v.clone());
            }
        }
        if own.is_empty() {
            all.remove(&self.space);
        } else {
            all.insert(self.space.clone(), Value::Object(own));
        }
        if all.is_empty() {
            m.remove(CUSTOM_KEY);
        } else {
            m.insert(CUSTOM_KEY.into(), Value::Object(all));
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ItemPatch {
    pub tags: Option<ListDiff>,
    pub aliases: Option<ListDiff>,
    pub memo: Option<String>,
    /// 空にすると URL を消す。.url のショートカットは中身のリンク先を書き換える
    pub url: Option<String>,
    pub body: Option<String>,
    pub custom: Option<CustomPatch>,
}

impl ItemPatch {
    fn has_text(&self) -> bool {
        self.memo.is_some() || self.url.is_some() || self.body.is_some()
    }
}

struct Entry {
    path: PathBuf,
    note: bool,
    saved: bool,
    /// 1 つの素材の形のフォルダの種類
    kind: Option<String>,
}

pub struct Library {
    root: PathBuf,
    entries: HashMap<String, Entry>,
    plugins: Arc<Registry>,
    cache: Arc<Cache>,
    /// 裏で突き合わせているあいだに書いたファイル。突き合わせた結果より、こちらを残す。
    touched: Option<HashSet<PathBuf>>,
    /// 写しで、その ID をファイルに書いてあったもの。コピーで ID が重なったとき、元のほうに ID を残すのに使う。
    owners: HashMap<String, PathBuf>,
    orphans: Vec<Orphan>,
    /// アーカイブから取り出したファイル。中のファイルの ID で読むだけで、書き換えの対象にはしない。
    extracted: HashMap<String, (PathBuf, Option<crate::thumb::Info>)>,
    /// ノートの ID ごとの、プラグインが最後に書き換えた本文。
    plugin_writes: HashMap<String, merge::PluginWrite>,
    /// ノートの値のうち、前置きに書くもの。ほかは .meta に書く。
    front: Vec<String>,
    /// 突き合わせで見つけた削除済み。
    found: Vec<trash::Trashed>,
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

pub fn mtime_of(path: &Path) -> f64 {
    store::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_millis() as f64)
}

/// フォルダの更新日時。フォルダとその .meta と、下のフォルダも含めた中の項目 items の mtime のうち最新のもの。
fn folder_mtime(dir: &Path, items: impl IntoIterator<Item = f64>) -> f64 {
    items
        .into_iter()
        .fold(mtime_of(dir).max(mtime_of(&meta_path(dir))), f64::max)
}

pub fn read_json(path: &Path) -> Result<Option<Map<String, Value>>, String> {
    match store::read_to_string(path) {
        Ok(s) => match serde_json::from_str(&s) {
            Ok(Value::Object(m)) => Ok(Some(m)),
            Ok(_) => Err("内容が JSON オブジェクトではありません".into()),
            Err(e) => Err(format!("JSON の読み込みに失敗しました：{e}")),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// 同じフォルダに一時ファイルを書いてから置き換える。同期ソフトに書きかけを拾わせない。
pub fn write_file(path: &Path, text: impl AsRef<[u8]>) -> Result<(), String> {
    store::replace(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

pub fn write_json(path: &Path, v: &Map<String, Value>) -> Result<(), String> {
    let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())? + "\n";
    write_file(path, &text)
}

pub fn meta_path(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".meta");
    PathBuf::from(s)
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn unusable(name: &str) -> String {
    format!("「{name}」は名前として使用できません")
}

/// ファイル名に使えない文字を含むか。
fn bad_chars(name: &str) -> bool {
    name.chars()
        .any(|c| c.is_control() || r#"/\:*?"<>|"#.contains(c))
}

pub fn check_name(name: &str) -> Result<(), String> {
    let bad = name.trim().is_empty()
        || name.starts_with('.')
        || name.ends_with(['.', ' '])
        || bad_chars(name);
    if bad { Err(unusable(name)) } else { Ok(()) }
}

impl Library {
    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn plugins(&self) -> Arc<Registry> {
        Arc::clone(&self.plugins)
    }

    pub fn set_plugins(&mut self, plugins: Arc<Registry>) {
        self.plugins = plugins;
    }

    pub fn snapshot(&self) -> Result<Opened, String> {
        let snap = self
            .cache
            .load()?
            .unwrap_or_else(|| crate::library::cache::Snapshot {
                rows: Default::default(),
                folders: Vec::new(),
                tag_covers: Map::new(),
            });
        Ok(Opened {
            root: self.root.clone(),
            items: snap.rows.items().cloned().collect(),
            folders: snap.folders,
            tag_covers: snap.tag_covers,
            orphans: self.orphans.clone(),
            formats: self.plugins.formats(),
            icons: self.plugins.icons(),
            problems: vec![],
            library: None,
            secret: false,
        })
    }

    fn new(root: PathBuf, plugins: Arc<Registry>, cache: Arc<Cache>) -> Library {
        Library {
            front: front_keys_at(&root),
            found: Vec::new(),
            root,
            entries: HashMap::new(),
            plugins,
            cache,
            touched: None,
            owners: HashMap::new(),
            orphans: Vec::new(),
            extracted: HashMap::new(),
            plugin_writes: HashMap::new(),
        }
    }

    pub fn cache(&self) -> Arc<Cache> {
        Arc::clone(&self.cache)
    }

    fn tags_dir(&self) -> PathBuf {
        self.root.join(STATE_DIR).join(TAGS_DIR)
    }

    fn read_tag_covers(&self, problems: &mut Vec<String>) -> Map<String, Value> {
        read_tag_covers_at(&self.root, problems)
    }

    pub fn cached(
        root: &Path,
        plugins: Arc<Registry>,
        cache: Arc<Cache>,
    ) -> Option<(Library, Opened)> {
        // 読めなければ、写しを使わずに初めから読む
        let snap = cache
            .load()
            .inspect_err(|e| log::warn!("{e}"))
            .ok()
            .flatten()?;
        let mut lib = Library::new(root.to_owned(), plugins, cache);
        let items = snap
            .rows
            .iter()
            .map(|r| {
                lib.entries.insert(
                    r.item.id.clone(),
                    Entry {
                        path: r.item.file.clone(),
                        note: r.item.note,
                        saved: r.saved,
                        kind: folder::is_item(&r.item.ext).then(|| r.item.ext.clone()),
                    },
                );
                r.item.clone()
            })
            .collect();
        lib.touched = Some(HashSet::new());
        let formats = lib.plugins.formats();
        let icons = lib.plugins.icons();
        Some((
            lib,
            Opened {
                root: root.to_owned(),
                items,
                folders: snap.folders,
                tag_covers: snap.tag_covers,
                orphans: vec![],
                formats,
                icons,
                problems: vec![],
                library: None,
                secret: false,
            },
        ))
    }

    /// 写しを読めないときは、つなぎ直しや片付けを空の写しで決めてしまわないよう、読まずに Err を返す。
    /// keep_partial なら、読み終える前の分も写しに書く。確かめ直しで書くと、apply が変わったものを見分けられなくなる。
    pub fn scan(
        root: &Path,
        plugins: Arc<Registry>,
        cache: Arc<Cache>,
        keep_partial: bool,
    ) -> Result<(Library, Scan), String> {
        let known = cache.rows()?;
        let mut lib = Library::new(root.to_owned(), plugins, cache);
        lib.owners = known
            .iter()
            .filter(|(_, r)| r.saved)
            .map(|(p, r)| (r.item.id.clone(), p.clone()))
            .collect();
        let mut f = Found {
            known: &known,
            tend: orphan::Tend::new(root, &known),
            items: Vec::new(),
            folders: Vec::new(),
            folder_ids: HashSet::new(),
            problems: Vec::new(),
            kept: keep_partial.then_some(0),
        };

        lib.read_dir(root, None, &mut f);
        let Found {
            items,
            mut folders,
            mut problems,
            tend,
            ..
        } = f;
        folders.sort_by(|a, b| a.dir.cmp(&b.dir));

        let tag_covers = lib.read_tag_covers(&mut problems);
        let trashed = std::mem::take(&mut lib.found);
        orphan::sweep(root, &mut problems);
        let orphans = tend.orphans;
        lib.orphans = orphans.clone();
        Ok((
            lib,
            Scan {
                items,
                folders,
                tag_covers,
                orphans,
                trashed,
                problems,
            },
        ))
    }

    pub fn opened(&self, scan: Scan) -> Opened {
        logged(
            self.cache
                .replace(&scan.items, &scan.folders, &scan.tag_covers),
        );
        logged(self.cache.put_trashed(&scan.trashed));
        Opened {
            root: self.root.clone(),
            items: scan.items.into_iter().map(|r| r.item).collect(),
            folders: scan.folders,
            tag_covers: scan.tag_covers,
            orphans: scan.orphans,
            formats: self.plugins.formats(),
            icons: self.plugins.icons(),
            problems: scan.problems,
            library: None,
            secret: false,
        }
    }

    /// 写しを読めないときは、比べられないので何も変えずに Err を返す。
    pub fn apply(&mut self, fresh: Library, scan: Scan) -> Result<Changes, String> {
        let before = self.cache.rows()?;
        let was_folders = self.cache.folders()?;
        let was_covers = self.cache.tag_covers()?;
        let touched = self.touched.take().unwrap_or_default();
        self.front = fresh.front;
        let mut changes = Changes {
            problems: scan.problems,
            ..Changes::default()
        };
        if scan.orphans != self.orphans {
            self.orphans = scan.orphans.clone();
            changes.orphans = Some(scan.orphans);
        }

        let names: HashMap<String, String> = before
            .values()
            .map(|b| (b.item.id.clone(), b.item.name.clone()))
            .collect();
        let mut seen = HashSet::new();
        let mut rows = Vec::new();
        for row in scan.items {
            let path = row.item.file.clone();
            seen.insert(path.clone());
            if touched.contains(&path) {
                continue;
            }
            if let Some(b) = before.get(&path)
                && b.item.id == row.item.id
                && (b.item.body != row.item.body || b.item.print != row.item.print)
            {
                changes.changed_files.push(row.item.id.clone());
            }
            match before.get(&path) {
                Some(b) if b.same_item(&row) => {
                    if b.sig != row.sig || b.saved != row.saved {
                        rows.push(row);
                    }
                    continue;
                }
                Some(b) if b.item.id != row.item.id => changes.removed.push(b.item.id.clone()),
                _ => {}
            }
            if let Some(old) = names.get(&row.item.id)
                && *old != row.item.name
            {
                changes.renamed.insert(row.item.id.clone(), old.clone());
            }
            changes.items.push(row.item.clone());
            rows.push(row);
        }
        let mut gone = Vec::new();
        for (path, b) in before {
            if !seen.contains(&path) && !touched.contains(&path) {
                changes.removed.push(b.item.id);
                gone.push(path);
            }
        }
        logged(self.cache.update(&rows, &gone));

        let mut entries = fresh.entries;
        entries.retain(|_, e| !touched.contains(&e.path));
        for (id, e) in self.entries.drain() {
            if touched.contains(&e.path) {
                entries.insert(id, e);
            }
        }
        self.entries = entries;
        // 動かしたものは、前の場所からは消えても同じ ID で残っている
        changes.removed.retain(|id| !self.entries.contains_key(id));

        let was = was_folders;
        let mut folders: Vec<StoredFolder> = scan
            .folders
            .into_iter()
            .filter(|x| !touched.contains(&x.dir))
            .chain(was.iter().filter(|x| touched.contains(&x.dir)).cloned())
            .collect();
        folders.sort_by(|a, b| a.dir.cmp(&b.dir));
        if serde_json::to_value(&folders).ok() != serde_json::to_value(&was).ok() {
            logged(self.cache.replace_folders(&folders));
            changes.folders = Some(folders);
        }

        if !touched.contains(&self.tags_dir()) && scan.tag_covers != was_covers {
            logged(self.cache.put_tag_covers(&scan.tag_covers));
            changes.tag_covers = Some(scan.tag_covers);
        }

        let was_trashed = self.cache.trashed()?;
        let mut trashed: Vec<trash::Trashed> = scan
            .trashed
            .into_iter()
            .filter(|t| !touched.contains(&t.file))
            .chain(
                was_trashed
                    .iter()
                    .filter(|t| touched.contains(&t.file))
                    .cloned(),
            )
            .collect();
        trashed.sort_by(|a, b| a.file.cmp(&b.file));
        let mut was = was_trashed;
        was.sort_by(|a, b| a.file.cmp(&b.file));
        if trashed != was {
            logged(self.cache.put_trashed(&trashed));
            changes.trash = true;
        }
        Ok(changes)
    }

    /// 裏で突き合わせはじめる。突き合わせ終えるまでに書いたファイルは、突き合わせた結果より書いたほうを残す。
    pub fn begin_check(&mut self) {
        self.touched.get_or_insert_with(HashSet::new);
    }

    fn mark(&mut self, path: &Path) {
        if let Some(t) = &mut self.touched {
            t.insert(path.to_owned());
        }
    }

    /// 直下の項目とフォルダを読み、その ID を返す。folder は dir のフォルダの ID。
    fn read_dir(&mut self, dir: &Path, folder: Option<&str>, f: &mut Found) -> Vec<String> {
        let mut kids = Vec::new();
        let mut listed = list_dir(dir, f).into_iter().peekable();
        while listed.peek().is_some() {
            let part: Vec<Listed> = listed.by_ref().take(PART).collect();
            let read = read_ahead(&part, f.known);
            for (
                Listed {
                    path,
                    is_dir,
                    times,
                    hidden,
                },
                read,
            ) in part.into_iter().zip(read)
            {
                if hidden {
                    if let Some(m) = read_json(&meta_path(&path)).ok().flatten() {
                        self.found.extend(trash::entry(&path, &m, folder));
                    }
                    continue;
                }
                if is_dir {
                    let meta = meta_path(&path);
                    let m = match read_json(&meta) {
                        Ok(m) => m,
                        Err(e) => {
                            f.problems.push(format!("{}: {e}", meta.display()));
                            f.tend.tree(&path, &mut f.problems);
                            continue;
                        }
                    };
                    if let Some(t) = m.as_ref().and_then(|m| trash::entry(&path, m, folder)) {
                        self.found.push(t);
                        continue;
                    }
                    if let Some(kind) = m.as_ref().and_then(folder::kind_of) {
                        let row = self.read_item(
                            &path,
                            folder,
                            f.known.get(&path),
                            None,
                            Some(kind),
                            &mut f.problems,
                        );
                        if let Some(r) = row {
                            kids.push(r.item.id.clone());
                            f.items.push(r);
                        }
                        continue;
                    }
                    kids.extend(self.read_folder(&path, folder, m, f));
                } else {
                    let row = self.read_item_with(
                        &path,
                        folder,
                        f.known.get(&path),
                        times,
                        None,
                        read,
                        &mut f.problems,
                    );
                    if let Some(r) = row {
                        kids.push(r.item.id.clone());
                        f.items.push(r);
                    }
                }
            }
            self.keep_partial(f);
        }
        kids
    }

    /// 読み終える前の分を写しに書く。完成の印（タグの表紙）は書かないので、途中で止めると次に開くときも初めから読むが、
    /// 写しと同じファイルは読み直さずに済む。
    fn keep_partial(&self, f: &mut Found) {
        let Some(from) = f.kept else {
            return;
        };
        if f.items.len() - from < PART {
            return;
        }
        let rows: Vec<Row> = f.items[from..]
            .iter()
            .filter(|r| {
                f.known
                    .get(&r.item.file)
                    .is_none_or(|k| k.sig != r.sig || !k.same_item(r))
            })
            .cloned()
            .collect();
        logged(self.cache.update(&rows, &[]));
        f.kept = Some(f.items.len());
    }

    /// フォルダを読む。.meta がなければ ID を書く。
    /// コピーで ID が重なったら、あとのほうに新しい ID を書き、照合用の値を消して put_print に書かせる。
    fn read_folder(
        &mut self,
        dir: &Path,
        parent: Option<&str>,
        meta: Option<Map<String, Value>>,
        f: &mut Found,
    ) -> Option<String> {
        let mut m = meta.unwrap_or_default();
        let id = m
            .get(ID_KEY)
            .and_then(Value::as_str)
            .filter(|id| check_name(id).is_ok() && !f.folder_ids.contains(*id))
            .map(str::to_owned)
            .unwrap_or_else(|| {
                let id = new_id();
                m.insert(ID_KEY.into(), json!(id));
                m.remove(PRINT_KEY);
                id
            });
        let at = f.folders.len();
        f.folder_ids.insert(id.clone());
        f.folders.push(StoredFolder {
            id: id.clone(),
            name: name_of(dir),
            parent: parent.map(str::to_owned),
            dir: dir.to_owned(),
            mtime: 0.0,
        });
        let from = f.items.len();
        let kids = self.read_dir(dir, Some(&id), f);
        let meta = meta_path(dir);
        put_print(&meta, &mut m, kids, &mut f.problems);
        f.folders[at].mtime = folder_mtime(dir, f.items[from..].iter().map(|r| r.item.mtime));
        Some(id)
    }

    /// kind は 1 つの素材の形のフォルダの種類。
    pub fn read_item(
        &mut self,
        path: &Path,
        folder: Option<&str>,
        known: Option<&Row>,
        times: Option<(f64, f64)>,
        kind: Option<&str>,
        problems: &mut Vec<String>,
    ) -> Option<Row> {
        self.read_item_with(path, folder, known, times, kind, None, problems)
    }

    /// read_item のうち、ファイルを read_ahead で先に読んであるもの。
    #[allow(clippy::too_many_arguments)]
    fn read_item_with(
        &mut self,
        path: &Path,
        folder: Option<&str>,
        known: Option<&Row>,
        times: Option<(f64, f64)>,
        kind: Option<&str>,
        ahead: Option<Ahead>,
        problems: &mut Vec<String>,
    ) -> Option<Row> {
        let ext = match kind {
            Some(k) => k.to_owned(),
            None => path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or_default()
                .to_lowercase(),
        };
        let note = kind.is_none() && ext == NOTE_EXT;
        let sig = match times {
            Some((file, meta)) => Sig::from_times(file, meta),
            None => Sig::of(path),
        };
        let kind = kind.map(str::to_owned);
        // 写しの ID を使えるのは、ほかのファイルがまだ使っていないときだけ
        let free = |k: &&Row| !self.entries.contains_key(&k.item.id);
        if let Some(k) = known.filter(|k| k.sig == sig).filter(free) {
            self.entries.insert(
                k.item.id.clone(),
                Entry {
                    path: path.to_owned(),
                    note,
                    saved: k.saved,
                    kind,
                },
            );
            let mut k = k.clone();
            k.item.folder = folder.map(str::to_owned);
            return Some(k);
        }
        let name = if kind.is_some() {
            name_of(path)
        } else {
            path.file_stem()
                .and_then(|n| n.to_str())
                .unwrap_or_default()
                .to_owned()
        };
        let (read, printed) = match ahead {
            Some(a) => (a.read, Some(a.print)),
            None => (read_file(path, note), None),
        };
        let mut r = match read {
            Ok(r) => r,
            Err(e) => {
                problems.push(format!("{}: {e}", path.display()));
                return None;
            }
        };
        if r.deleted {
            let m = read_json(&meta_path(path))
                .ok()
                .flatten()
                .unwrap_or_default();
            self.found.extend(trash::entry(path, &m, folder));
            return None;
        }
        // コピーしたファイルは ID が重なる。元のほう（写しでその ID だったもの）に残し、ほかには新しい ID を書く
        let owned = |id: &str| {
            !self.entries.contains_key(id)
                && self
                    .owners
                    .get(id)
                    .is_none_or(|p| p == path || !store::exists(p))
        };
        let mut saved = r.id.as_deref().is_some_and(owned);
        let id = if saved {
            r.id.take().unwrap_or_default()
        } else if let Some(k) = known.filter(|k| !k.saved).filter(free) {
            k.item.id.clone()
        } else {
            new_id()
        };
        let mut sig = sig;
        if !saved {
            match write_id(path, &id) {
                Ok(added) => {
                    saved = true;
                    r.added = added;
                    sig = Sig::of(path);
                }
                Err(e) => log::warn!("ID を書けない: {e}"),
            }
        }
        let print = if kind.is_some() {
            let p = folder::print(&folder::files(path));
            match put_print_key(&meta_path(path), &p) {
                Ok(true) => sig = Sig::of(path),
                Ok(false) => {}
                Err(e) => log::warn!("照合用の値を書けない: {e}"),
            }
            Some(p)
        } else if note {
            None
        } else {
            printed.unwrap_or_else(|| orphan::print(path))
        };
        self.entries.insert(
            id.clone(),
            Entry {
                path: path.to_owned(),
                note,
                saved,
                kind,
            },
        );
        let mut item = StoredItem {
            id,
            note,
            name,
            ext,
            folder: folder.map(str::to_owned),
            tags: r.tags,
            memo: r.memo,
            url: r.url,
            aliases: r.aliases,
            body: None,
            excerpt: None,
            links: Vec::new(),
            mtime: sig.file(),
            added: r.added,
            custom: r.custom,
            width: None,
            height: None,
            file: path.to_owned(),
            thumb: None,
            wave_thumb: false,
            custom_thumb: None,
            standard_thumb: None,
            fit: None,
            media: None,
            print,
        };
        item.set_body(r.body);
        Some(Row { item, saved, sig })
    }

    /// 書き終えた項目を読み直して Row を作る。ファイルは書けているので、写しを読めなくても失敗にはしない。
    fn refresh_row(&mut self, id: &str) -> Option<Row> {
        let e = self.entry(id).ok()?;
        let (path, note) = (e.path.clone(), e.note);
        self.mark(&path);
        let mut row = self
            .cache
            .row(&path)
            .inspect_err(|e| log::warn!("{e}"))
            .ok()??;
        let read = if note {
            read_note(&path)
        } else {
            read_asset(&path)
        };
        let r = read.ok()?;
        let it = &mut row.item;
        (it.tags, it.memo, it.url, it.aliases) = (r.tags, r.memo, r.url, r.aliases);
        it.added = r.added;
        it.custom = r.custom;
        it.set_body(r.body);
        row.saved = true;
        row.sig = Sig::of(&path);
        row.item.mtime = row.sig.file();
        Some(row)
    }

    /// 書き終えた項目を読み直して写しに入れる。ファイルは書けているので、写しを読めなくても失敗にはしない。
    fn refresh(&mut self, id: &str) -> Option<StoredItem> {
        let row = self.refresh_row(id)?;
        logged(self.cache.update(std::slice::from_ref(&row), &[]));
        Some(row.item)
    }

    pub fn remember(&mut self, row: &Row) {
        self.mark(&row.item.file);
        logged(self.cache.update(std::slice::from_ref(row), &[]));
    }

    fn remember_all(&mut self, rows: &[Row]) {
        if rows.is_empty() {
            return;
        }
        for row in rows {
            self.mark(&row.item.file);
        }
        logged(self.cache.update(rows, &[]));
    }

    fn entry(&self, id: &str) -> Result<&Entry, String> {
        self.entries
            .get(id)
            .ok_or_else(|| format!("ID「{id}」の項目が見つかりません"))
    }

    pub fn path(&self, id: &str) -> Result<&Path, String> {
        if let Some((p, _)) = self.extracted.get(id) {
            return Ok(p);
        }
        Ok(&self.entry(id)?.path)
    }

    /// 1 つの素材の形のフォルダの場所。
    pub fn unit_dirs(&self) -> Vec<PathBuf> {
        self.entries
            .values()
            .filter(|e| e.kind.is_some())
            .map(|e| e.path.clone())
            .collect()
    }

    /// info は、アーカイブの中でサムネイルを作ったときに WASM が返した出し方。
    pub fn set_extracted(&mut self, id: String, path: PathBuf, info: Option<crate::thumb::Info>) {
        self.extracted.insert(id, (path, info));
    }

    pub fn forget_extracted(&mut self, id: &str) {
        self.extracted.remove(id);
    }

    pub fn is_extracted(&self, id: &str) -> bool {
        self.extracted.contains_key(id)
    }

    /// WASM の thumbnail が返した出し方。
    pub fn thumb_info(&self, id: &str) -> Result<Option<crate::thumb::Info>, String> {
        if let Some((_, info)) = self.extracted.get(id) {
            return Ok(*info);
        }
        self.entry(id)?;
        self.cache.thumb_info(id)
    }

    pub fn asset(&self, id: &str) -> Result<(&Path, String), String> {
        let (path, ext, note) = self.file(id)?;
        if note {
            return Err(format!("ID「{id}」はノートのため、素材として扱えません"));
        }
        Ok((path, ext))
    }

    /// 覚えている項目の情報。
    pub fn stored(&self, id: &str) -> Result<Option<StoredItem>, String> {
        let Ok(e) = self.entry(id) else {
            return Ok(None);
        };
        Ok(self.cache.row(&e.path)?.map(|r| r.item))
    }

    pub fn note_body(&self, id: &str) -> Result<String, String> {
        let e = self.entry(id)?;
        if !e.note {
            return Err("ノートではありません".into());
        }
        merge::file_body(&e.path)
    }

    /// 素材とノートのパス・拡張子（小文字。1 つの素材の形のフォルダは種類）・ノートか。
    pub fn file(&self, id: &str) -> Result<(&Path, String, bool), String> {
        let ext_of = |p: &Path| {
            p.extension()
                .and_then(|x| x.to_str())
                .unwrap_or_default()
                .to_lowercase()
        };
        if let Some((p, _)) = self.extracted.get(id) {
            return Ok((p, ext_of(p), false));
        }
        let e = self.entry(id)?;
        let ext = e.kind.clone().unwrap_or_else(|| ext_of(&e.path));
        Ok((&e.path, ext, e.note))
    }

    fn write_item_patch(&mut self, id: &str, patch: &ItemPatch) -> Result<(), String> {
        let e = self.entry(id)?;
        let (path, note) = (e.path.clone(), e.note);
        if note {
            save_note(&path, id, patch, &self.front)?
        } else {
            save_asset(&path, id, patch)?
        }
        if let Some(e) = self.entries.get_mut(id) {
            e.saved = true;
        }
        Ok(())
    }

    pub fn save_item(&mut self, id: &str, patch: &ItemPatch) -> Result<Option<StoredItem>, String> {
        let e = self.entry(id)?;
        let (path, note) = (e.path.clone(), e.note);
        let changed = patch.has_text()
            && self
                .cache
                .row(&path)?
                .is_some_and(|r| r.sig != Sig::of(&path));
        let stripped;
        let patch = if changed {
            stripped = ItemPatch {
                tags: patch.tags.clone(),
                aliases: patch.aliases.clone(),
                memo: None,
                url: None,
                body: None,
                custom: patch.custom.clone(),
            };
            &stripped
        } else {
            patch
        };
        if note {
            save_note(&path, id, patch, &self.front)?
        } else {
            save_asset(&path, id, patch)?
        }
        if let Some(e) = self.entries.get_mut(id) {
            e.saved = true;
        }
        let item = self.refresh(id);
        Ok(item.filter(|_| changed))
    }

    pub fn move_item(&mut self, id: &str, place: &Place) -> Result<StoredItem, String> {
        // 生成物は ID で引くので、ID をメタ情報に書いてから動かす
        self.ensure_saved(id)?;
        let from = self.entry(id)?.path.clone();
        let row = self.row_of(&from)?;
        let (dir, folder) = self.place_dir(place)?;
        if row.item.folder == folder {
            return Ok(row.item);
        }
        let name = from.file_name().ok_or("ファイル名がありません")?;
        let taken = format!(
            "「{}」に同じ名前のファイル（{}）があるため、移動できません",
            self.place_name(&dir),
            name.to_string_lossy()
        );
        let to = dir.join(name);
        let it = self.relocate(id, row, &to, taken, |it| {
            it.folder = folder;
        })?;
        self.reprint([from.parent().unwrap_or(&self.root).to_owned(), dir]);
        Ok(it)
    }

    /// 置き場所の場所と、そこに置いた素材の folder。
    pub fn place_dir(&self, place: &Place) -> Result<(PathBuf, Option<String>), String> {
        let Some(id) = &place.folder else {
            return Ok((self.root.clone(), None));
        };
        let (f, dir) = self.folder(id)?;
        Ok((dir, Some(f.id)))
    }

    pub fn place_name(&self, dir: &Path) -> String {
        if dir == self.root {
            "フォルダなし".into()
        } else {
            name_of(dir)
        }
    }

    /// 直下が変わったフォルダの照合用の値を、裏で書き直す。
    pub fn reprint(&self, dirs: impl IntoIterator<Item = PathBuf>) {
        orphan::queue_reprint(dirs.into_iter().filter(|d| *d != self.root).collect());
    }

    pub fn rename_item(&mut self, id: &str, name: &str) -> Result<StoredItem, String> {
        if name.trim().is_empty() {
            return Err("名前を入力してください".into());
        }
        // 「.」で始まるファイルは、隠しファイルとして読まれなくなる
        if name.starts_with('.') || bad_chars(name) {
            return Err(unusable(name));
        }
        // 生成物は ID で引くので、ID をメタ情報に書いてから動かす
        self.ensure_saved(id)?;
        let from = self.entry(id)?.path.clone();
        let row = self.row_of(&from)?;
        if row.item.name == name {
            return Ok(row.item);
        }
        let ext = from.extension().filter(|_| !folder::is_item(&row.item.ext));
        let file = match ext {
            Some(ext) => format!("{name}.{}", ext.to_string_lossy()),
            None => name.to_owned(),
        };
        // 拡張子が後ろに付かないと、末尾の空白と「.」は Windows で落ち、.meta で終わるものはメタ情報のファイルと見分けられなくなる
        if (ext.is_none() && name.ends_with(['.', ' ']))
            || file.to_ascii_lowercase().ends_with(".meta")
        {
            return Err(unusable(name));
        }
        let to = from.with_file_name(&file);
        let taken = format!("同じ名前のファイル（{file}）が存在するため、名前を変更できません");
        self.relocate(id, row, &to, taken, |it| it.name = name.to_owned())
    }

    /// 素材の中身を from のファイルに置き換える。拡張子は from に合わせ、元のファイルは残さない。
    pub fn replace_file(&mut self, id: &str, from: &Path) -> Result<StoredItem, String> {
        // 生成物は ID で引くので、ID をメタ情報に書いてから動かす
        self.ensure_saved(id)?;
        let e = self.entry(id)?;
        if e.note {
            return Err("ノートの内容は置き換えられません".into());
        }
        if e.kind.is_some() {
            return Err("フォルダの素材は置き換えられません".into());
        }
        let path = e.path.clone();
        let row = self.row_of(&path)?;
        let ext = from
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or_default()
            .to_lowercase();
        let to = path.with_extension(&ext);
        if to != path {
            let file = to.file_name().unwrap_or_default().to_string_lossy();
            let taken = format!("同じ名前のファイル（{file}）が存在するため、置き換えられません");
            self.relocate(id, row, &to, taken, |it| {
                it.ext.clone_from(&ext);
                (it.thumb, it.width, it.height) = (None, None, None);
            })?;
        }
        store::copy(from, &to).map_err(|e| format!("{}: {e}", to.display()))?;
        logged(self.cache.forget_thumb(id));
        self.refresh(id)
            .ok_or_else(|| format!("{} の再読み込みに失敗しました", to.display()))
    }

    /// 途中で失敗しても元のファイルが残るよう、コピーを書き換えてから入れ替える。
    pub fn rewrite_asset(
        &mut self,
        id: &str,
        write: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<StoredItem, String> {
        self.ensure_saved(id)?;
        let e = self.entry(id)?;
        if e.kind.is_some() {
            return Err("フォルダの素材は書き換えられません".into());
        }
        let path = e.path.clone();
        let mut row = self.row_of(&path)?;
        let name = path.file_name().ok_or("ファイル名がありません")?;
        // 「.」で始まるファイルは、ライブラリの項目として読み込まれない
        let tmp = path.with_file_name(format!(".{}.tmp", name.to_string_lossy()));
        let err = |e: std::io::Error| format!("{}: {e}", path.display());
        self.mark(&tmp);
        let done = store::copy(&path, &tmp)
            .map_err(err)
            .and_then(|_| write(&tmp))
            .and_then(|()| store::rename(&tmp, &path).map_err(err));
        if let Err(e) = done {
            let _ = store::remove_file(&tmp);
            return Err(e);
        }
        (row.item.thumb, row.item.width, row.item.height) = (None, None, None);
        logged(self.cache.update(std::slice::from_ref(&row), &[]));
        self.refresh(id)
            .ok_or_else(|| format!("{} の再読み込みに失敗しました", path.display()))
    }

    /// 1 つの素材の形のフォルダの場所。
    pub fn unit_dir(&self, id: &str) -> Result<PathBuf, String> {
        let e = self.entry(id)?;
        if e.kind.is_none() {
            return Err(format!("ID「{id}」はフォルダの素材ではありません"));
        }
        Ok(e.path.clone())
    }

    /// 1 つの素材の形のフォルダの中を書き換え、読み直す。
    pub fn write_inside(
        &mut self,
        id: &str,
        write: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<StoredItem, String> {
        self.ensure_saved(id)?;
        let dir = self.unit_dir(id)?;
        let mut row = self.row_of(&dir)?;
        self.mark(&dir);
        write(&dir)?;
        let print = folder::print(&folder::files(&dir));
        logged(put_print_key(&meta_path(&dir), &print).map(drop));
        row.item.print = Some(print);
        (row.item.thumb, row.item.width, row.item.height) = (None, None, None);
        logged(self.cache.update(std::slice::from_ref(&row), &[]));
        self.refresh(id)
            .ok_or_else(|| format!("{} の再読み込みに失敗しました", dir.display()))
    }

    fn row_of(&self, path: &Path) -> Result<Row, String> {
        self.cache
            .row(path)?
            .ok_or_else(|| format!("{} が見つかりません", path.display()))
    }

    /// ファイルとメタ情報を to に移し、キャッシュを付け替える。サムネイルなどは ID で引くので、そのまま使える。
    fn relocate(
        &mut self,
        id: &str,
        mut row: Row,
        to: &Path,
        taken: String,
        change: impl FnOnce(&mut StoredItem),
    ) -> Result<StoredItem, String> {
        let from = row.item.file.clone();
        self.clear_trashed(to)?;
        let (meta_from, meta_to) = (meta_path(&from), meta_path(to));
        let has_meta = store::exists(&meta_from);
        if taken_by_other(&from, to) || (has_meta && taken_by_other(&meta_from, &meta_to)) {
            return Err(taken);
        }
        store::rename(&from, to).map_err(|e| format!("{}: {e}", from.display()))?;
        if has_meta && let Err(e) = store::rename(&meta_from, &meta_to) {
            let _ = store::rename(to, &from);
            return Err(format!("{}: {e}", meta_from.display()));
        }
        self.mark(&from);
        self.mark(to);
        if let Some(e) = self.entries.get_mut(id) {
            e.path = to.to_owned();
        }
        row.item.file = to.to_owned();
        change(&mut row.item);
        logged(self.cache.update(std::slice::from_ref(&row), &[from]));
        Ok(row.item)
    }

    /// ノートのリンクの表示名を、リンク先のいまの名前に書き換える。書き換えたノートを返す。
    /// renamed は、名前を変えたものの ID と前の名前。
    pub fn sync_link_names(&mut self, renamed: &HashMap<String, String>) -> Vec<StoredItem> {
        if renamed.is_empty() {
            return Vec::new();
        }
        let now: Vec<(&str, &str, String)> = renamed
            .iter()
            .filter_map(|(id, old)| {
                let it = self.stored(id).inspect_err(|e| log::warn!("{e}")).ok()??;
                Some((id.as_str(), old.as_str(), it.name))
            })
            .collect();
        let names: HashMap<&str, (&str, &str)> = now
            .iter()
            .map(|(id, old, new)| (*id, (*old, new.as_str())))
            .collect();
        let rows = match self.cache.note_rows() {
            Ok(rows) => rows,
            Err(e) => {
                log::warn!("{e}");
                return Vec::new();
            }
        };
        // 外で変わったまま読み直していないものは、読み直したあとに回す。更新日時は、書き換えの要るものだけ確かめる
        let stale: Vec<(String, String)> = rows
            .values()
            .filter_map(|r| {
                let body = r.item.body.as_deref()?;
                let new = note::rename_links(body, |id| names.get(id).copied())?;
                (r.sig == Sig::of(&r.item.file)).then(|| (r.item.id.clone(), new))
            })
            .collect();
        stale
            .into_iter()
            .filter_map(|(id, body)| {
                let patch = ItemPatch {
                    body: Some(body),
                    ..ItemPatch::default()
                };
                match self.save_item(&id, &patch) {
                    Ok(Some(it)) => Some(it),
                    Ok(None) => {
                        let path = self.entry(&id).ok()?.path.clone();
                        self.cache.row(&path).ok().flatten().map(|r| r.item)
                    }
                    Err(e) => {
                        log::warn!("リンクの表示名を書き換えられない: {e}");
                        None
                    }
                }
            })
            .collect()
    }

    pub fn ensure_saved(&mut self, id: &str) -> Result<(), String> {
        match self.entries.get(id) {
            Some(e) if !e.saved => self.save_item(id, &ItemPatch::default()).map(drop),
            _ => Ok(()),
        }
    }

    pub fn folder(&self, id: &str) -> Result<(StoredFolder, PathBuf), String> {
        let f = self
            .cache
            .folder(id)?
            .ok_or_else(|| format!("ID「{id}」のフォルダが見つかりません"))?;
        if !store::is_dir(&f.dir) {
            return Err(format!("フォルダ「{}」が見つかりません", f.name));
        }
        let dir = f.dir.clone();
        Ok((f, dir))
    }

    /// place の中にフォルダを作る。同じ名前があれば番号を付ける。
    pub fn create_folder(&mut self, base: &str, place: &Place) -> Result<StoredFolder, String> {
        check_name(base)?;
        let (parent, parent_id) = self.place_dir(place)?;
        let (name, dir) = self.free_dir(&parent, base);
        let meta = meta_path(&dir);
        store::create_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let id = new_id();
        let mut m = Map::new();
        m.insert(ID_KEY.into(), json!(id));
        m.insert(PRINT_KEY.into(), json!(orphan::group_print(vec![])));
        write_json(&meta, &m)?;
        let f = StoredFolder {
            id,
            name,
            parent: parent_id,
            dir: dir.clone(),
            mtime: mtime_of(&meta),
        };
        self.mark(&dir);
        logged(self.cache.put_folder(&f));
        self.reprint([parent]);
        Ok(f)
    }

    /// parent の中で使っていない名前。かぶったら番号を付ける。
    fn free_dir(&self, parent: &Path, base: &str) -> (String, PathBuf) {
        let name = numbered(base, |n| {
            let d = parent.join(n);
            store::exists(&d) || store::exists(&meta_path(&d))
        });
        let dir = parent.join(&name);
        (name, dir)
    }

    /// 1 つの素材の形のフォルダを、空で作る。同じ名前があれば番号を付ける。
    pub fn create_item(
        &mut self,
        base: &str,
        place: &Place,
        kind: &str,
    ) -> Result<StoredItem, String> {
        check_name(base)?;
        if !folder::is_kind(kind) {
            return Err(format!(
                "種類「{kind}」は <プラグイン ID>/<名前> の形ではありません"
            ));
        }
        let (parent, folder_id) = self.place_dir(place)?;
        let (_, dir) = self.free_dir(&parent, base);
        let meta = meta_path(&dir);
        store::create_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let id = new_id();
        if let Err(e) = write_json(&meta, &folder::new_meta(&id, kind)) {
            let _ = store::remove_dir_all(&dir);
            return Err(e);
        }
        self.mark(&dir);
        self.mark(&meta);
        let mut problems = Vec::new();
        let row = self
            .read_item(
                &dir,
                folder_id.as_deref(),
                None,
                None,
                Some(kind),
                &mut problems,
            )
            .ok_or_else(|| problems.join("\n"))?;
        logged(self.cache.update(std::slice::from_ref(&row), &[]));
        self.reprint([parent]);
        Ok(row.item)
    }

    /// フォルダを .meta と一緒に place へ移す。中の項目は、次に突き合わせたときに読み直す。
    pub fn move_folder(&mut self, id: &str, place: &Place) -> Result<(), String> {
        let (f, from) = self.folder(id)?;
        let (dir, _) = self.place_dir(place)?;
        if dir.starts_with(&from) {
            return Err(format!(
                "フォルダ「{}」を自分の中には移動できません",
                f.name
            ));
        }
        let name = from.file_name().ok_or("フォルダ名がありません")?;
        let to = dir.join(name);
        if to == from {
            return Ok(());
        }
        if store::exists(&to) {
            return Err(format!(
                "「{}」に同じ名前のフォルダ（{}）があるため、移動できません",
                self.place_name(&dir),
                f.name
            ));
        }
        store::rename(&from, &to).map_err(|e| format!("{}: {e}", from.display()))?;
        let meta = meta_path(&from);
        if store::exists(&meta)
            && let Err(e) = store::rename(&meta, &meta_path(&to))
        {
            let _ = store::rename(&to, &from);
            return Err(format!("{}: {e}", meta.display()));
        }
        Ok(())
    }

    /// フォルダと .meta の名前を変える。中の項目は、次に突き合わせたときに読み直す。
    pub fn rename_folder(&mut self, id: &str, to: &str) -> Result<(), String> {
        check_name(to)?;
        let (f, dir) = self.folder(id)?;
        if f.name == to {
            return Ok(());
        }
        let target = dir.parent().unwrap_or(&self.root).join(to);
        let meta = meta_path(&dir);
        if taken_by_other(&dir, &target) || taken_by_other(&meta, &meta_path(&target)) {
            return Err(format!("「{to}」はすでに存在します"));
        }
        store::rename(&dir, &target).map_err(|e| format!("{}: {e}", dir.display()))?;
        if store::exists(&meta)
            && let Err(e) = store::rename(&meta, &meta_path(&target))
        {
            let _ = store::rename(&target, &dir);
            return Err(format!("{}: {e}", meta.display()));
        }
        Ok(())
    }

    /// フォルダを削除済みにする。keep なら中のファイルとフォルダをひとつ上のフォルダに移してから、空のフォルダを削除済みにする。
    /// keep でなければ中身ごと削除済みにし、外した項目の ID を返す。移した項目は、次に突き合わせたときに読み直す。
    pub fn delete_folder(&mut self, id: &str, keep: bool) -> Result<Vec<String>, String> {
        if keep {
            let (_, dir) = self.folder(id)?;
            self.lift_contents(&dir)?;
            self.trash_folder(id)?;
            return Ok(Vec::new());
        }
        self.trash_folder(id)
    }

    pub fn create_note(&mut self, name: &str, place: &Place) -> Result<StoredItem, String> {
        check_name(name)?;
        let (dir, folder) = self.place_dir(place)?;
        self.clear_trashed(&dir.join(format!("{name}.{NOTE_EXT}")))?;
        // 画面の知らないファイルがあっても作れるよう、かぶったら番号を付ける
        let name = numbered(name, |n| {
            let p = dir.join(format!("{n}.{NOTE_EXT}"));
            store::exists(&p) || store::exists(&meta_path(&p))
        });
        let path = dir.join(format!("{name}.{NOTE_EXT}"));
        let id = new_id();
        let mut front = String::new();
        for k in ["tags", "aliases"]
            .into_iter()
            .filter(|k| self.front.iter().any(|x| x == k))
        {
            front = note::set_key(&front, k, &json!([]));
        }
        let mut m = Map::new();
        put_id(&mut m, &id);
        write_json(&meta_path(&path), &m)?;
        let text = if front.is_empty() {
            String::new()
        } else {
            note::join(&front, "\n")
        };
        if let Err(e) = write_file(&path, text) {
            let _ = store::remove_file(&meta_path(&path));
            return Err(e);
        }
        self.mark(&meta_path(&path));
        self.entries.insert(
            id.clone(),
            Entry {
                path: path.clone(),
                note: true,
                saved: true,
                kind: None,
            },
        );
        let item = StoredItem {
            id,
            note: true,
            name,
            ext: NOTE_EXT.into(),
            folder,
            tags: vec![],
            memo: String::new(),
            url: None,
            aliases: Some(vec![]),
            body: Some(String::new()),
            excerpt: None,
            links: Vec::new(),
            mtime: mtime_of(&path),
            added: added_of(&m),
            custom: Map::new(),
            width: None,
            height: None,
            file: path.clone(),
            thumb: None,
            wave_thumb: false,
            custom_thumb: None,
            standard_thumb: None,
            fit: None,
            media: None,
            print: None,
        };
        self.remember(&Row {
            item: item.clone(),
            saved: true,
            sig: Sig::of(&path),
        });
        self.reprint([dir]);
        Ok(item)
    }

    pub fn save_tag_cover(&mut self, tag: &str, cover: Value) -> Result<(), String> {
        let dir = self.tags_dir();
        let index_path = dir.join(TAG_INDEX);
        let mut index = read_json(&index_path)?.unwrap_or_default();
        let id = match index.get(tag).and_then(Value::as_str) {
            Some(id) => id.to_owned(),
            None => {
                let id = new_id();
                store::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
                index.insert(tag.to_owned(), json!(id));
                write_json(&index_path, &index)?;
                id
            }
        };
        check_name(&id)?;
        cover::write(&dir.join(&id), &cover)?;
        self.mark(&dir);
        self.edit_covers(|mut c| {
            c.insert(tag.to_owned(), cover);
            c
        });
        Ok(())
    }

    /// 下の階層のタグも合わせて、項目と概要を付け替える。変えた先の名前がすでにあれば、keep_from のときは元の概要を、
    /// そうでなければ変えた先の概要を残し、残さないほうのカードはごみ箱に移す。
    pub fn rename_tag(&mut self, from: &str, to: &str, keep_from: bool) -> Result<(), String> {
        let re = |t: &str| patchouli_rules::tag::retag(from, to, t);
        let retagged: Vec<(String, ListDiff)> = self
            .cache
            .rows()?
            .into_values()
            .filter_map(|r| {
                let old = r.item.tags;
                let mut next: Vec<String> = Vec::new();
                for t in &old {
                    let t = re(t).unwrap_or_else(|| t.clone());
                    if !next.contains(&t) {
                        next.push(t);
                    }
                }
                (next != old).then(|| {
                    let diff = ListDiff {
                        add: next.iter().filter(|t| !old.contains(t)).cloned().collect(),
                        remove: old.iter().filter(|t| !next.contains(t)).cloned().collect(),
                    };
                    (r.item.id, diff)
                })
            })
            .collect();
        let mut failed = Vec::new();
        let mut rows = Vec::with_capacity(retagged.len());
        for (id, diff) in retagged {
            let patch = ItemPatch {
                tags: Some(diff),
                ..ItemPatch::default()
            };
            match self.write_item_patch(&id, &patch) {
                Ok(()) => {
                    if let Some(row) = self.refresh_row(&id) {
                        rows.push(row);
                    }
                }
                Err(e) => failed.push(e),
            }
        }
        self.remember_all(&rows);
        self.rename_tag_covers(&re, keep_from)?;
        match failed.first() {
            Some(e) => Err(format!(
                "{} 件の項目のタグを変更できませんでした：{e}",
                failed.len()
            )),
            None => Ok(()),
        }
    }

    fn rename_tag_covers(
        &mut self,
        re: &dyn Fn(&str) -> Option<String>,
        keep_from: bool,
    ) -> Result<(), String> {
        let rekey = |m: Map<String, Value>| {
            let (moved, kept): (Vec<_>, Vec<_>) = m.into_iter().partition(|(t, _)| re(t).is_some());
            let mut next: Map<String, Value> = kept.into_iter().collect();
            let mut lost = Vec::new();
            for (t, v) in moved {
                let t = re(&t).unwrap_or(t);
                if next.contains_key(&t) && !keep_from {
                    lost.push(v);
                } else {
                    lost.extend(next.insert(t, v));
                }
            }
            (next, lost)
        };
        let dir = self.tags_dir();
        let index_path = dir.join(TAG_INDEX);
        let Some(index) = read_json(&index_path)? else {
            return Ok(());
        };
        let (next, lost) = rekey(index.clone());
        if next == index {
            return Ok(());
        }
        write_json(&index_path, &next)?;
        let gone: Vec<PathBuf> = lost
            .iter()
            .filter_map(Value::as_str)
            .filter(|id| check_name(id).is_ok())
            .map(|id| dir.join(id))
            .filter(|d| store::is_dir(d))
            .collect();
        if !gone.is_empty() {
            store::trash(&gone).map_err(|e| format!("{}: {e}", dir.display()))?;
        }
        self.mark(&dir);
        self.edit_covers(|c| rekey(c).0);
        Ok(())
    }

    pub fn delete_tag_cover(&mut self, tag: &str) -> Result<(), String> {
        let dir = self.tags_dir();
        let index_path = dir.join(TAG_INDEX);
        let mut index = read_json(&index_path)?.unwrap_or_default();
        let Some(id) = index.remove(tag) else {
            return Ok(());
        };
        write_json(&index_path, &index)?;
        if let Some(cards) = id
            .as_str()
            .filter(|id| check_name(id).is_ok())
            .map(|id| dir.join(id))
            .filter(|d| store::is_dir(d))
        {
            store::trash(std::slice::from_ref(&cards))
                .map_err(|e| format!("{}: {e}", cards.display()))?;
        }
        self.mark(&dir);
        self.edit_covers(|mut c| {
            c.remove(tag);
            c
        });
        Ok(())
    }

    /// 写しのタグの概要を書き換える。ファイルは書けているので、写しを読み書きできなくても失敗にはしない。
    fn edit_covers(&self, f: impl FnOnce(Map<String, Value>) -> Map<String, Value>) {
        logged(
            self.cache
                .tag_covers()
                .and_then(|c| self.cache.put_tag_covers(&f(c))),
        );
    }

    /// 中のファイルとフォルダをひとつ上のフォルダに移す。移し先に同じ名前があれば、番号を付けて移す。
    /// 途中で失敗したら、移したものを戻す。
    fn lift_contents(&mut self, dir: &Path) -> Result<(), String> {
        let dir = dir.to_owned();
        let rd = store::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
        let mut put = |from: PathBuf, to: PathBuf| match store::rename(&from, &to) {
            Ok(()) => {
                moved.push((from, to));
                Ok(())
            }
            Err(e) => Err(format!("{}: {e}", from.display())),
        };
        let mut failed = None;
        for e in rd.into_iter().filter(listed_entry) {
            let to = free_path(dir.parent().unwrap_or(&self.root), &e.name, e.is_dir());
            let from = e.path;
            let meta = meta_path(&from);
            let r = put(from, to.clone()).and_then(|()| {
                if store::exists(&meta) {
                    put(meta, meta_path(&to))
                } else {
                    Ok(())
                }
            });
            if let Err(e) = r {
                failed = Some(e);
                break;
            }
        }
        let Some(e) = failed else {
            return Ok(());
        };
        for (from, to) in moved.into_iter().rev() {
            let _ = store::rename(&to, &from);
        }
        Err(e)
    }

    /// 持ち主のいない .meta。
    pub fn orphans(&self) -> &[Orphan] {
        &self.orphans
    }

    fn orphan(&self, meta: &Path) -> Result<Orphan, String> {
        self.orphans
            .iter()
            .find(|o| o.meta == meta)
            .cloned()
            .ok_or_else(|| format!("{} が見つかりません", meta.display()))
    }

    pub fn relink_meta(&mut self, meta: &Path, to: &str) -> Result<(), String> {
        orphan::relink_to(&self.root, &self.orphan(meta)?, to)
    }

    pub fn discard_meta(&mut self, meta: &Path) -> Result<(), String> {
        orphan::discard(&self.orphan(meta)?)
    }
}

/// dir の中で、その名前も .meta もまだ使われていないパス。かぶれば番号を付ける。
fn free_path(dir: &Path, name: &OsStr, is_dir: bool) -> PathBuf {
    let p = Path::new(name);
    let (stem, ext) = match (is_dir, p.file_stem(), p.extension()) {
        (false, Some(s), Some(e)) => (
            s.to_string_lossy().into_owned(),
            format!(".{}", e.to_string_lossy()),
        ),
        _ => (name.to_string_lossy().into_owned(), String::new()),
    };
    dir.join(
        numbered(&stem, |n| {
            let to = dir.join(format!("{n}{ext}"));
            store::exists(&to) || store::exists(&meta_path(&to))
        }) + &ext,
    )
}

/// base が使われていれば、使われていない名前になるまで「base 2」「base 3」と番号を付ける。
/// 写しに書けなかったことを残す。読んだものやファイルは正しいので、処理は続ける（写しは次に確かめるときに書き直す）。
fn logged(r: Result<(), String>) {
    if let Err(e) = r {
        log::warn!("{e}");
    }
}

pub fn numbered(base: &str, taken: impl Fn(&str) -> bool) -> String {
    let mut name = base.to_owned();
    for n in 2.. {
        if !taken(&name) {
            break;
        }
        name = format!("{base} {n}");
    }
    name
}

/// ライブラリのフォルダの正規の場所。秘匿ライブラリでもフォルダそのものは暗号化しないので、鍵がなくてもたどれる。
pub fn canonical(root: &Path) -> Result<PathBuf, String> {
    let p = std::fs::canonicalize(root).map_err(|e| format!("{}: {e}", root.display()))?;
    Ok(dunce(p))
}

/// 項目の .meta に ID を入れる。新しい ID を付けるのは項目が増えたときなので、追加した日時も一緒に入れる。
fn put_id(m: &mut Map<String, Value>, id: &str) {
    if m.get(ID_KEY).and_then(Value::as_str) == Some(id) {
        return;
    }
    m.insert(ID_KEY.into(), json!(id));
    let now = patchouli_proto::time::rfc3339(SystemTime::now());
    m.insert(ADDED_KEY.into(), json!(now));
}

fn added_of(m: &Map<String, Value>) -> Option<String> {
    m.get(ADDED_KEY).and_then(Value::as_str).map(str::to_owned)
}

fn custom_of(m: &Map<String, Value>) -> Map<String, Value> {
    m.get(CUSTOM_KEY)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

/// ID は、ノートも素材も .meta に書く。追加した日時を返す。
fn write_id(path: &Path, id: &str) -> Result<Option<String>, String> {
    let meta = meta_path(path);
    let mut m = read_json(&meta)?.unwrap_or_default();
    put_id(&mut m, id);
    write_json(&meta, &m)?;
    Ok(added_of(&m))
}

/// Windows の canonicalize が付ける `\\?\` を外す。
pub fn dunce(p: PathBuf) -> PathBuf {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(s) if !s.starts_with("UNC\\") => PathBuf::from(s),
        _ => p,
    }
}

fn hidden(path: &Path) -> bool {
    store::metadata(path).is_ok_and(|m| m.hidden())
}

struct Found<'a> {
    known: &'a HashMap<PathBuf, Row>,
    tend: orphan::Tend<'a>,
    items: Vec<Row>,
    folders: Vec<StoredFolder>,
    folder_ids: HashSet<String>,
    problems: Vec<String>,
    /// 読み終える前に写しに書いた項目の数。書かないときは None
    kept: Option<usize>,
}

/// from を to に移すとき、to に別のものがあるか。大文字と小文字だけを変えるときは、to に from が見つかる。
fn taken_by_other(from: &Path, to: &Path) -> bool {
    store::exists(to) && store::canonicalize(from).ok() != store::canonicalize(to).ok()
}

pub fn name_of(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// 直下の ID から作った照合用の値を、変わっていれば .meta に書く。
fn put_print(
    meta: &Path,
    m: &mut Map<String, Value>,
    kids: Vec<String>,
    problems: &mut Vec<String>,
) {
    let print = json!(orphan::group_print(kids));
    if m.get(PRINT_KEY) == Some(&print) && store::exists(meta) {
        return;
    }
    m.insert(PRINT_KEY.into(), print);
    if let Err(e) = write_json(meta, m) {
        problems.push(format!("{}: {e}", meta.display()));
    }
}

/// 1 つの素材の形のフォルダの照合用の値を .meta に書く。書いたら true。
fn put_print_key(meta: &Path, print: &str) -> Result<bool, String> {
    let mut m = read_json(meta)?.unwrap_or_default();
    if m.get(PRINT_KEY).and_then(Value::as_str) == Some(print) {
        return Ok(false);
    }
    m.insert(PRINT_KEY.into(), json!(print));
    write_json(meta, &m)?;
    Ok(true)
}

pub fn listed(path: &Path) -> bool {
    let n = path.file_name().unwrap_or_default().to_string_lossy();
    !n.starts_with('.') && !n.ends_with(".meta") && !hidden(path)
}

/// listed と同じ判定を、フォルダを読んだときに取れた属性で行う。
pub fn listed_entry(e: &DirItem) -> bool {
    let n = e.name.to_string_lossy();
    !n.starts_with('.') && !n.ends_with(".meta") && !hidden_entry(e)
}

fn hidden_entry(e: &DirItem) -> bool {
    match &e.meta {
        // リンクは、たどった先の属性で決める
        Some(m) if !m.is_symlink() => m.hidden(),
        _ => hidden(&e.path),
    }
}

struct Listed {
    path: PathBuf,
    is_dir: bool,
    /// ファイルと .meta の更新日時。リンクで取れないときは None
    times: Option<(f64, f64)>,
    /// OS の隠す属性が付いている。削除済みでなければ読まない
    hidden: bool,
}

/// read_ahead で先に読んだ、素材のファイルの中身。
struct Ahead {
    read: Result<Read, String>,
    print: Option<String>,
}

/// listed のうち写しと違うファイルを、並べて先に読む。ファイルを初めて開くとウイルス対策の検査を待つので、1 つずつ読まない。
/// ID を決めて書くのは read_item で順に行う。listed と同じ順に返し、読まなかったものは None。
fn read_ahead(listed: &[Listed], known: &HashMap<PathBuf, Row>) -> Vec<Option<Ahead>> {
    let stale = |l: &Listed| {
        let sig = l.times.map(|(file, meta)| Sig::from_times(file, meta));
        known.get(&l.path).is_none_or(|k| sig != Some(k.sig))
    };
    let need: Vec<usize> = listed
        .iter()
        .enumerate()
        .filter(|(_, l)| !l.hidden && !l.is_dir && stale(l))
        .map(|(i, _)| i)
        .collect();
    let read = crate::pool::map(&need, crate::thumb::threads(), |&i| {
        let path = &listed[i].path;
        let note = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case(NOTE_EXT));
        Ahead {
            read: read_file(path, note),
            print: if note { None } else { orphan::print(path) },
        }
    });
    let mut out: Vec<Option<Ahead>> = listed.iter().map(|_| None).collect();
    for (i, a) in need.into_iter().zip(read) {
        out[i] = Some(a);
    }
    out
}

fn read_file(path: &Path, note: bool) -> Result<Read, String> {
    if note {
        read_note(path)
    } else {
        read_asset(path)
    }
}

fn entry_mtime(e: &DirItem) -> Option<f64> {
    let m = e.meta.as_ref().filter(|m| !m.is_symlink())?;
    Some(
        m.modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0.0, |d| d.as_millis() as f64),
    )
}

/// フォルダの中身を並べる。読んだついでに、そのフォルダの .meta をつなぎ直し、持ち主のないものを探す。
fn list_dir(dir: &Path, f: &mut Found) -> Vec<Listed> {
    let read = store::read_dir(dir).and_then(|entries| {
        if crate::library::import::recover(&entries, &mut f.problems) {
            store::read_dir(dir)
        } else {
            Ok(entries)
        }
    });
    let entries = match read {
        Ok(entries) => f.tend.visit(dir, entries, &mut f.problems),
        Err(e) => {
            f.problems.push(format!("{}: {e}", dir.display()));
            return vec![];
        }
    };
    let times: HashMap<OsString, Option<f64>> = entries
        .iter()
        .map(|e| (e.name.clone(), entry_mtime(e)))
        .collect();
    let mut out: Vec<Listed> = entries
        .iter()
        .filter_map(|e| {
            let n = e.name.to_string_lossy();
            if n.starts_with('.') || n.ends_with(".meta") {
                return None;
            }
            let mut meta = e.name.clone();
            meta.push(".meta");
            let meta = times.get(&meta).copied();
            // 隠したものは、.meta があれば削除済みかを確かめる
            let hidden = hidden_entry(e);
            if hidden && meta.is_none() {
                return None;
            }
            Some(Listed {
                path: e.path.clone(),
                is_dir: e.is_dir(),
                times: times
                    .get(&e.name)
                    .copied()
                    .flatten()
                    .zip(meta.unwrap_or(Some(0.0))),
                hidden,
            })
        })
        .collect();
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

struct Read {
    id: Option<String>,
    tags: Vec<String>,
    memo: String,
    url: Option<String>,
    aliases: Option<Vec<String>>,
    body: Option<String>,
    added: Option<String>,
    custom: Map<String, Value>,
    /// 削除の印があるか
    deleted: bool,
}

const URL_KEY: &str = "url";
/// ノートの値のうち、前置きにも .meta にも書けるもの。
const NOTE_KEYS: [&str; 3] = ["tags", "aliases", URL_KEY];
/// library.json の、ノートの前置きに書く値の一覧。書いていなければ NOTE_KEYS をすべて前置きに書く。
const FRONT_SETTING: &str = "frontmatter";

fn front_keys_at(root: &Path) -> Vec<String> {
    let set = read_json(&root.join(STATE_DIR).join(STATE_FILE))
        .ok()
        .flatten()
        .and_then(|m| m.get(FRONT_SETTING).map(|v| strings(Some(v))));
    NOTE_KEYS
        .into_iter()
        .filter(|k| set.as_ref().is_none_or(|s| s.iter().any(|x| x == k)))
        .map(str::to_owned)
        .collect()
}

/// 前置きと .meta の両方に書いた値は、同じでなければ読まない。
fn agreed<T: PartialEq>(key: &str, front: Option<T>, meta: Option<T>) -> Result<Option<T>, String> {
    match (front, meta) {
        (Some(a), Some(b)) if a != b => {
            Err(format!("「{key}」の値が前置きと .meta で食い違っています"))
        }
        (a, b) => Ok(a.or(b)),
    }
}

fn front_list(v: &serde_yaml_ng::Value, key: &str) -> Option<Vec<String>> {
    v.get(key).map(|_| note::list_of(v, key))
}

fn front_url(v: &serde_yaml_ng::Value) -> Option<String> {
    note::str_of(v, URL_KEY).filter(|s| !s.is_empty())
}

fn meta_url(m: &Map<String, Value>) -> Option<String> {
    m.get(URL_KEY)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn read_note(path: &Path) -> Result<Read, String> {
    let text = store::read_to_string(path).map_err(|e| e.to_string())?;
    let parts = note::split(&text);
    let v = note::front_values(parts.front)?;
    let m = read_json(&meta_path(path))?.unwrap_or_default();
    let list = |key| {
        agreed(
            key,
            front_list(&v, key),
            m.get(key).map(|x| strings(Some(x))),
        )
    };
    Ok(Read {
        id: m.get(ID_KEY).and_then(Value::as_str).map(str::to_owned),
        tags: list("tags")?.unwrap_or_default(),
        memo: String::new(),
        url: agreed(URL_KEY, front_url(&v), meta_url(&m))?,
        aliases: Some(list("aliases")?.unwrap_or_default()),
        body: Some(parts.body.trim_start_matches(['\r', '\n']).to_owned()),
        added: added_of(&m),
        custom: custom_of(&m),
        deleted: trash::deleted_at(&m).is_some(),
    })
}

fn is_shortcut(path: &Path) -> bool {
    path.extension()
        .is_some_and(|x| x.eq_ignore_ascii_case(shortcut::EXT))
}

fn read_asset(path: &Path) -> Result<Read, String> {
    let m = read_json(&meta_path(path))?.unwrap_or_default();
    let text = |key| {
        m.get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    let url = if is_shortcut(path) {
        shortcut::url_of(path)
    } else {
        Some(text(URL_KEY)).filter(|s| !s.is_empty())
    };
    Ok(Read {
        id: m.get(ID_KEY).and_then(Value::as_str).map(str::to_owned),
        tags: strings(m.get("tags")),
        memo: text("memo"),
        url,
        aliases: None,
        body: None,
        added: added_of(&m),
        custom: custom_of(&m),
        deleted: trash::deleted_at(&m).is_some(),
    })
}

/// ノートの値を書く。ID は .meta に、ほかの値は front にあるものを前置きに、ないものを .meta に書き、もう一方からは消す。
fn save_note(path: &Path, id: &str, patch: &ItemPatch, front: &[String]) -> Result<(), String> {
    let text = store::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let parts = note::split(&text);
    let v = note::front_values(parts.front)?;
    let meta = meta_path(path);
    let old = read_json(&meta)?;
    let mut m = old.clone().unwrap_or_default();
    put_id(&mut m, id);
    if let Some(c) = &patch.custom {
        c.apply(&mut m);
    }
    let mut head = parts.front.unwrap_or_default().to_owned();
    let mut put = |key: &str, value: Option<Value>| {
        head = note::remove_key(&head, key);
        m.remove(key);
        match value {
            Some(x) if front.iter().any(|k| k == key) => head = note::set_key(&head, key, &x),
            Some(x) => {
                m.insert(key.into(), x);
            }
            None => {}
        }
    };
    match patch.url.as_deref().map(str::trim) {
        Some("") => put(URL_KEY, None),
        Some(url) => put(URL_KEY, Some(json!(url))),
        None => {}
    }
    for (key, diff) in [("tags", &patch.tags), ("aliases", &patch.aliases)] {
        if let Some(d) = diff {
            let now = front_list(&v, key)
                .or_else(|| old.as_ref()?.get(key).map(|x| strings(Some(x))))
                .unwrap_or_default();
            put(key, Some(json!(d.apply(now))));
        }
    }
    if old.as_ref() != Some(&m) {
        write_json(&meta, &m)?;
    }
    let lead = |s: &str| s.trim_start_matches(['\r', '\n']).to_owned();
    let new = if head.is_empty() {
        match &patch.body {
            Some(b) => lead(b),
            None if parts.front.is_none() => parts.body.to_owned(),
            None => lead(parts.body),
        }
    } else {
        let body = match &patch.body {
            Some(b) => format!("\n{}", lead(b)),
            None if parts.front.is_none() => format!("\n{}", parts.body),
            None => parts.body.to_owned(),
        };
        note::join(&head, &body)
    };
    if new != text {
        write_file(path, new)?;
    }
    Ok(())
}

fn save_asset(path: &Path, id: &str, patch: &ItemPatch) -> Result<(), String> {
    let url = patch.url.as_deref().map(str::trim);
    if let Some(url) = url
        && is_shortcut(path)
    {
        let old = store::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
        write_file(path, shortcut::with_url(&old, url)?)?;
    }
    let meta = meta_path(path);
    let mut m = read_json(&meta)?.unwrap_or_default();
    put_id(&mut m, id);
    if let Some(c) = &patch.custom {
        c.apply(&mut m);
    }
    if let Some(d) = &patch.tags {
        let tags = d.apply(strings(m.get("tags")));
        m.insert("tags".into(), json!(tags));
    }
    if let Some(s) = &patch.memo {
        m.insert("memo".into(), json!(s));
    }
    match url {
        _ if is_shortcut(path) => {}
        Some("") => {
            m.remove(URL_KEY);
        }
        Some(url) => {
            m.insert(URL_KEY.into(), json!(url));
        }
        None => {}
    }
    write_json(&meta, &m)
}

fn read_tag_covers_at(root: &Path, problems: &mut Vec<String>) -> Map<String, Value> {
    let tags_dir = root.join(STATE_DIR).join(TAGS_DIR);
    let path = tags_dir.join(TAG_INDEX);
    let index = read_json(&path).unwrap_or_else(|e| {
        problems.push(format!("{}: {e}", path.display()));
        None
    });
    let mut covers = Map::new();
    for (tag, id) in index.unwrap_or_default() {
        match id.as_str().filter(|id| check_name(id).is_ok()) {
            Some(id) => {
                let (cover, _) = cover::read(&tags_dir.join(id), problems);
                covers.insert(tag, cover);
            }
            None => problems.push(format!(
                "{}: タグ「{tag}」の ID の読み込みに失敗しました",
                path.display()
            )),
        }
    }
    covers
}
