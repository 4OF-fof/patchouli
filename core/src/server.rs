//! アプリ・CLI・拡張機能・コアの窓からの要求を受けるパイプ。

use std::io::{BufRead, BufReader, Write};
use std::sync::Arc;
use std::time::Duration;

use interprocess::local_socket::{ListenerOptions, Stream, prelude::*};
use patchouli_core::Core;
use patchouli_core::library::api as libraries;
use patchouli_proto::ops::{self, Reach};
use patchouli_proto::{
    ClientKind, HELLO, ON_REQUEST, PERMISSIONS, PROTOCOL, RpcError, STOP, SUBSCRIBE,
    WINDOW_METHODS, WINDOW_SHOW, code, major_of, permission_label, pipe_name, protocol_text,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::hub::{Conn, Hub, Who, rpc};
use crate::{asks, audit, content, grants, peer, setup, window};

const CLI: &str = "cli";
/// 接続を受けられなかったときに、次に受けるまで待つ長さ。
const ACCEPT_RETRY: Duration = Duration::from_millis(500);

/// ほかに動いているコアがあれば true を返す。show なら、その窓を開いてもらう。
pub fn forward_to_running(show: bool) -> bool {
    let Ok(conn) = pipe_name().and_then(Stream::connect) else {
        return false;
    };
    if !show {
        return true;
    }
    let req = json!({ "jsonrpc": "2.0", "id": 1, "method": WINDOW_SHOW });
    if (&conn).write_all(format!("{req}\n").as_bytes()).is_ok() {
        let _ = BufReader::new(&conn).read_line(&mut String::new());
    }
    true
}

pub fn start(core: &Core, hub: &Hub) -> std::io::Result<()> {
    let listener = ListenerOptions::new()
        .name(pipe_name()?)
        .try_overwrite(true)
        .create_sync()?;
    grants::load(core);
    let (core, hub) = (core.clone(), hub.clone());
    std::thread::Builder::new()
        .name("pipe".into())
        .spawn(move || {
            loop {
                match listener.accept() {
                    Ok(stream) => {
                        let pid = stream.peer_creds().ok().and_then(|c| c.pid());
                        let conn = hub.add(stream, pid);
                        let (core, hub) = (core.clone(), hub.clone());
                        let _ =
                            std::thread::Builder::new()
                                .name("client".into())
                                .spawn(move || {
                                    serve(&core, &hub, &conn);
                                    hub.remove(conn.id);
                                    if conn.who().is_some_and(|w| !w.window()) {
                                        hub.to_windows(
                                            patchouli_proto::event::CLIENTS_CHANGED,
                                            Value::Null,
                                        );
                                    }
                                    patchouli_core::notes::leave_all(&core, conn.id);
                                    patchouli_core::priority::forget(conn.id);
                                    patchouli_core::uploads::forget(conn.id);
                                });
                    }
                    Err(e) => {
                        log::warn!("接続を受けられない: {e}");
                        std::thread::sleep(ACCEPT_RETRY);
                    }
                }
            }
        })?;
    Ok(())
}

/// 接続の状態を変える操作。あとの要求がその状態で動くよう、届いた順にその場で処理する。
const IN_ORDER: [&str; 2] = [HELLO, SUBSCRIBE];

/// 要求はそれぞれ別のスレッドで動かし、終わったものから答える。長くかかる操作に同じ接続のほかの要求を待たせない。
fn serve(core: &Core, hub: &Hub, conn: &Arc<Conn>) {
    for line in BufReader::new(conn.stream()).lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(req) if IN_ORDER.contains(&req["method"].as_str().unwrap_or_default()) => {
                respond(core, hub, conn, &req)
            }
            Ok(req) => {
                let (core, hub, conn) = (core.clone(), hub.clone(), Arc::clone(conn));
                std::thread::spawn(move || {
                    if let Some(reply) = respond(&core, &hub, &conn, &req) {
                        conn.send(&reply);
                    }
                });
                continue;
            }
            Err(e) => Some(json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": RpcError::new(code::PARSE_ERROR, format!("JSON の読み込みに失敗しました：{e}")),
            })),
        };
        if let Some(reply) = reply
            && !conn.send(&reply)
        {
            break;
        }
    }
}

