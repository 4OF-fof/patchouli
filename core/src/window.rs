//! コアの窓。窓とトレイは別のプロセス（patchouli.exe）で、コアにはほかの口と同じくパイプでつなぐ。
//! ここでは窓だけが使える操作（core.*）を受け、窓を起こし、窓を開くよう知らせる。

use std::path::PathBuf;
use std::sync::Arc;

use patchouli_core::library::api as libraries;
use patchouli_core::settings::{self, LibraryScope};
use patchouli_core::{Core, plugin};
use patchouli_proto::{RpcError, code, event, locate};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::asks::{self, Answer};
use crate::hub::{Conn, Hub, Quit};
use crate::{audit, grants, notices, os, peer, setup};

/// 窓のプロセスが動いていなければ起こす。show なら窓を出させる。
pub fn ensure_running(show: bool) {
    if window_running() {
        return;
    }
    let Some(exe) = peer::window_exe() else {
        log::warn!("コアの窓（{}）が見つからない", locate::WINDOW_EXE);
        return;
    };
    let args: &[&str] = if show { &[] } else { &["--background"] };
    if let Err(e) = locate::spawn(&exe, args) {
        log::warn!("コアの窓を起こせない: {e}");
    }
}

/// 窓のプロセスが二重起動を防ぐために持つパイプ。
fn window_pipe() -> std::io::Result<interprocess::local_socket::Stream> {
    use interprocess::local_socket::{GenericNamespaced, Stream, prelude::*};
    let name = if cfg!(debug_assertions) {
        "patchouli-window-debug"
    } else {
        "patchouli-window"
    };
    name.to_ns_name::<GenericNamespaced>()
        .and_then(Stream::connect)
}

/// 窓のプロセスは、自分の二重起動を防ぐパイプを持つ。それがあれば動いている。
pub fn window_running() -> bool {
    window_pipe().is_ok()
}

/// 窓のプロセスを、コアに頼まずに終えさせる。動いていなければ false。
pub fn exit_window() -> bool {
    use std::io::Write;
    let Ok(mut s) = window_pipe() else {
        return false;
    };
    let _ = s.write_all(b"exit\n");
    let _ = s.flush();
    true
}

/// 窓を出して、section の所を開かせる。窓がつないでいなければ起こす。
pub fn show(hub: &Hub, section: Option<&str>, target: Option<Value>) {
    let data = json!({ "section": section, "target": target });
    if !hub.to_windows(event::WINDOW_OPEN, data) {
        ensure_running(true);
    }
}

/// 閉じている秘匿ライブラリを、UAC のように窓を前に出して解除してもらう。
pub fn unlock_by(core: &Core, hub: &Hub, library: &str, by: &str) -> Result<(), RpcError> {
    let name = libraries::known(core)
        .ok()
        .and_then(|l| l.into_iter().find(|l| l.id == library))
        .map(|l| l.name)
        .unwrap_or_default();
    let a = asks::ask(
        hub,
        json!({ "kind": "unlock", "library": { "id": library, "name": name }, "by": by }),
    );
    if !a.allow || libraries::is_locked(core, library) {
        return Err(RpcError::new(
            code::CLOSED,
            format!("秘匿ライブラリ「{name}」は閉じています"),
        ));
    }
    Ok(())
}

fn fail(e: String) -> RpcError {
    RpcError::new(code::FAILED, e)
}

fn get<T: for<'de> Deserialize<'de>>(p: &Value) -> Result<T, RpcError> {
    serde_json::from_value(p.clone())
        .map_err(|e| RpcError::new(code::INVALID, format!("引数の形が違います：{e}")))
}

fn text(p: &Value, key: &str) -> Result<String, RpcError> {
    p.get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| RpcError::new(code::INVALID, format!("{key} を指定してください")))
}

fn ok<T: serde::Serialize>(r: Result<T, String>) -> Result<Value, RpcError> {
    r.map(|v| json!(v)).map_err(fail)
}

