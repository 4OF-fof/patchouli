//! CLI を PATH に登録し、skill を書き出し、拡張機能から呼べるよう Native Messaging のホストを登録する。

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::json;

use patchouli_core::{Core, settings};
use patchouli_proto::NATIVE_HOST as HOST;
use patchouli_proto::ops as list;

const CLI: &str = if cfg!(windows) {
    "patchouli-cli.exe"
} else {
    "patchouli-cli"
};
/// PATH に置くコマンドの名前。
const COMMAND: &str = if cfg!(windows) {
    "patchouli.exe"
} else {
    "patchouli"
};
/// CLI の写しの隣に置く、アプリの場所を書いたファイル。CLI がアプリを起動するときに読む。
const APP_PATH: &str = "app-path";
const SKILL: &str = include_str!("SKILL.md");
const SKILL_DIR: &str = "patchouli";
const SKILL_FILE: &str = "SKILL.md";
/// 登録しなくても接続できる拡張機能。Firefox 版と Chrome 版のクリッパーの ID。
const BUILT_IN_EXTENSIONS: &[&str] = &[
    "patchouli-clipper@4of.dev",
    "coglbafanhooeljjedebgdjffljkohnb",
];

fn err(p: &Path) -> impl Fn(std::io::Error) -> String + '_ {
    move |e| format!("{}: {e}", p.display())
}

/// アプリと一緒に入れた CLI。
pub fn cli() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let p = exe.parent()?.join(CLI);
    p.is_file().then(|| patchouli_core::library::dunce(p))
}

fn need_cli() -> Result<PathBuf, String> {
    cli().ok_or_else(|| format!("CLI（{CLI}）が見つかりません"))
}

fn home(_core: &Core) -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "ホームフォルダが見つかりません".to_owned())
}

/// PATH に足すフォルダ。Windows はアプリのフォルダごと PATH に入れずに済むよう、CLI だけを写す。
pub fn path_dir(core: &Core) -> Result<PathBuf, String> {
    path_dir_in(&core.paths().data)
}

fn path_dir_in(data: &Path) -> Result<PathBuf, String> {
    if cfg!(windows) {
        Ok(data.join("bin"))
    } else {
        dirs::home_dir()
            .map(|h| h.join(".local").join("bin"))
            .ok_or_else(|| "ホームフォルダが見つかりません".to_owned())
    }
}

pub fn command(core: &Core) -> Result<PathBuf, String> {
    Ok(path_dir(core)?.join(COMMAND))
}

pub fn set_path(core: &Core, on: bool) -> Result<(), String> {
    let dir = path_dir(core)?;
    if on {
        place_command(core, &need_cli()?)?;
        #[cfg(windows)]
        windows::add_path(&dir)?;
    } else {
        #[cfg(windows)]
        windows::remove_path(&dir)?;
        remove_command(core)?;
    }
    settings::update_remote(core, |r| {
        r.path = on;
        Ok(())
    })?;
    // skill に書くコマンドの呼び方が変わる
    refresh_skills(core)
}