fn respond(core: &Core, hub: &Hub, conn: &Arc<Conn>, req: &Value) -> Option<Value> {
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
    let result = dispatch(core, hub, conn, method, &params);
    let id = req.get("id")?.clone();
    Some(match result {
        Ok(v) => rpc([("id", id), ("result", v)]),
        Err(e) => rpc([("id", id), ("error", json!(e))]),
    })
}

fn fail(e: String) -> RpcError {
    RpcError::new(code::FAILED, e)
}

#[derive(Deserialize)]
struct Hello {
    client: ClientKind,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    extension: Option<String>,
    /// 拡張機能を動かしているブラウザ。拡張機能のホストが入れる
    #[serde(default)]
    browser: Option<String>,
    #[serde(default)]
    protocol: Option<String>,
    #[serde(default)]
    permissions: Option<Vec<String>>,
    /// ライブラリの ID の並びか "*"
    #[serde(default)]
    libraries: Option<Value>,
    /// ライブラリを指定しない操作の既定のライブラリ
    #[serde(default)]
    library: Option<String>,
    /// 中身をディスクの場所から直接読む
    #[serde(default)]
    paths: bool,
}

/// 名乗りから、口の key と、窓に出す名前を決める。
fn identify(core: &Core, conn: &Conn, h: &Hello) -> Result<Who, RpcError> {
    let name = h.name.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let invalid = |m: &str| RpcError::new(code::INVALID, m);
    let (key, name) = match h.client {
        ClientKind::Cli => (CLI.to_owned(), "CLI".to_owned()),
        ClientKind::Extension => {
            let id = h
                .extension
                .as_deref()
                .ok_or_else(|| invalid("拡張機能の ID が指定されていません"))?;
            if !setup::allowed_extensions(core)
                .map_err(fail)?
                .iter()
                .any(|x| x == id)
            {
                return Err(invalid(&format!("拡張機能「{id}」は登録されていません")));
            }
            (
                format!("extension:{id}"),
                name.map_or_else(|| format!("拡張機能（{id}）"), str::to_owned),
            )
        }
        ClientKind::App => {
            let name = name.ok_or_else(|| invalid("アプリ名（name）を指定してください"))?;
            (format!("app:{name}"), name.to_owned())
        }
        ClientKind::Window => {
            if !peer::is_window(conn.pid) {
                return Err(RpcError::new(
                    code::DENIED,
                    "コアの窓として接続できるのは、インストールした Patchouli の窓だけです",
                ));
            }
            ("window".to_owned(), "Patchouli".to_owned())
        }
    };
    let browser = h
        .browser
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty() && h.client == ClientKind::Extension)
        .map(str::to_owned);
    Ok(Who {
        key,
        name,
        kind: h.client,
        browser,
    })
}

/// 窓のほかの口に見せるライブラリの中身。
fn app_library(l: libraries::KnownLibrary) -> Value {
    json!({
        "id": l.id,
        "name": l.name,
        "secret": l.secret,
        "open": l.open,
        "opening": l.opening,
        "locked": l.locked,
    })
}

