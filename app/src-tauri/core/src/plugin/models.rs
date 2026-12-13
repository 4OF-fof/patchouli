//! plugin.json の models に書いたファイルを、端末にプラグインごとにダウンロードする。
//! 置き場はライブラリと分け、同じプラグインを入れたライブラリどうしで共有する。進み具合は plugin-models で画面に知らせる。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::Core;
use crate::download::{self, Asset};

/// plugin.json の models の 1 件。
#[derive(Debug, Clone, Deserialize)]
pub struct ModelDecl {
    /// 置くときのファイル名。
    pub name: String,
    pub url: String,
    pub size: u64,
    pub sha256: String,
}

impl ModelDecl {
    fn asset(&self) -> Asset<'_> {
        Asset {
            url: &self.url,
            name: &self.name,
            size: self.size,
            sha256: &self.sha256,
        }
    }

    /// 書き方の誤り。
    pub fn problem(&self) -> Option<String> {
        let name = &self.name;
        if !super::rules().model_name_ok(name) || name.ends_with(".part") {
            Some(format!(
                "models の name「{name}」は無効です（英数字・.・_・- のファイル名で、先頭は英数字）"
            ))
        } else if !self.url.starts_with("https://") {
            Some(format!(
                "models の「{name}」の url は https:// で始めてください"
            ))
        } else if self.sha256.len() != 64 || !self.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            Some(format!(
                "models の「{name}」の sha256 には 64 桁の 16 進数を指定してください"
            ))
        } else if self.size == 0 {
            Some(format!(
                "models の「{name}」の size には 1 以上を指定してください"
            ))
        } else {
            None
        }
    }
}

static ROOT: OnceLock<PathBuf> = OnceLock::new();

/// 置き場。開発中は PATCHOULI_PLUGIN_MODEL_DIR か example/dev-plugin-models を使う。
pub fn init(app_data: &Path) {
    #[cfg(debug_assertions)]
    let dir = {
        let _ = app_data;
        crate::session::dev_path("PATCHOULI_PLUGIN_MODEL_DIR", "dev-plugin-models")
    };
    #[cfg(not(debug_assertions))]
    let dir = app_data.join("plugin-models");
    let _ = ROOT.set(dir);
}

fn dir_of(id: &str) -> Result<PathBuf, String> {
    ROOT.get()
        .map(|r| r.join(id))
        .ok_or_else(|| "モデルの保存先フォルダを用意できません".to_owned())
}

/// ダウンロードしているプラグイン → 止めるよう頼んだか・進み具合。
struct Running {
    cancel: Arc<AtomicBool>,
    progress: Option<Progress>,
    forget: bool,
}

static RUNNING: Mutex<BTreeMap<String, Running>> = Mutex::new(BTreeMap::new());

fn running() -> std::sync::MutexGuard<'static, BTreeMap<String, Running>> {
    RUNNING.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Clone, Serialize)]
pub struct Progress {
    pub file: String,
    pub done: u64,
    pub total: u64,
}

#[derive(Serialize)]
pub struct FileState {
    pub name: String,
    pub size: u64,
    pub installed: bool,
}

#[derive(Serialize)]
pub struct State {
    pub files: Vec<FileState>,
    /// これからダウンロードする大きさ。途中まで読んだものは、その分を引く。
    pub need: u64,
    pub downloading: bool,
    /// ダウンロード中の、いま読んでいるファイルの進み具合。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<Progress>,
}

pub fn state(id: &str, decls: &[ModelDecl]) -> State {
    let (downloading, progress) = {
        let run = running();
        match run.get(id) {
            Some(r) => (true, r.progress.clone()),
            None => (false, None),
        }
    };
    let dir = dir_of(id).ok();
    let at = |d: &ModelDecl| dir.as_ref().map(|r| r.join(&d.name));
    State {
        files: decls
            .iter()
            .map(|d| FileState {
                name: d.name.clone(),
                size: d.size,
                installed: at(d).is_some_and(|p| p.is_file()),
            })
            .collect(),
        need: decls
            .iter()
            .map(|d| at(d).map_or(d.size, |p| download::need(&d.asset(), &p)))
            .sum(),
        downloading,
        progress,
    }
}