#[cfg(windows)]
fn place_command(core: &Core, cli: &Path) -> Result<(), String> {
    let dir = path_dir(core)?;
    fs::create_dir_all(&dir).map_err(err(&dir))?;
    let to = dir.join(COMMAND);
    let same = |a: &Path, b: &Path| {
        let (Ok(a), Ok(b)) = (fs::metadata(a), fs::metadata(b)) else {
            return false;
        };
        a.len() == b.len() && a.modified().ok() == b.modified().ok()
    };
    if !same(cli, &to) {
        fs::copy(cli, &to).map_err(err(&to))?;
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let at = dir.join(APP_PATH);
    fs::write(&at, exe.to_string_lossy().as_bytes()).map_err(err(&at))
}

#[cfg(not(windows))]
fn place_command(core: &Core, cli: &Path) -> Result<(), String> {
    let dir = path_dir(core)?;
    fs::create_dir_all(&dir).map_err(err(&dir))?;
    let to = dir.join(COMMAND);
    match fs::read_link(&to) {
        Ok(p) if p == cli => return Ok(()),
        Ok(_) => fs::remove_file(&to).map_err(err(&to))?,
        Err(_) if to.exists() => return Err(format!("{} はすでに存在します", to.display())),
        Err(_) => {}
    }
    std::os::unix::fs::symlink(cli, &to).map_err(err(&to))
}

fn remove_command(core: &Core) -> Result<(), String> {
    remove_command_in(&path_dir(core)?)
}

fn remove_command_in(dir: &Path) -> Result<(), String> {
    let to = dir.join(COMMAND);
    if cfg!(windows) {
        for p in [to, dir.join(APP_PATH)] {
            if p.exists() {
                fs::remove_file(&p).map_err(err(&p))?;
            }
        }
        let _ = fs::remove_dir(dir);
    } else if fs::read_link(&to).is_ok() {
        fs::remove_file(&to).map_err(err(&to))?;
    }
    Ok(())
}

#[cfg(windows)]
mod windows {
    use std::path::Path;

    use winreg::RegKey;
    use winreg::RegValue;
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, RegType};

    const ENV: &str = "Environment";

    fn read(key: &RegKey) -> (String, RegType) {
        match key.get_raw_value("Path") {
            Ok(v) => {
                let wide: Vec<u16> = v
                    .bytes
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|c| u16::from_le_bytes(*c))
                    .collect();
                let s = String::from_utf16_lossy(&wide);
                (s.trim_end_matches('\0').to_owned(), v.vtype)
            }
            Err(_) => (String::new(), RegType::REG_EXPAND_SZ),
        }
    }

    fn write(key: &RegKey, s: &str, vtype: RegType) -> Result<(), String> {
        let bytes: Vec<u8> = s
            .encode_utf16()
            .chain([0])
            .flat_map(u16::to_le_bytes)
            .collect();
        key.set_raw_value(
            "Path",
            &RegValue {
                bytes: bytes.into(),
                vtype,
            },
        )
        .map_err(|e| format!("ユーザーの PATH を書き換えられませんでした：{e}"))?;
        broadcast();
        Ok(())
    }

    fn open() -> Result<RegKey, String> {
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(ENV, KEY_READ | KEY_WRITE)
            .map_err(|e| format!("ユーザーの PATH を読み込めませんでした：{e}"))
    }

    fn same(a: &str, dir: &Path) -> bool {
        a.trim_end_matches('\\')
            .eq_ignore_ascii_case(dir.to_string_lossy().trim_end_matches('\\'))
    }

    pub fn add_path(dir: &Path) -> Result<(), String> {
        let key = open()?;
        let (now, vtype) = read(&key);
        if now.split(';').any(|p| same(p, dir)) {
            return Ok(());
        }
        let next = if now.is_empty() || now.ends_with(';') {
            format!("{now}{}", dir.display())
        } else {
            format!("{now};{}", dir.display())
        };
        write(&key, &next, vtype)
    }

    pub fn remove_path(dir: &Path) -> Result<(), String> {
        let key = open()?;
        let (now, vtype) = read(&key);
        let kept: Vec<&str> = now.split(';').filter(|p| !same(p, dir)).collect();
        let next = kept.join(";");
        if next == now {
            return Ok(());
        }
        write(&key, &next, vtype)
    }

    /// 開いている端末やエクスプローラーに、環境変数が変わったことを知らせる。
    fn broadcast() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
        };
        let name: Vec<u16> = "Environment".encode_utf16().chain([0]).collect();
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                name.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                5000,
                std::ptr::null_mut(),
            );
        }
    }

    pub fn set_host(keys: &[&str], host: &str, manifest: Option<&Path>) -> Result<(), String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        for k in keys {
            let path = format!(r"{k}\NativeMessagingHosts\{host}");
            match manifest {
                Some(m) => {
                    let (key, _) = hkcu
                        .create_subkey(&path)
                        .map_err(|e| format!(r"HKCU\{path}: {e}"))?;
                    key.set_value("", &m.to_string_lossy().into_owned())
                        .map_err(|e| format!(r"HKCU\{path}: {e}"))?;
                }
                None => {
                    let _ = hkcu.delete_subkey_all(&path);
                }
            }
        }
        Ok(())
    }
}

/// Chromium 系の拡張機能の ID は、a〜p の 32 文字。
pub fn chromium_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b))
}

pub fn valid_extension(id: &str) -> bool {
    chromium_id(id)
        || (!id.is_empty()
            && id.len() <= 200
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "@.-_{}".contains(c)))
}