fn libraries_changed(hub: &Hub) {
    hub.broadcast(event::LIBRARIES_CHANGED, None, Value::Null);
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientPatch {
    key: String,
    allowed: Option<bool>,
    libraries: Option<LibraryScope>,
    secret: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct AskAnswer {
    id: u64,
    #[serde(flatten)]
    answer: Answer,
}

pub fn call(
    core: &Core,
    hub: &Hub,
    _conn: &Arc<Conn>,
    method: &str,
    p: &Value,
) -> Result<Value, RpcError> {
    match method {
        "core.status" => Ok(json!({
            "version": crate::VERSION,
            "debug": cfg!(debug_assertions),
            "startup": settings::startup(),
            "pending": patchouli_core::work::pending(core),
        })),
        "core.quit" => {
            let mode = p.get("mode").and_then(Value::as_str).unwrap_or("ask");
            let pending = patchouli_core::work::pending(core);
            if mode == "ask" && pending > 0 {
                return Ok(json!({ "pending": pending }));
            }
            hub.quit(if mode == "wait" {
                Quit::Wait
            } else {
                Quit::Stop
            });
            Ok(Value::Null)
        }
        "core.libraries" => ok(libraries::known(core)),
        "core.library.open" => {
            let id = text(p, "id")?;
            if libraries::is_locked(core, &id) {
                return Err(RpcError::new(code::CLOSED, "パスワードを入力してください"));
            }
            libraries::open_library(core, &id).map_err(fail)?;
            libraries_changed(hub);
            Ok(Value::Null)
        }
        "core.library.close" => {
            libraries::close_library(core, &text(p, "id")?).map_err(fail)?;
            libraries_changed(hub);
            Ok(Value::Null)
        }
        "core.library.add" => {
            let r = libraries::add_library(core, &PathBuf::from(text(p, "path")?));
            libraries_changed(hub);
            ok(r)
        }
        "core.library.create" => {
            let r = libraries::create_library(
                core,
                &PathBuf::from(text(p, "path")?),
                &text(p, "name")?,
            );
            libraries_changed(hub);
            ok(r)
        }
        "core.library.createSecret" => {
            let remember = p.get("remember").and_then(Value::as_bool).unwrap_or(false);
            let r = libraries::create_secret_library(
                core,
                &PathBuf::from(text(p, "path")?),
                &text(p, "name")?,
                &text(p, "password")?,
                remember,
            );
            libraries_changed(hub);
            ok(r)
        }
        "core.library.rename" => {
            let r = libraries::rename_library(core, &text(p, "id")?, &text(p, "name")?);
            libraries_changed(hub);
            ok(r)
        }
        "core.library.forget" => {
            let r = libraries::forget_library(core, &text(p, "id")?);
            libraries_changed(hub);
            ok(r)
        }
        "core.library.reveal" => {
            let path = libraries::library_path(core, &text(p, "id")?).map_err(fail)?;
            os::reveal(&path).map_err(fail)?;
            Ok(Value::Null)
        }
        "core.library.unlock" => {
            let remember = p.get("remember").and_then(Value::as_bool).unwrap_or(false);
            libraries::unlock_library(core, &text(p, "id")?, &text(p, "password")?, remember)
                .map_err(fail)?;
            libraries_changed(hub);
            Ok(Value::Null)
        }
        "core.clients" => {
            let connected: Vec<String> = hub
                .all()
                .iter()
                .filter_map(|c| c.who())
                .map(|w| w.key)
                .collect();
            let mut list: Vec<Value> = grants::all()
                .into_iter()
                .map(|c| {
                    let mut v = json!(c);
                    v["connected"] = json!(connected.contains(&c.key));
                    v["kind"] = json!(c.key.split(':').next().unwrap_or(&c.key));
                    v
                })
                .collect();
            list.sort_by(|a, b| {
                b["last"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .total_cmp(&a["last"].as_f64().unwrap_or(0.0))
            });
            Ok(json!(list))
        }
        "core.client.set" => {
            let patch: ClientPatch = get(p)?;
            let known = libraries::known(core).map_err(fail)?;
            let shown = patch.libraries.is_some() || patch.secret.is_some();
            grants::update(core, hub, |list| {
                let c = list
                    .iter_mut()
                    .find(|c| c.key == patch.key)
                    .ok_or_else(|| format!("接続先「{}」が見つかりません", patch.key))?;
                if let Some(a) = patch.allowed {
                    c.allowed = a;
                }
                grants::choose(c, &known, &[], |c| {
                    if let Some(ls) = patch.libraries {
                        c.libraries = ls;
                    }
                    if let Some(s) = patch.secret {
                        c.secret = s;
                    }
                });
                Ok(())
            })
            .map_err(fail)?;
            if shown {
                libraries_changed(hub);
            }
            Ok(Value::Null)
        }
        "core.client.cut" => {
            let key = text(p, "key")?;
            for c in hub.of_key(&key) {
                cut(&c);
            }
            hub.to_windows(event::CLIENTS_CHANGED, Value::Null);
            Ok(Value::Null)
        }
        "core.client.forget" => {
            let key = text(p, "key")?;
            grants::update(core, hub, |list| {
                list.retain(|c| c.key != key);
                Ok(())
            })
            .map_err(fail)?;
            audit::forget(core, &key);
            for c in hub.of_key(&key) {
                cut(&c);
            }
            Ok(Value::Null)
        }
        "core.client.audit" => Ok(json!(audit::of(core, &text(p, "key")?))),
        "core.asks" => Ok(json!(asks::list())),
        "core.ask.answer" => {
            let a: AskAnswer = get(p)?;
            let body = asks::body(a.id).ok_or_else(|| fail("確かめはすでに閉じています".into()))?;
            // 解除は、合っていることを確かめてから答える。違えば確かめを開いたままにする
            if a.answer.allow && body["kind"] == "unlock" {
                let lib = body["library"]["id"].as_str().unwrap_or_default();
                let password = a.answer.password.clone().unwrap_or_default();
                libraries::unlock_library(core, lib, &password, a.answer.remember).map_err(fail)?;
                libraries_changed(hub);
            }
            asks::answer(a.id, a.answer).map_err(fail)?;
            Ok(Value::Null)
        }
        "core.work" => Ok(patchouli_core::work::track(core)),
        "core.work.cancel" => ok(patchouli_core::work::cancel(core, &text(p, "id")?)),
        "core.work.retry" => ok(patchouli_core::work::retry(core, &text(p, "id")?)),
        "core.plugins" => plugins(core),
        "core.plugin.install" => {
            let r = plugin::api::manage::install_zip(core, &PathBuf::from(text(p, "zip")?));
            hub.to_windows(event::PLUGINS_CHANGED, Value::Null);
            ok(r)
        }
        "core.plugin.enable" => {
            let on = p.get("on").and_then(Value::as_bool).unwrap_or(true);
            let r = plugin::api::manage::set_plugin_enabled(core, &text(p, "id")?, on);
            hub.to_windows(event::PLUGINS_CHANGED, Value::Null);
            ok(r)
        }
        "core.plugin.remove" => {
            let r = plugin::api::manage::remove_plugin(core, &text(p, "id")?);
            hub.to_windows(event::PLUGINS_CHANGED, Value::Null);
            ok(r)
        }
        "core.plugin.setSetting" => {
            let value = p.get("value").cloned().unwrap_or(Value::Null);
            let r = plugin::api::manage::set_plugin_setting(
                core,
                &text(p, "id")?,
                &text(p, "key")?,
                value,
            );
            hub.to_windows(event::PLUGINS_CHANGED, Value::Null);
            ok(r)
        }
        "core.plugin.setCommand" => {
            let path = p.get("path").and_then(Value::as_str).map(PathBuf::from);
            let r = plugin::api::manage::set_command(core, &text(p, "name")?, path.as_deref());
            hub.to_windows(event::PLUGINS_CHANGED, Value::Null);
            ok(r)
        }
        "core.plugin.logs" => Ok(json!(plugin::logs::list(&text(p, "id")?))),
        "core.plugin.clearLogs" => {
            plugin::logs::clear(&text(p, "id")?);
            Ok(Value::Null)
        }
        "core.plugin.choose" => {
            let r = plugin::api::manage::choose(core, &text(p, "key")?, &text(p, "plugin")?);
            hub.to_windows(event::PLUGINS_CHANGED, Value::Null);
            ok(r)
        }
        "core.ai" => ok(patchouli_core::ai::api::status(core)),
        "core.ai.set" => {
            let r = patchouli_core::ai::api::set(core, p);
            hub.to_windows(event::AI_CHANGED, Value::Null);
            ok(r)
        }
        "core.ai.download" => ok(patchouli_core::ai::api::download(core)),
        "core.ai.cancelDownload" => {
            patchouli_core::ai::api::cancel_download();
            Ok(Value::Null)
        }
        "core.ai.rebuild" => ok(patchouli_core::ai::api::rebuild(core, &text(p, "library")?)),
        "core.settings" => ok(settings::core_settings(core)),
        "core.settings.set" => {
            let patch = p.get("patch").cloned().unwrap_or(Value::Null);
            settings::set_core_settings(core, &patch).map_err(fail)?;
            Ok(Value::Null)
        }
        "core.notices" => Ok(json!(notices::list())),
        "core.notice.dismiss" => {
            notices::dismiss(p.get("id").and_then(Value::as_u64).unwrap_or(0));
            Ok(Value::Null)
        }
        "core.setup" => ok(setup::status(core)),
        "core.setup.path" => {
            let on = p.get("on").and_then(Value::as_bool).unwrap_or(false);
            ok(setup::set_path(core, on))
        }
        "core.setup.skill" => {
            let dir = PathBuf::from(text(p, "dir")?);
            if p.get("on").and_then(Value::as_bool).unwrap_or(true) {
                ok(setup::install_skill(core, &dir))
            } else {
                ok(setup::remove_skill(core, &dir))
            }
        }
        "core.setup.extension" => {
            let id = text(p, "id")?;
            let on = p.get("on").and_then(Value::as_bool).unwrap_or(true);
            ok(setup::set_extension(core, &id, on))
        }
        _ => Err(RpcError::new(
            code::NOT_FOUND,
            format!("操作「{method}」は存在しません"),
        )),
    }
}

/// プラグインの一覧。競合は、関わるプラグインのそれぞれに `{ key: "種類:値", plugins, chosen }` で持たせる。
fn plugins(core: &Core) -> Result<Value, RpcError> {
    let r = plugin::api::manage::plugins(core).map_err(fail)?;
    let list: Vec<Value> = r
        .plugins
        .iter()
        .map(|p| {
            let mut v = json!(p);
            v["conflicts"] = r
                .conflicts
                .iter()
                .filter(|c| c.plugins.contains(&p.id))
                .map(|c| {
                    json!({
                        "key": format!("{}:{}", c.kind.key(), c.value),
                        "plugins": c.plugins,
                        "chosen": c.chosen,
                    })
                })
                .collect();
            v
        })
        .collect();
    Ok(json!(list))
}

/// 口を切る。以後の要求は断り、知らせも送らない。つなぎ直したときは、もう一度名乗りから始める。
fn cut(c: &Conn) {
    c.event(event::STOPPING, None, Value::Null);
    let mut st = c.state();
    st.who = None;
    st.cut = true;
    st.subs.clear();
}
