//! コアとアプリ・CLI・コアの窓をつなぐ口の決まり。コア・CLI・コアの窓が同じものを読む。
//!
//! パイプの上では、1 行に 1 つの JSON で JSON-RPC 2.0 をやり取りする。最初の要求は [`HELLO`] で、
//! 許した権限の操作だけを受け付ける。コアからの知らせは id のない `event` の通知で送る。
//! 操作と知らせの中身は `docs/core-protocol.md` に書く。

pub mod client;
pub mod locate;
pub mod ops;
pub mod time;

use std::io;
use std::path::PathBuf;

use interprocess::local_socket::{GenericFilePath, GenericNamespaced, Name, prelude::*};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 口の版。メジャーが違えば接続を断り、マイナーだけが違えば hello が返す操作の一覧で確かめる。
pub const PROTOCOL: (u32, u32) = (1, 0);

pub fn protocol_text() -> String {
    format!("{}.{}", PROTOCOL.0, PROTOCOL.1)
}

/// 版の文字列のメジャー。読めなければ None。
pub fn major_of(v: &str) -> Option<u32> {
    v.split('.').next()?.trim().parse().ok()
}

/// 設定・データ・ログ・keyring・レジストリの名前。開発版は本番と同時に動かせるよう分ける。
pub const IDENT: &str = if cfg!(debug_assertions) {
    "dev.4of.patchouli.core.debug"
} else {
    "dev.4of.patchouli.core"
};

const PIPE: &str = if cfg!(debug_assertions) {
    "patchouli-core-debug"
} else {
    "patchouli-core"
};

/// Windows は名前付きパイプ、ほかは利用者ごとの一時フォルダに置くソケット。
pub fn pipe_name() -> io::Result<Name<'static>> {
    if cfg!(windows) {
        return PIPE.to_ns_name::<GenericNamespaced>();
    }
    let dir = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    dir.join(format!("{PIPE}.sock"))
        .to_fs_name::<GenericFilePath>()
        .map(Name::into_owned)
}

/// Native Messaging のホストの名前。拡張機能は、この名前でつなぐ。
pub const NATIVE_HOST: &str = if cfg!(debug_assertions) {
    "dev.4of.patchouli.core.debug"
} else {
    "dev.4of.patchouli.core"
};

pub const HELLO: &str = "hello";
/// hello の前でも受け付ける。二重に起動したときや、アプリからコアの窓を開くときに使う。
pub const WINDOW_SHOW: &str = "window.show";
/// インストーラーが入れ替える前にコアを止める。hello の前でも受け付けるが、コアと同じ実行ファイルからの接続だけ。
/// 裏の処理を止めて終え、コアと、つないでいる窓のプロセスの ID（`{ pid, windows }`）を返す。
pub const STOP: &str = "core.stop";
pub const SUBSCRIBE: &str = "subscribe";

/// 名乗る口の種類。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClientKind {
    App,
    Cli,
    Extension,
    /// コアの窓とトレイ。インストールした窓の実行ファイルかをコアが確かめる
    Window,
}

/// JSON-RPC のエラーの番号。
pub mod code {
    pub const PARSE_ERROR: i64 = -32700;
    pub const INVALID: i64 = -32600;
    pub const NOT_FOUND: i64 = -32601;
    pub const FAILED: i64 = -32000;
    pub const DENIED: i64 = -32001;
    /// 口のメジャーの版が違う
    pub const PROTOCOL: i64 = -32002;
    /// 確かめが要る。data に何を確かめるかが入る（削除済みと同じ名前など）
    pub const CONFIRM: i64 = -32003;
    /// ライブラリが開いていない・秘匿ライブラリが閉じている
    pub const CLOSED: i64 = -32004;
    /// パスワードが要る。data の wrong は、渡したパスワードが違っていたか
    pub const PASSWORD: i64 = -32005;
}

/// 許せる権限。「対象.操作」で書く。並びは窓に出す順。
pub const PERMISSIONS: [&str; 13] = [
    "item.read",
    "note.read",
    "asset.read",
    "ai.search",
    "item.write",
    "note.create",
    "note.write",
    "asset.create",
    "cookie.send",
    "asset.write",
    "item.delete",
    "settings.read",
    "settings.write",
];

/// hello では求めても許さず、permissions.request でだけ求められる権限。使うときに確かめる。
pub const ON_REQUEST: [&str; 1] = ["cookie.send"];

pub fn permission_label(p: &str) -> &str {
    match p {
        "item.read" => "名前・タグなどの情報を読み取り",
        "note.read" => "ノートの本文を読み取り",
        "asset.read" => "素材のファイルを読み取り",
        "ai.search" => "AI で内容の近い項目を検索",
        "item.write" => "名前・タグ・フォルダを変更",
        "note.create" => "ノートを作成",
        "note.write" => "ノートの本文を書き換え",
        "asset.create" => "素材を追加",
        "cookie.send" => "ブラウザの Cookie でファイルを取得",
        "asset.write" => "素材のファイルを置き換え",
        "item.delete" => "項目・フォルダを削除",
        "settings.read" => "コアの設定を読み取り",
        "settings.write" => "コアの設定を変更",
        _ => p,
    }
}