/// 接続を認める拡張機能。組み込みの ID と、設定で登録した ID。
pub fn allowed_extensions(core: &Core) -> Result<Vec<String>, String> {
    let mut ids: Vec<String> = BUILT_IN_EXTENSIONS
        .iter()
        .map(|id| (*id).to_owned())
        .collect();
    for id in settings::remote(core)?.extensions {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    Ok(ids)
}

#[derive(Clone, Copy)]
enum Family {
    Chromium,
    Firefox,
}

impl Family {
    fn file(self) -> &'static str {
        match self {
            Family::Chromium => "chromium.json",
            Family::Firefox => "firefox.json",
        }
    }

    #[cfg(windows)]
    fn keys(self) -> &'static [&'static str] {
        match self {
            Family::Chromium => &[
                r"Software\Google\Chrome",
                r"Software\Microsoft\Edge",
                r"Software\Chromium",
                r"Software\BraveSoftware\Brave-Browser",
            ],
            Family::Firefox => &[r"Software\Mozilla"],
        }
    }

    /// ブラウザごとの、ホストの置き場。ブラウザの設定のフォルダがあるものだけを使う。
    #[cfg(not(windows))]
    fn dirs(self, home: &Path) -> Vec<PathBuf> {
        let roots: &[&str] = match (self, cfg!(target_os = "macos")) {
            (Family::Chromium, true) => &[
                "Library/Application Support/Google/Chrome",
                "Library/Application Support/Microsoft Edge",
                "Library/Application Support/Chromium",
                "Library/Application Support/BraveSoftware/Brave-Browser",
            ],
            (Family::Firefox, true) => &["Library/Application Support/Mozilla"],
            (Family::Chromium, false) => &[
                ".config/google-chrome",
                ".config/microsoft-edge",
                ".config/chromium",
                ".config/BraveSoftware/Brave-Browser",
            ],
            (Family::Firefox, false) => &[".mozilla"],
        };
        let sub = match (self, cfg!(target_os = "macos")) {
            (Family::Firefox, false) => "native-messaging-hosts",
            _ => "NativeMessagingHosts",
        };
        roots
            .iter()
            .map(|r| home.join(r))
            .filter(|r| r.is_dir())
            .map(|r| r.join(sub))
            .collect()
    }
}

fn native_dir(core: &Core) -> Result<PathBuf, String> {
    Ok(core.paths().config.join("native-messaging"))
}

/// 接続を認める拡張機能に合わせて、ホストの記述を書き直す。拡張機能がなくなった系統は登録を解除する。
pub fn write_hosts(core: &Core) -> Result<(), String> {
    let ids = allowed_extensions(core)?;
    let dir = native_dir(core)?;
    for family in [Family::Chromium, Family::Firefox] {
        let mine: Vec<&String> = ids
            .iter()
            .filter(|id| chromium_id(id) == matches!(family, Family::Chromium))
            .collect();
        let file = dir.join(family.file());
        if mine.is_empty() {
            register(core, family, None)?;
            if file.exists() {
                fs::remove_file(&file).map_err(err(&file))?;
            }
            continue;
        }
        let mut m = json!({
            "name": HOST,
            "description": "Patchouli",
            "path": need_cli()?,
            "type": "stdio",
        });
        match family {
            Family::Chromium => {
                m["allowed_origins"] = json!(
                    mine.iter()
                        .map(|id| format!("chrome-extension://{id}/"))
                        .collect::<Vec<_>>()
                );
            }
            Family::Firefox => m["allowed_extensions"] = json!(mine),
        }
        fs::create_dir_all(&dir).map_err(err(&dir))?;
        let text = serde_json::to_string_pretty(&m).map_err(|e| e.to_string())?;
        fs::write(&file, text).map_err(err(&file))?;
        register(core, family, Some(&file))?;
    }
    Ok(())
}

#[cfg(windows)]
fn register(_core: &Core, family: Family, manifest: Option<&Path>) -> Result<(), String> {
    windows::set_host(family.keys(), HOST, manifest)
}

#[cfg(not(windows))]
fn register(core: &Core, family: Family, manifest: Option<&Path>) -> Result<(), String> {
    for d in family.dirs(&home(core)?) {
        let to = d.join(format!("{HOST}.json"));
        match manifest {
            Some(m) => {
                fs::create_dir_all(&d).map_err(err(&d))?;
                fs::copy(m, &to).map_err(err(&to))?;
            }
            None if to.exists() => fs::remove_file(&to).map_err(err(&to))?,
            None => {}
        }
    }
    Ok(())
}

pub fn skill_candidates(core: &Core) -> Result<Vec<PathBuf>, String> {
    let h = home(core)?;
    Ok([".claude", ".codex", ".agents"]
        .iter()
        .map(|d| h.join(d).join("skills"))
        .collect())
}

pub fn skill_installed(dir: &Path) -> bool {
    dir.join(SKILL_DIR).join(SKILL_FILE).is_file()
}

fn skill_text(core: &Core) -> Result<String, String> {
    let r = settings::remote(core)?;
    let command = if r.path {
        "patchouli".to_owned()
    } else {
        let p = need_cli()?.to_string_lossy().into_owned();
        if p.contains(' ') {
            format!("\"{p}\"")
        } else {
            p
        }
    };
    Ok(SKILL
        .replace("{{command}}", &command)
        .replace("{{reference}}", list::reference(&command).trim_end()))
}

fn write_skill(core: &Core, dir: &Path) -> Result<(), String> {
    let d = dir.join(SKILL_DIR);
    fs::create_dir_all(&d).map_err(err(&d))?;
    let f = d.join(SKILL_FILE);
    fs::write(&f, skill_text(core)?).map_err(err(&f))
}

