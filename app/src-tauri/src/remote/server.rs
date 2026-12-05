//! CLI・拡張機能・ほかのアプリからの要求を受けるパイプ。

use std::io::{BufRead, BufReader, Write};

use interprocess::local_socket::{ListenerOptions, Stream, prelude::*};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use patchouli_core::library::api::{KnownLibrary, current_library, find_library};
use patchouli_core::ops::list::{Op, REMOTE_PERMISSIONS, Reach};
use patchouli_core::ops::{Caller, Refused};
use patchouli_core::{Core, settings};

use crate::remote::proto::{
    self, ACTIVATE, DENIED, FAILED, HELLO, INVALID, NOT_FOUND, PARSE_ERROR,
};
use crate::remote::{clients, ops, setup};
use crate::shell::tray;

const CLI: &str = "cli";

/// ほかに動いているアプリがあれば true。activate なら、そちらのウィンドウを出してもらう。
pub fn running(activate: bool) -> bool {
    let Ok(name) = proto::socket_name() else {
        return false;
    };
    let Ok(conn) = Stream::connect(name) else {
        return false;
    };
    if activate {
        let req = json!({ "jsonrpc": "2.0", "id": 1, "method": ACTIVATE });
        if (&conn).write_all(format!("{req}\n").as_bytes()).is_ok() {
            let _ = BufReader::new(&conn).read_line(&mut String::new());
        }
    }
    true
}

pub fn start(app: &AppHandle) {
    let listener = match proto::socket_name().and_then(|name| {
        ListenerOptions::new()
            .name(name)
            .try_overwrite(true)
            .create_sync()
    }) {
        Ok(l) => l,
        Err(e) => {
            log::warn!("外からの操作を受けるパイプを作れない: {e}");
            return;
        }
    };
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            match listener.accept() {
                Ok(conn) => {
                    let app = app.clone();
                    std::thread::spawn(move || serve(&app, conn));
                }
                Err(e) => log::warn!("外からの接続を受けられない: {e}"),
            }
        }
    });
}

/// 名乗った口と、操作するライブラリ。
struct Client {
    key: String,
    /// 操作するライブラリの ID。決まっていなければ None
    library: Option<String>,
}

fn serve(app: &AppHandle, conn: Stream) {
    let mut client: Option<Client> = None;
    for line in BufReader::new(&conn).lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Some(reply) = respond(app, &mut client, &line) else {
            continue;
        };
        if (&conn).write_all(format!("{reply}\n").as_bytes()).is_err() {
            break;
        }
    }
}

fn respond(app: &AppHandle, client: &mut Option<Client>, line: &str) -> Option<Value> {
    let req: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": PARSE_ERROR, "message": format!("JSON の読み込みに失敗しました：{e}") },
            }));
        }
    };
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
    let result = dispatch(app, client, method, &params);
    let id = req.get("id")?.clone();
    Some(match result {
        Ok(v) => json!({ "jsonrpc": "2.0", "id": id, "result": v }),
        Err((code, message)) => {
            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
        }
    })
}

/// 名乗りから、口の key と、画面に出す名前を決める。
fn identify(app: &AppHandle, p: &Value) -> Result<(String, String), String> {
    let name = p
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match p.get("client").and_then(Value::as_str) {
        Some(CLI) => Ok((CLI.into(), "CLI".into())),
        Some("extension") => {
            let id = p
                .get("extension")
                .and_then(Value::as_str)
                .ok_or("拡張機能の ID が指定されていません")?;
            if !setup::allowed_extensions(app)?.iter().any(|x| x == id) {
                return Err(format!("拡張機能「{id}」は登録されていません"));
            }
            Ok((
                format!("extension:{id}"),
                name.map_or_else(|| format!("拡張機能（{id}）"), str::to_owned),
            ))
        }
        Some("app") => {
            let name = name.ok_or("アプリ名（name）を指定してください")?;
            Ok((format!("app:{name}"), name.to_owned()))
        }
        _ => Err("client には cli・extension・app のいずれかを指定してください".into()),
    }
}