/// 知らない名前の権限を落とす。並びは PERMISSIONS の順にする。
pub fn known_permissions(list: &[String]) -> Vec<String> {
    PERMISSIONS
        .iter()
        .filter(|p| list.iter().any(|x| x == *p))
        .map(|p| (*p).to_owned())
        .collect()
}

/// ディスクの場所を入れる欄。hello で paths を求めて許された口に、秘匿でないライブラリの分だけ渡す。
/// ほかの口へはコアが取り除いてから送る。場所を返すときはこの名前の欄に入れる。
pub const PATH_KEYS: [&str; 4] = ["filePath", "thumbPath", "standardThumbPath", "rootPath"];

/// 項目の、アプリごとの値を入れる欄。
pub const CUSTOM_KEY: &str = "custom";

/// v の中の PATH_KEYS の欄をすべて取り除く。アプリごとの値はアプリが書いたままを渡す。
pub fn strip_paths(v: &mut Value) {
    match v {
        Value::Object(m) => {
            for k in PATH_KEYS {
                m.remove(k);
            }
            m.iter_mut()
                .filter(|(k, _)| *k != CUSTOM_KEY)
                .for_each(|(_, v)| strip_paths(v));
        }
        Value::Array(a) => a.iter_mut().for_each(strip_paths),
        _ => {}
    }
}

/// コアからの知らせの名前。アプリは subscribe で購読し、コアの窓にはすべて届く。
/// data の形は docs/core-protocol.md の「知らせ」に書く。
pub mod event {
    /// 項目とフォルダが変わった
    pub const LIBRARY_CHANGED: &str = "library.changed";
    /// ライブラリを開いた・閉じた・名前が変わったなど
    pub const LIBRARIES_CHANGED: &str = "libraries.changed";
    pub const TRASH_CHANGED: &str = "trash.changed";
    /// サムネイルができた・作れなかった
    pub const THUMBNAIL: &str = "thumbnail";
    /// 裏の処理の待ちと進み具合
    pub const WORK: &str = "work";
    /// 知らせ。購読したアプリがなければコアの窓が Popup で出す
    pub const NOTICE: &str = "notice";
    /// ノートの同時編集
    pub const NOTE_UPDATE: &str = "note.update";
    /// ほかのアプリのカーソル
    pub const NOTE_AWARENESS: &str = "note.awareness";
    /// アプリの置き場（data.*）のファイルが変わった。同じアプリの接続にだけ届く
    pub const DATA_CHANGED: &str = "data.changed";
    /// コアが終わる
    pub const STOPPING: &str = "core.stopping";

    /// ここからはコアの窓だけに届く。
    /// 接続の許可・秘匿ライブラリの解除の確認。{ id, kind, ... }
    pub const ASK: &str = "ask";
    pub const ASK_CLOSED: &str = "ask.closed";
    /// 窓を出す。{ section, target? }
    pub const WINDOW_OPEN: &str = "window.open";
    /// Popup で出す知らせ。アプリが受けなかった NOTICE。
    pub const POPUP: &str = "popup";
    pub const CLIENTS_CHANGED: &str = "clients.changed";
    pub const PLUGINS_CHANGED: &str = "plugins.changed";
    pub const AI_CHANGED: &str = "ai.changed";
    pub const SETTINGS_CHANGED: &str = "settings.changed";
}

/// コアの窓だけが使える操作。権限ではなく、窓の実行ファイルかで決める。
pub const WINDOW_METHODS: &[&str] = &[
    "core.status",
    "core.quit",
    "core.libraries",
    "core.library.open",
    "core.library.close",
    "core.library.add",
    "core.library.create",
    "core.library.createSecret",
    "core.library.rename",
    "core.library.forget",
    "core.library.reveal",
    "core.library.unlock",
    "core.clients",
    "core.client.set",
    "core.client.cut",
    "core.client.forget",
    "core.client.audit",
    "core.asks",
    "core.ask.answer",
    "core.work",
    "core.work.cancel",
    "core.work.retry",
    "core.plugins",
    "core.plugin.install",
    "core.plugin.enable",
    "core.plugin.remove",
    "core.plugin.setSetting",
    "core.plugin.setCommand",
    "core.plugin.logs",
    "core.plugin.clearLogs",
    "core.plugin.choose",
    "core.ai",
    "core.ai.set",
    "core.ai.download",
    "core.ai.cancelDownload",
    "core.ai.rebuild",
    "core.settings",
    "core.settings.set",
    "core.notices",
    "core.notice.dismiss",
    "core.setup",
    "core.setup.path",
    "core.setup.skill",
    "core.setup.extension",
];

/// コアからの知らせ。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Event {
    pub event: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub library: Option<String>,
    #[serde(default)]
    pub data: Value,
}

/// 通知の method。
pub const EVENT_METHOD: &str = "event";

/// 失敗した応答。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for RpcError {}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> RpcError {
        RpcError {
            code,
            message: message.into(),
            data: None,
        }
    }
}
