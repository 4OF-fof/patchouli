//! プラグインの設定のうち secret の値と、秘匿ライブラリの鍵。ライブラリでなく端末ごとに、OS の資格情報の保管庫（Windows の資格情報マネージャー・macOS のキーチェーン）に入れる。

use keyring::{Entry, Error};

const SERVICE: &str = patchouli_proto::IDENT;

fn entry(user: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, user).map_err(|e| e.to_string())
}

/// 保存していないか、読めなければ None。
pub fn get_entry(user: &str) -> Option<String> {
    entry(user).ok()?.get_password().ok()
}

/// 空にすると消す。
pub fn set_entry(user: &str, value: &str) -> Result<(), String> {
    let e = entry(user)?;
    if value.is_empty() {
        match e.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(err) => Err(format!("資格情報を削除できません：{err}")),
        }
    } else {
        e.set_password(value)
            .map_err(|err| format!("資格情報を保存できません：{err}"))
    }
}

pub fn get(plugin: &str, key: &str) -> Option<String> {
    get_entry(&format!("{plugin}/{key}"))
}

pub fn set(plugin: &str, key: &str, value: &str) -> Result<(), String> {
    set_entry(&format!("{plugin}/{key}"), value)
}