fn hello(core: &Core, hub: &Hub, conn: &Conn, p: &Value) -> Result<Value, RpcError> {
    let h: Hello = serde_json::from_value(p.clone())
        .map_err(|e| RpcError::new(code::INVALID, format!("hello の形が違います：{e}")))?;
    let theirs = h.protocol.as_deref().unwrap_or("1.0");
    if major_of(theirs) != Some(PROTOCOL.0) {
        return Err(RpcError::new(
            code::PROTOCOL,
            format!(
                "口の版が合いません（コア {}・接続元 {theirs}）。コアかアプリを更新してください",
                protocol_text()
            ),
        ));
    }
    let who = identify(core, conn, &h)?;
    let mut methods: Vec<&str> = ops::OPS.iter().map(|o| o.method).collect();
    if who.window() {
        methods.extend(WINDOW_METHODS);
        {
            let mut st = conn.state();
            st.who = Some(who);
            st.paths = h.paths;
        }
        asks::resend(hub);
        return Ok(json!({
            "protocol": protocol_text(),
            "version": crate::VERSION,
            "permissions": PERMISSIONS,
            "libraries": libraries::known(core).map_err(fail)?,
            "methods": methods,
            "content": content::base(conn),
            "paths": conn.shows_paths(None),
        }));
    }
    let wanted = match &h.libraries {
        None => None,
        Some(Value::String(s)) if s == "*" => Some(Vec::new()),
        Some(Value::Array(a)) => Some(
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
        ),
        Some(_) => {
            return Err(RpcError::new(
                code::INVALID,
                "libraries にはライブラリの ID の並びか \"*\" を指定してください",
            ));
        }
    };
    let permissions: Vec<String> = h
        .permissions
        .clone()
        .unwrap_or_else(|| PERMISSIONS.iter().map(|s| (*s).to_owned()).collect())
        .into_iter()
        .filter(|p| !ON_REQUEST.contains(&p.as_str()))
        .collect();
    let wanted = match (wanted, &h.library) {
        (Some(mut w), Some(d)) if !w.is_empty() && !w.contains(d) => {
            w.push(d.clone());
            Some(w)
        }
        (None, Some(d)) => Some(vec![d.clone()]),
        (w, _) => w,
    };
    let granted = grants::grant(core, hub, &who, permissions, wanted)
        .map_err(|e| RpcError::new(code::DENIED, e))?;
    let shown: Vec<Value> = libraries::known(core)
        .map_err(fail)?
        .into_iter()
        .filter(|l| grants::sees(&who.key, &l.id))
        .map(app_library)
        .collect();
    {
        let mut st = conn.state();
        st.who = Some(who);
        st.library = h.library;
        st.paths = h.paths;
    }
    hub.to_windows(patchouli_proto::event::CLIENTS_CHANGED, Value::Null);
    Ok(json!({
        "protocol": protocol_text(),
        "version": crate::VERSION,
        "permissions": granted.permissions,
        "libraries": shown,
        "methods": methods,
        "connection": conn.id,
        "content": content::base(conn),
        "paths": conn.shows_paths(None),
    }))
}

