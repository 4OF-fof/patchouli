//! ログ。起動ごとに 1 つのファイルへ JSON Lines で書く。前の起動の分は、最後の 1 回を必ず残し、
//! それより前は設定（keepLogs）が有効なら 7 日分・合わせて 20 MB まで残す。
//! 秘匿ライブラリを開いているあいだは、その場所を含む文を伏せる。

use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use log::{Level, LevelFilter, Log, Metadata, Record};
use serde_json::json;

const KEEP_DAYS: u64 = 7;
const KEEP_BYTES: u64 = 20 << 20;
const EXT: &str = "jsonl";

struct Logger {
    out: Mutex<Option<BufWriter<File>>>,
}

static LOGGER: OnceLock<Logger> = OnceLock::new();
static DIR: OnceLock<PathBuf> = OnceLock::new();
/// この起動のログのファイル。
static CURRENT: OnceLock<PathBuf> = OnceLock::new();

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis())
}

/// 1970-01-01 からの日数を年・月・日にする。
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// UTC の「20261213-093000」。
fn stamp(t: SystemTime) -> String {
    let s = t.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()) as i64;
    let (y, m, d) = civil(s.div_euclid(86_400));
    let r = s.rem_euclid(86_400);
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}",
        r / 3600,
        r / 60 % 60,
        r % 60
    )
}

/// 設定を読む前に呼ぶ。前のログを片付けるのとレベルを決めるのは、設定を読んでから settle で行う。
pub fn init(dir: &Path) {
    let _ = fs::create_dir_all(dir);
    let _ = DIR.set(dir.to_owned());
    let name = format!(
        "core-{}-{}.{EXT}",
        stamp(SystemTime::now()),
        std::process::id()
    );
    let _ = CURRENT.set(dir.join(&name));
    let file = File::create(dir.join(name)).ok().map(BufWriter::new);
    let logger = LOGGER.get_or_init(|| Logger {
        out: Mutex::new(file),
    });
    if log::set_logger(logger).is_ok() {
        set_level(false);
    }
    std::panic::set_hook(Box::new(|info| {
        log::error!("落ちた: {info}");
        flush();
    }));
}

/// 設定を読んだあとに呼ぶ。設定に合わせて前のログを片付け、レベルを決める。
pub fn settle() {
    if let Some(dir) = DIR.get() {
        tidy(dir, patchouli_core::settings::keep_logs());
    }
    set_level(patchouli_core::settings::log_debug());
}

pub fn set_level(debug: bool) {
    let base = if debug {
        LevelFilter::Debug
    } else {
        LevelFilter::Info
    };
    log::set_max_level(base);
}

pub fn flush() {
    if let Some(l) = LOGGER.get()
        && let Some(w) = l
            .out
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_mut()
    {
        let _ = w.flush();
    }
}

/// 前の起動のログを片付ける。いちばん新しいものは必ず残す。
fn tidy(dir: &Path, keep: bool) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut old: Vec<(SystemTime, u64, PathBuf)> = rd
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == EXT))
        .filter(|e| CURRENT.get() != Some(&e.path()))
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            Some((m.modified().ok()?, m.len(), e.path()))
        })
        .collect();
    old.sort_by_key(|x| std::cmp::Reverse(x.0));
    let limit = SystemTime::now()
        .checked_sub(Duration::from_secs(KEEP_DAYS * 86_400))
        .unwrap_or(UNIX_EPOCH);
    let mut total = 0;
    for (i, (at, len, path)) in old.into_iter().enumerate() {
        if i == 0 {
            continue;
        }
        total += len;
        if !keep || at < limit || total > KEEP_BYTES {
            let _ = fs::remove_file(path);
        }
    }
}

/// 秘匿ライブラリの場所を含む文は、ライブラリの中身が出ないよう伏せる。
fn masked(text: String) -> String {
    let roots = patchouli_core::store::vault::roots();
    if roots.is_empty() {
        return text;
    }
    let lower = text.to_lowercase();
    let hit = roots.iter().any(|r| {
        let r = r.to_string_lossy().to_lowercase();
        lower.contains(&r) || lower.contains(&r.replace('\\', "/"))
    });
    if hit {
        "（秘匿ライブラリの中のことなので伏せた）".into()
    } else {
        text
    }
}

impl Log for Logger {
    fn enabled(&self, m: &Metadata) -> bool {
        m.level() <= log::max_level()
    }

    fn log(&self, r: &Record) {
        if !self.enabled(r.metadata()) {
            return;
        }
        // 依存クレートの細かいログは、debug でも出さない
        if r.level() > Level::Info && !r.target().starts_with("patchouli") {
            return;
        }
        let line = json!({
            "t": now_ms() as u64,
            "level": r.level().as_str(),
            "target": r.target(),
            "msg": masked(r.args().to_string()),
        });
        if cfg!(debug_assertions) {
            eprintln!("{line}");
        }
        let mut out = self.out.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(w) = out.as_mut() {
            let _ = writeln!(w, "{line}");
            let _ = w.flush();
        }
    }

    fn flush(&self) {
        flush();
    }
}