/// 名乗りで指定したライブラリ。CLI は、指定がなければ設定の既定のライブラリにする。
fn pick_library(app: &AppHandle, key: &str, p: &Value) -> Result<Option<KnownLibrary>, String> {
    let core = app.state::<Core>();
    let spec = p
        .get("library")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(spec) = spec {
        return find_library(&core, spec, key != CLI).map(Some);
    }
    if key != CLI {
        return Ok(None);
    }
    let Some(id) = settings::remote(&core)?.library else {
        return Ok(None);
    };
    find_library(&core, &id, false).map(Some).map_err(|_| {
        "CLI の既定のライブラリが見つかりません。Patchouli の設定の「コネクタ」で選び直すか、--library で指定してください。"
            .into()
    })
}

/// 操作の対象にライブラリが要るか。
fn needs_library(op: &Op, p: &Value) -> bool {
    match op.method {
        "libraries.list" => false,
        "app.show" => p.get("id").and_then(Value::as_str).is_some(),
        _ => op.reach != Reach::Outside,
    }
}

/// 指定したライブラリがアプリで開いているか確かめ、開いていればそのセッションの番号を返す。
fn enter(app: &AppHandle, c: &Client) -> Result<u64, (i64, String)> {
    let core = app.state::<Core>();
    let Some(want) = c.library.as_deref() else {
        let m = if c.key == CLI {
            "操作するライブラリが決まっていません。Patchouli の設定の「コネクタ」で CLI の既定のライブラリを選ぶか、--library で指定してください。"
        } else {
            "hello の library で、操作するライブラリを指定してください"
        };
        return Err((DENIED, m.into()));
    };
    patchouli_core::ops::wait_open(&core).map_err(|e| (FAILED, e))?;
    match current_library(&core) {
        Some((session, _, ident)) if ident.id == want => Ok(session),
        _ => {
            let name = find_library(&core, want, c.key != CLI)
                .map_or_else(|_| want.to_owned(), |l| l.name);
            Err((
                FAILED,
                format!("ライブラリ「{name}」はアプリで開かれていません"),
            ))
        }
    }
}

fn dispatch(
    app: &AppHandle,
    client: &mut Option<Client>,
    method: &str,
    p: &Value,
) -> Result<Value, (i64, String)> {
    if method == ACTIVATE {
        tray::show_main(app);
        return Ok(Value::Null);
    }
    if method == HELLO {
        let (key, name) = identify(app, p).map_err(|e| (INVALID, e))?;
        let library = pick_library(app, &key, p).map_err(|e| (INVALID, e))?;
        let wanted = match p.get("permissions").and_then(Value::as_array) {
            Some(a) => a
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
            None => REMOTE_PERMISSIONS.iter().map(|s| (*s).to_owned()).collect(),
        };
        let granted = clients::grant(app, &key, &name, wanted).map_err(|e| (DENIED, e))?;
        let shown = library
            .as_ref()
            .map(|l| json!({ "id": l.id, "name": l.name }));
        *client = Some(Client {
            key,
            library: library.and_then(|l| l.id),
        });
        return Ok(json!({
            "permissions": granted,
            "version": app.package_info().version.to_string(),
            "library": shown,
        }));
    }
    let Some(c) = client.as_ref() else {
        return Err((DENIED, "最初に hello で接続を初期化してください".into()));
    };
    let granted = clients::current(app, &c.key).map_err(|e| (DENIED, e))?;
    let op =
        patchouli_core::ops::check(&Caller::Remote(&granted), method, p).map_err(|r| match r {
            Refused::NotFound(e) => (NOT_FOUND, e),
            Refused::Denied(e) => (DENIED, e),
        })?;
    let session = needs_library(op, p).then(|| enter(app, c)).transpose()?;
    let mut result = ops::call(app, method, p).map_err(|e| (FAILED, e))?;
    // 秘匿ライブラリは CLI からは指定できないので、ないものとして見せる
    if method == "libraries.list"
        && c.key == CLI
        && let Some(list) = result.as_array_mut()
    {
        list.retain(|l| l.get("secret") != Some(&Value::Bool(true)));
        for l in list.iter_mut() {
            if let Some(m) = l.as_object_mut() {
                m.remove("secret");
            }
        }
    }
    // 操作のあいだに画面でライブラリを切り替えていたら、別のライブラリの結果を返さない
    if let Some(session) = session
        && current_library(&app.state::<Core>()).map(|(s, _, _)| s) != Some(session)
    {
        return Err((FAILED, "操作中にライブラリが切り替わりました".into()));
    }
    Ok(result)
}