/// name のファイルの場所。models にないか、ダウンロードし終えていなければ None。
pub fn path(id: &str, decls: &[ModelDecl], name: &str) -> Option<PathBuf> {
    decls.iter().find(|d| d.name == name)?;
    let p = dir_of(id).ok()?.join(name);
    p.is_file().then_some(p)
}

#[derive(Serialize)]
struct Event<'a> {
    plugin: &'a str,
    #[serde(flatten)]
    state: State,
}

fn tell(core: &Core, id: &str, decls: &[ModelDecl]) {
    core.emit(
        patchouli_proto::event::PLUGINS_CHANGED,
        serde_json::json!({ "model": Event {
            plugin: id,
            state: state(id, decls),
        } }),
    );
}

/// 終わったら、ダウンロード中の印を外して知らせる。
struct Finish<'a> {
    core: &'a Core,
    id: &'a str,
    decls: &'a [ModelDecl],
}

impl Drop for Finish<'_> {
    fn drop(&mut self) {
        let forget = running().remove(self.id).is_some_and(|r| r.forget);
        if forget && let Ok(dir) = dir_of(self.id) {
            let _ = fs::remove_dir_all(dir);
        }
        tell(self.core, self.id, self.decls);
    }
}

/// models から外したファイルと、その読みかけを消す。
fn prune(dir: &Path, decls: &[ModelDecl]) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for e in rd.flatten() {
        let name = e.file_name();
        let name = name.to_string_lossy();
        let kept = decls
            .iter()
            .any(|d| name == d.name || name.strip_suffix(".part") == Some(d.name.as_str()));
        if !kept && e.path().is_file() {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// ないものをダウンロードする。終わるまで返らない。
pub fn download(core: &Core, id: &str, decls: &[ModelDecl]) -> Result<(), String> {
    let dir = dir_of(id)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut run = running();
        if run.contains_key(id) {
            return Err("現在ダウンロード中です".into());
        }
        run.insert(
            id.to_owned(),
            Running {
                cancel: Arc::clone(&cancel),
                progress: None,
                forget: false,
            },
        );
    }
    let _finish = Finish { core, id, decls };
    tell(core, id, decls);
    prune(&dir, decls);
    let todo: Vec<(&ModelDecl, PathBuf)> = decls
        .iter()
        .map(|d| (d, dir.join(&d.name)))
        .filter(|(_, to)| !to.is_file())
        .collect();
    download::check_room(
        &dir,
        todo.iter()
            .map(|(d, to)| download::need(&d.asset(), to))
            .sum(),
    )?;
    const PROGRESS_EVERY: Duration = Duration::from_millis(100);
    let mut last: Option<Instant> = None;
    for (d, to) in todo {
        download::download(&d.asset(), &to, &cancel, &mut |p| {
            let done = p.done >= p.total;
            let emit = done || last.is_none_or(|t| t.elapsed() >= PROGRESS_EVERY);
            if let Some(r) = running().get_mut(id) {
                r.progress = Some(Progress {
                    file: p.file.to_owned(),
                    done: p.done,
                    total: p.total,
                });
            }
            if emit {
                last = Some(Instant::now());
                tell(core, id, decls);
            }
        })?;
    }
    Ok(())
}

/// ダウンロードを止める。読んだところまでは残し、次は続きから読む。
pub fn cancel(id: &str) {
    if let Some(r) = running().get(id) {
        r.cancel.store(true, Ordering::Relaxed);
    }
}

/// プラグインを消したときに、ダウンロードしたものも消す。
pub fn forget(id: &str) {
    let active = {
        let mut run = running();
        if let Some(r) = run.get_mut(id) {
            r.cancel.store(true, Ordering::Relaxed);
            r.forget = true;
            true
        } else {
            false
        }
    };
    if !active && let Ok(dir) = dir_of(id) {
        let _ = fs::remove_dir_all(dir);
    }
}
