//! 秘匿ライブラリの鍵。ライブラリのフォルダの .patchouli/secret.json に、パスワードで包んだ鍵を平文の見出しとして置く。
//!
//! 中身を暗号化する鍵はライブラリを作るときに 1 つ作り、パスワードを変えても作り直さない。
//! 「この PC で覚える」を選ぶと、鍵を OS の資格情報の保管庫に入れ、次からはパスワードを聞かずに開く。

use std::fs;
use std::path::{Path, PathBuf};

use age::secrecy::{ExposeSecret, SecretString};
use age::x25519;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};

use super::{db, vault};

const STATE_DIR: &str = ".patchouli";
const HEADER: &str = "secret.json";
const VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Header {
    version: u32,
    /// ライブラリの形式の版（library::identity::FORMAT）。書いていないものは古い形式として扱う
    #[serde(default)]
    pub format: u64,
    pub id: String,
    pub name: String,
    recipient: String,
    /// パスワードで暗号化した鍵（age の形式）
    key: String,
}

/// 見出しを置く場所。暗号化しない。
fn header_path(root: &Path) -> PathBuf {
    root.join(STATE_DIR).join(HEADER)
}

/// 秘匿ライブラリのフォルダか。
pub fn is_secret(root: &Path) -> bool {
    header_path(root).is_file()
}

pub fn header(root: &Path) -> Result<Option<Header>, String> {
    let path = header_path(root);
    let text = match fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    let h: Header = serde_json::from_str(&text)
        .map_err(|e| format!("{}: 読み込みに失敗しました：{e}", path.display()))?;
    if h.version != VERSION {
        return Err(format!(
            "{}: このバージョンのアプリでは開けない秘匿ライブラリです",
            path.display()
        ));
    }
    Ok(Some(h))
}

fn write_header(root: &Path, h: &Header) -> Result<(), String> {
    let path = header_path(root);
    let dir = root.join(STATE_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let text = serde_json::to_string_pretty(h).map_err(|e| e.to_string())? + "\n";
    let tmp = vault::temp_beside(&path);
    fs::write(&tmp, text)
        .and_then(|()| fs::rename(&tmp, &path))
        .map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("{}: {e}", path.display())
        })
}

/// 名前を変える。名前は暗号化しないので、鍵がなくても変えられる。
pub fn rename(root: &Path, name: &str) -> Result<Header, String> {
    let mut h = header(root)?.ok_or("秘匿ライブラリではありません")?;
    h.name = name.to_owned();
    write_header(root, &h)?;
    Ok(h)
}

/// プラグインの値（プラグインの ID/キー）と重ならないよう、「/」でなく「:」で区切る。
fn keyring_user(id: &str) -> String {
    format!("library:{id}")
}

fn remember(id: &str, key: Option<&x25519::Identity>) -> Result<(), String> {
    let secret = key.map(x25519::Identity::to_string);
    crate::secret::set_entry(
        &keyring_user(id),
        secret.as_ref().map_or("", |s| s.expose_secret()),
    )
}

fn mount(root: &Path, h: &Header, key: x25519::Identity) -> Result<(), String> {
    if key.to_public().to_string() != h.recipient {
        return Err("鍵がこのライブラリのものではありません".into());
    }
    vault::mount(vault::Vault::new(root.to_owned(), key));
    Ok(())
}

/// 新しい秘匿ライブラリを作る。root は、まだないか空のフォルダ。
pub fn create(root: &Path, name: &str, password: &str, keep: bool) -> Result<Header, String> {
    if password.is_empty() {
        return Err("パスワードを入力してください".into());
    }
    match fs::read_dir(root).map(|mut d| d.next().is_none()) {
        Ok(false) => {
            return Err(format!(
                "{}: 空のフォルダを選択してください",
                root.display()
            ));
        }
        Ok(true) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(root).map_err(|e| format!("{}: {e}", root.display()))?;
        }
        Err(e) => return Err(format!("{}: {e}", root.display())),
    }
    let key = x25519::Identity::generate();
    let wrapped = age::encrypt(
        &age::scrypt::Recipient::new(SecretString::from(password.to_owned())),
        key.to_string().expose_secret().as_bytes(),
    )
    .map_err(|e| format!("鍵の暗号化に失敗しました：{e}"))?;
    let h = Header {
        version: VERSION,
        format: crate::library::identity::FORMAT,
        id: uuid::Uuid::new_v4().simple().to_string(),
        name: name.to_owned(),
        recipient: key.to_public().to_string(),
        key: STANDARD.encode(wrapped),
    };
    write_header(root, &h)?;
    if keep {
        remember(&h.id, Some(&key))?;
    }
    mount(root, &h, key)?;
    Ok(h)
}

/// パスワードで開く。keep なら鍵を覚え、そうでなければ覚えていた鍵を消す。
pub fn unlock(root: &Path, password: &str, keep: bool) -> Result<(), String> {
    let h = header(root)?.ok_or("秘匿ライブラリではありません")?;
    let wrapped = STANDARD
        .decode(&h.key)
        .map_err(|_| "鍵が破損しています".to_owned())?;
    let secret = age::decrypt(
        &age::scrypt::Identity::new(SecretString::from(password.to_owned())),
        &wrapped,
    )
    .map_err(|e| match e {
        age::DecryptError::DecryptionFailed | age::DecryptError::NoMatchingKeys => {
            "パスワードが正しくありません".to_owned()
        }
        e => format!("鍵の復号に失敗しました：{e}"),
    })?;
    let key: x25519::Identity = String::from_utf8(secret)
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .ok_or("鍵が破損しています")?;
    remember(&h.id, keep.then_some(&key))?;
    mount(root, &h, key)
}

/// 覚えていて、このライブラリに合う鍵。
fn remembered(root: &Path) -> Option<(Header, x25519::Identity)> {
    let h = header(root).ok()??;
    let secret = crate::secret::get_entry(&keyring_user(&h.id))?;
    let key: x25519::Identity = secret.trim().parse().ok()?;
    (key.to_public().to_string() == h.recipient).then_some((h, key))
}

/// 秘匿ライブラリで、鍵を開いておらず、この PC にも覚えていない。開くにはパスワードが要る。
pub fn locked(root: &Path) -> bool {
    is_secret(root) && !vault::mounted(root) && remembered(root).is_none()
}

/// 覚えていた鍵で開く。覚えていなければ false。
pub fn unlock_remembered(root: &Path) -> Result<bool, String> {
    let Some((h, key)) = remembered(root) else {
        return Ok(false);
    };
    mount(root, &h, key)?;
    Ok(true)
}

/// 書き戻してから、鍵を手放す。
pub fn lock(root: &Path) {
    db::close(root);
    vault::unmount(root);
}

/// 覚えていた鍵を消す。
pub fn forget(root: &Path) -> Result<(), String> {
    match header(root)? {
        Some(h) => remember(&h.id, None),
        None => Ok(()),
    }
}
