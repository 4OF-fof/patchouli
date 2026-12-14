//! 窓のプロセスを 1 つにする。最初のプロセスが自分用のパイプで待ち受け、あとから起動したプロセスは
//! そこへ「窓を出す」を送って終える。名前は開発版と本番で分ける。

use std::io::{self, BufRead, BufReader, Write};
use std::path::PathBuf;

use interprocess::local_socket::{
    GenericFilePath, GenericNamespaced, Listener, ListenerOptions, Name, Stream, prelude::*,
};

use crate::shell::{Msg, Sender};

const PIPE: &str = if cfg!(debug_assertions) {
    "patchouli-window-debug"
} else {
    "patchouli-window"
};

const SHOW: &str = "show";
/// インストーラーが入れ替える前に送る。コアを止めたあとで、窓のプロセスも終える。
const EXIT: &str = "exit";

fn name() -> io::Result<Name<'static>> {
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

pub enum Claim {
    /// 最初のプロセス。待ち受けを作れなければ None のまま動く。
    First(Option<Listener>),
    /// ほかのプロセスが動いていた。
    Running,
}

fn tell(show: bool) -> bool {
    let Ok(name) = name() else { return false };
    let Ok(mut s) = Stream::connect(name) else {
        return false;
    };
    if show {
        crate::os::allow_foreground();
    }
    let line = if show { SHOW } else { "" };
    let _ = s.write_all(format!("{line}\n").as_bytes());
    let _ = s.flush();
    true
}

/// 動いているプロセスがあれば、show なら窓を出させて Running を返す。
pub fn claim(show: bool) -> Claim {
    for _ in 0..2 {
        if tell(show) {
            return Claim::Running;
        }
        let Ok(n) = name() else { break };
        match ListenerOptions::new().name(n).create_sync() {
            Ok(l) => return Claim::First(Some(l)),
            Err(e) if e.kind() == io::ErrorKind::AddrInUse => {
                if cfg!(windows) {
                    continue;
                }
                // Unix では、落ちたプロセスのソケットのファイルが残っていることがある。つながらなかったので上書きする。
                let Ok(n) = name() else { break };
                if let Ok(l) = ListenerOptions::new()
                    .name(n)
                    .try_overwrite(true)
                    .create_sync()
                {
                    return Claim::First(Some(l));
                }
            }
            Err(_) => break,
        }
    }
    Claim::First(None)
}

/// 待ち受けを裏のスレッドで回す。受けるまで眠っている。
pub fn serve(listener: Listener, tx: Sender) {
    let _ = std::thread::Builder::new()
        .name("patchouli-single".into())
        .spawn(move || {
            for conn in listener.incoming() {
                let Ok(conn) = conn else { continue };
                let mut line = String::new();
                if BufReader::new(conn).read_line(&mut line).is_err() {
                    continue;
                }
                let msg = match line.trim() {
                    SHOW => Msg::Show {
                        section: None,
                        target: None,
                    },
                    EXIT => Msg::Exit,
                    _ => continue,
                };
                if tx.unbounded_send(msg).is_err() {
                    return;
                }
            }
        });
}
