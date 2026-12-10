//! 外からの操作の決まり。アプリと CLI の両方が読むので、std と依存クレートのほかは使わない。
//!
//! パイプの上では、1 行に 1 つの JSON で JSON-RPC 2.0 の要求と応答をやり取りする。
//! 最初の要求は hello で、名乗った口に許した権限の操作だけを受け付ける。

use std::io;
use std::path::PathBuf;

use interprocess::local_socket::{GenericFilePath, GenericNamespaced, Name, prelude::*};

const SOCKET: &str = if cfg!(debug_assertions) {
    "patchouli-debug"
} else {
    "patchouli"
};

/// Native Messaging のホストの名前。拡張機能は、この名前でつなぐ。
pub const HOST: &str = if cfg!(debug_assertions) {
    "dev.4of.patchouli.debug"
} else {
    "dev.4of.patchouli"
};

/// Windows は名前付きパイプ、ほかは利用者ごとの一時フォルダに置くソケット。
pub fn socket_name() -> io::Result<Name<'static>> {
    if cfg!(windows) {
        return SOCKET.to_ns_name::<GenericNamespaced>();
    }
    let dir = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    dir.join(format!("{SOCKET}.sock"))
        .to_fs_name::<GenericFilePath>()
        .map(Name::into_owned)
}

/// hello の前でも受け付ける要求。二重に起動したアプリが、動いているほうのウィンドウを出す。
pub const ACTIVATE: &str = "app.activate";
pub const HELLO: &str = "hello";

/// JSON-RPC のエラーの番号。
pub const PARSE_ERROR: i64 = -32700;
pub const INVALID: i64 = -32600;
pub const NOT_FOUND: i64 = -32601;
pub const DENIED: i64 = -32001;
pub const FAILED: i64 = -32000;
