//! 画面から呼ぶコマンド。中身はコアにあり、ここでは受け渡しだけをする。

pub mod ai;
pub mod archive;
pub mod file;
pub mod library;
pub mod plugin;
pub mod shell;
pub mod thumb;

use std::collections::HashMap;

use patchouli_core::framed::Raw;

/// コアの処理を、画面とのやりとりを止めない場所で動かす。
pub async fn run<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

/// 本文とヘッダーで受け取ったものの写し。裏で使うため、リクエストから写しておく。
pub struct Owned {
    body: Vec<u8>,
    head: HashMap<String, String>,
}

impl Owned {
    /// 本文がファイルの中身でなければ失敗する。
    pub fn of(request: &tauri::ipc::Request<'_>) -> Result<Owned, String> {
        match request.body() {
            tauri::ipc::InvokeBody::Raw(_) => Ok(Owned::any(request)),
            tauri::ipc::InvokeBody::Json(_) => {
                Err("リクエスト本文がファイルの中身ではありません".into())
            }
        }
    }

    /// 本文がなければ空にする。
    pub fn any(request: &tauri::ipc::Request<'_>) -> Owned {
        let body = match request.body() {
            tauri::ipc::InvokeBody::Raw(b) => b.clone(),
            tauri::ipc::InvokeBody::Json(_) => Vec::new(),
        };
        let head = request
            .headers()
            .iter()
            .filter_map(|(k, v)| Some((k.as_str().to_owned(), v.to_str().ok()?.to_owned())))
            .collect();
        Owned { body, head }
    }

    pub fn with<T>(&self, f: impl FnOnce(Raw) -> T) -> T {
        let head = |k: &str| self.head.get(k).map(String::as_str);
        f(Raw {
            body: &self.body,
            head: &head,
        })
    }
}