fn dispatch(
    core: &Core,
    hub: &Hub,
    conn: &Arc<Conn>,
    method: &str,
    p: &Value,
) -> Result<Value, RpcError> {
    if method == WINDOW_SHOW {
        window::show(hub, p.get("section").and_then(Value::as_str), None);
        return Ok(Value::Null);
    }
    if method == STOP {
        if !peer::is_self(conn.pid) {
            return Err(RpcError::new(
                code::DENIED,
                "コアを止められるのは、コアと同じ実行ファイルだけです",
            ));
        }
        let windows: Vec<u32> = hub.windows().iter().filter_map(|c| c.pid).collect();
        hub.quit(crate::hub::Quit::Stop);
        return Ok(json!({ "pid": std::process::id(), "windows": windows }));
    }
    if method == HELLO {
        conn.state().cut = false;
        return hello(core, hub, conn, p);
    }
    if conn.state().cut {
        return Err(RpcError::new(code::DENIED, "コアの窓で接続が切られました"));
    }
    let Some(who) = conn.who() else {
        return Err(RpcError::new(
            code::DENIED,
            "最初に hello で接続を初期化してください",
        ));
    };
    if who.window() && method.starts_with("core.") {
        return window::call(core, hub, conn, method, p);
    }
    let op = ops::op(method)
        .ok_or_else(|| RpcError::new(code::NOT_FOUND, format!("操作「{method}」は存在しません")))?;
    if !who.window() {
        let c = grants::get(&who.key)
            .filter(|c| c.allowed)
            .ok_or_else(|| RpcError::new(code::DENIED, "接続の許可が取り消されました"))?;
        let lacks = |need: &&str| !need.is_empty() && !c.permissions.iter().any(|g| g == need);
        let mut needed = std::iter::once(op.permission).chain(
            op.params
                .iter()
                .filter(|x| given(p, x.name))
                .map(|x| x.permission),
        );
        if let Some(need) = needed.find(lacks) {
            return Err(RpcError::new(
                code::DENIED,
                format!("権限「{}」が許可されていません", permission_label(need)),
            ));
        }
    }
    let library = if op.reach == Reach::Library {
        let id = p
            .get("library")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .or_else(|| conn.state().library.clone())
            .ok_or_else(|| {
                RpcError::new(
                    code::INVALID,
                    "params の library で、操作するライブラリを指定してください",
                )
            })?;
        if !who.window() && !grants::sees(&who.key, &id) {
            return Err(RpcError::new(
                code::DENIED,
                "このライブラリへのアクセスは許可されていません",
            ));
        }
        Some(id)
    } else {
        None
    };
    let out = match method {
        "libraries.list" => Ok(json!(
            libraries::known(core)
                .map_err(fail)?
                .into_iter()
                .filter(|l| who.window() || grants::sees(&who.key, &l.id))
                .map(app_library)
                .collect::<Vec<_>>()
        )),
        "libraries.request" => {
            let wanted = strings(p, "libraries");
            let c = grants::get(&who.key).unwrap_or_default();
            grants::grant(core, hub, &who, c.permissions, Some(wanted))
                .map_err(|e| RpcError::new(code::DENIED, e))?;
            Ok(json!(
                libraries::known(core)
                    .map_err(fail)?
                    .into_iter()
                    .filter(|l| grants::sees(&who.key, &l.id))
                    .map(|l| l.id)
                    .collect::<Vec<_>>()
            ))
        }
        "permissions.request" => {
            let permissions = grants::request(core, hub, &who, &strings(p, "permissions"))
                .map_err(|e| RpcError::new(code::DENIED, e))?;
            Ok(json!({ "permissions": permissions }))
        }
        SUBSCRIBE => {
            conn.state().subs.extend(strings(p, "events"));
            Ok(Value::Null)
        }
        "notice.show" => {
            crate::notices::popup(
                hub,
                p.get("level").and_then(Value::as_str).unwrap_or("info"),
                p.get("text").and_then(Value::as_str).unwrap_or_default(),
                None,
            );
            Ok(Value::Null)
        }
        "library.open" => {
            let lib = library.as_deref().unwrap_or_default();
            open_for(core, hub, &who, lib)
        }
        _ => {
            let _hold = match library.as_deref() {
                // アプリが裏で読み書きするものなので、解除の窓は出さない
                Some(lib) if method.starts_with("data.") && libraries::is_locked(core, lib) => {
                    return Err(RpcError::new(
                        code::CLOSED,
                        "秘匿ライブラリはロックされています",
                    ));
                }
                Some(lib) => Some(hold(core, hub, &who, lib)?),
                None => None,
            };
            let by = patchouli_core::ops::Caller {
                conn: conn.id,
                name: &who.name,
                space: who.space(),
            };
            patchouli_core::ops::run(core, library.as_deref(), by, method, p)
        }
    };
    if out.is_ok() && is_change(op) {
        audit::record(core, &who.key, library.as_deref(), method, p);
    }
    out.map(|mut v| {
        conn.shape(library.as_deref(), &mut v);
        v
    })
}

fn strings(p: &Value, key: &str) -> Vec<String> {
    p.get(key)
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// 引数を渡したか。null と空白だけの文字列は渡していないものとする。
fn given(p: &Value, key: &str) -> bool {
    match p.get(key) {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) => !s.trim().is_empty(),
        Some(_) => true,
    }
}

/// 書き込みと削除。接続ごとの記録に残す。分けて送るファイルはまだライブラリに書かないので残さない。
fn is_change(op: &ops::Op) -> bool {
    !op.method.starts_with("uploads.")
        && [".write", ".create", ".delete"]
            .iter()
            .any(|x| op.permission.ends_with(x))
}

/// 開いていなければ、操作のあいだだけ裏で開く。閉じている秘匿ライブラリは、コアの窓で解除を頼む。
fn hold(core: &Core, hub: &Hub, who: &Who, lib: &str) -> Result<libraries::Hold, RpcError> {
    if libraries::is_locked(core, lib) {
        window::unlock_by(core, hub, lib, &who.name)?;
    }
    libraries::hold(core, lib).map_err(|e| RpcError::new(code::CLOSED, e))
}

fn open_for(core: &Core, hub: &Hub, who: &Who, lib: &str) -> Result<Value, RpcError> {
    if libraries::is_locked(core, lib) {
        window::unlock_by(core, hub, lib, &who.name)?;
    }
    libraries::open_library(core, lib).map_err(|e| RpcError::new(code::CLOSED, e))?;
    hub.broadcast(patchouli_proto::event::LIBRARIES_CHANGED, None, Value::Null);
    libraries::info(core, lib).map_err(fail)
}