pub fn install_skill(core: &Core, dir: &Path) -> Result<(), String> {
    write_skill(core, dir)?;
    settings::update_remote(core, |r| {
        if !r.skills.iter().any(|d| d == dir) {
            r.skills.push(dir.to_owned());
        }
        Ok(())
    })
}

pub fn remove_skill(core: &Core, dir: &Path) -> Result<(), String> {
    let d = dir.join(SKILL_DIR);
    let f = d.join(SKILL_FILE);
    if f.exists() {
        fs::remove_file(&f).map_err(err(&f))?;
    }
    let _ = fs::remove_dir(&d);
    settings::update_remote(core, |r| {
        r.skills.retain(|x| x != dir);
        Ok(())
    })
}

fn refresh_skills(core: &Core) -> Result<(), String> {
    for d in settings::remote(core)?.skills {
        if skill_installed(&d) {
            write_skill(core, &d)?;
        }
    }
    Ok(())
}

/// アンインストールの前に、PATH と Native Messaging の登録を外す。設定は書き換えないので、入れ直すと refresh で戻る。
/// skill は利用者が選んだフォルダに書いたものなので残す。
pub fn unregister(data: &Path) -> Result<(), String> {
    let dir = path_dir_in(data)?;
    #[cfg(windows)]
    windows::remove_path(&dir)?;
    remove_command_in(&dir)?;
    for family in [Family::Chromium, Family::Firefox] {
        unregister_host(family)?;
    }
    Ok(())
}

#[cfg(windows)]
fn unregister_host(family: Family) -> Result<(), String> {
    windows::set_host(family.keys(), HOST, None)
}

#[cfg(not(windows))]
fn unregister_host(family: Family) -> Result<(), String> {
    let home = dirs::home_dir().ok_or("ホームフォルダが見つかりません")?;
    for d in family.dirs(&home) {
        let to = d.join(format!("{HOST}.json"));
        if to.exists() {
            fs::remove_file(&to).map_err(err(&to))?;
        }
    }
    Ok(())
}

/// 起動したとき。アプリを更新したあとも、写した CLI・ホストの記述・skill が新しいものになるよう書き直す。
pub fn refresh(core: &Core) {
    let Ok(r) = settings::remote(core) else {
        return;
    };
    if r.path
        && cfg!(windows)
        && let Some(cli) = cli()
    {
        let placed = place_command(core, &cli);
        // アンインストールで外した PATH を、入れ直したら戻す
        #[cfg(windows)]
        let placed = placed.and_then(|()| windows::add_path(&path_dir(core)?));
        if let Err(e) = placed {
            log::warn!("PATH に置いた CLI を新しくできない: {e}");
        }
    }
    if let Err(e) = write_hosts(core) {
        log::warn!("Native Messaging のホストを登録し直せない: {e}");
    }
    if let Err(e) = refresh_skills(core) {
        log::warn!("skill を書き直せない: {e}");
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPlace {
    dir: PathBuf,
    installed: bool,
    /// 候補として出す場所か。ほかは利用者が選択したフォルダ
    suggested: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// コアと一緒に入れた CLI。見つからなければ None
    cli: Option<PathBuf>,
    /// PATH に置くコマンド
    command: PathBuf,
    path: bool,
    host: &'static str,
    skills: Vec<SkillPlace>,
    extensions: Vec<String>,
    /// CLI の既定のライブラリの ID
    library: Option<String>,
}

/// コアの窓の「設定」に出す、CLI・skill・拡張機能の登録の様子。
pub fn status(core: &Core) -> Result<Status, String> {
    let r = settings::remote(core)?;
    let suggested = skill_candidates(core)?;
    let mut skills: Vec<SkillPlace> = suggested
        .iter()
        .map(|d| SkillPlace {
            installed: skill_installed(d),
            dir: d.clone(),
            suggested: true,
        })
        .collect();
    for d in r.skills.iter().filter(|d| !suggested.contains(d)) {
        skills.push(SkillPlace {
            installed: skill_installed(d),
            dir: d.clone(),
            suggested: false,
        });
    }
    Ok(Status {
        cli: cli(),
        command: command(core)?,
        path: r.path,
        host: HOST,
        skills,
        extensions: r.extensions,
        library: r.library,
    })
}

pub fn set_extension(core: &Core, id: &str, on: bool) -> Result<(), String> {
    let id = id.trim().to_owned();
    if on && !valid_extension(&id) {
        return Err(format!("「{id}」は拡張機能の ID として使用できません"));
    }
    settings::update_remote(core, |r| {
        if on {
            if !r.extensions.contains(&id) {
                r.extensions.push(id.clone());
            }
        } else {
            r.extensions.retain(|x| x != &id);
            r.clients.retain(|c| c.key != format!("extension:{id}"));
        }
        Ok(())
    })?;
    write_hosts(core)
}
