//! 口ごとの許可。許した権限と、触れてよいライブラリと、見せる秘匿ライブラリと、見せないと決めたライブラリを持つ。
//! 保存は設定の remote.clients。知らせを配るたびに引くので、メモリにも写しを持つ。

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use patchouli_core::Core;
use patchouli_core::library::api::{self as libraries, KnownLibrary};
use patchouli_core::settings::{self, LibraryScope, RemoteClient};
use patchouli_proto::{event, known_permissions};
use serde_json::json;

use crate::asks;
use crate::hub::{Hub, Who};

static GRANTS: LazyLock<RwLock<Vec<RemoteClient>>> = LazyLock::new(RwLock::default);
/// 口の key ごとの順番。同じ口が同時につないできても、確かめるのは 1 回にする。
static TURNS: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = LazyLock::new(Mutex::default);

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

/// 設定から読み直す。
pub fn load(core: &Core) {
    match settings::remote(core) {
        Ok(r) => *GRANTS.write().unwrap_or_else(PoisonError::into_inner) = r.clients,
        Err(e) => log::warn!("接続の許可を読めない: {e}"),
    }
}

pub fn get(key: &str) -> Option<RemoteClient> {
    GRANTS
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .find(|c| c.key == key)
        .cloned()
}

pub fn all() -> Vec<RemoteClient> {
    GRANTS
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// 書き換えて保存し、窓に知らせる。
pub fn update<T>(
    core: &Core,
    hub: &Hub,
    f: impl FnOnce(&mut Vec<RemoteClient>) -> Result<T, String>,
) -> Result<T, String> {
    let out = settings::update_remote(core, |r| {
        let out = f(&mut r.clients)?;
        *GRANTS.write().unwrap_or_else(PoisonError::into_inner) = r.clients.clone();
        Ok(out)
    })?;
    hub.to_windows(event::CLIENTS_CHANGED, serde_json::Value::Null);
    Ok(out)
}

/// key の口が library に触れてよいか。秘匿ライブラリは、見せると決めたものだけ。
pub fn sees(key: &str, library: &str) -> bool {
    let Some(c) = get(key) else { return false };
    c.allowed
        && c.libraries.has(library)
        && (!libraries::is_secret(library) || c.secret.iter().any(|l| l == library))
}

/// c に l を許しているか。すべてのライブラリを許していても、秘匿ライブラリは見せると決めたものだけ。
fn chosen(c: &RemoteClient, l: &KnownLibrary) -> bool {
    match &c.libraries {
        LibraryScope::Only(ids) => ids.contains(&l.id),
        LibraryScope::All(_) => !l.secret || c.secret.contains(&l.id),
    }
}

/// c に l を許すかどうかを決めてあるか。決めてあれば、求められても聞かない。
fn decided(c: &RemoteClient, l: &KnownLibrary) -> bool {
    chosen(c, l) || c.declined.contains(&l.id)
}

/// 許すライブラリを f で書き換える。前に決めたものと asked（いま聞いたもの）のうち、許さなかったものを覚えておく。
pub fn choose(
    c: &mut RemoteClient,
    known: &[KnownLibrary],
    asked: &[&KnownLibrary],
    f: impl FnOnce(&mut RemoteClient),
) {
    let settled: Vec<&KnownLibrary> = known
        .iter()
        .filter(|l| decided(c, l) || asked.iter().any(|a| a.id == l.id))
        .collect();
    f(c);
    for l in known {
        if chosen(c, l) {
            c.declined.retain(|id| id != &l.id);
        }
    }
    for l in settled {
        if !decided(c, l) {
            c.declined.push(l.id.clone());
        }
    }
}

/// key の口に permission を許しているか。
pub fn permits(key: &str, permission: &str) -> bool {
    get(key).is_some_and(|c| c.allowed && c.permissions.iter().any(|p| p == permission))
}

fn turn(key: &str) -> Arc<Mutex<()>> {
    Arc::clone(
        TURNS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(key.to_owned())
            .or_default(),
    )
}

/// 確かめの窓に出す、求めてきた口。拡張機能はブラウザと ID も出す。
fn asker(who: &Who, kind: &str) -> serde_json::Value {
    json!({
        "kind": kind,
        "key": who.key,
        "name": who.name,
        "client": who.kind,
        "browser": who.browser,
        "extension": who.extension(),
    })
}

/// 名乗った口に許したもの。初めての口と、許すかどうかをまだ決めていないライブラリを求めた口は、コアの窓で確かめる。
/// wanted が None ならライブラリを新しく求めない。Some(空) ならすべてのライブラリを求める。
pub fn grant(
    core: &Core,
    hub: &Hub,
    who: &Who,
    permissions: Vec<String>,
    wanted: Option<Vec<String>>,
) -> Result<RemoteClient, String> {
    let turn = turn(&who.key);
    let _turn = turn.lock().unwrap_or_else(PoisonError::into_inner);
    let known = libraries::known(core)?;
    let permissions = known_permissions(&permissions);
    let now = now();
    let prev = get(&who.key);
    let asked: Vec<&KnownLibrary> = known
        .iter()
        .filter(|l| {
            wanted
                .as_ref()
                .is_some_and(|w| w.is_empty() || w.contains(&l.id))
        })
        .filter(|l| !prev.as_ref().is_some_and(|c| decided(c, l)))
        .collect();
    if let Some(c) = &prev {
        if !c.allowed {
            return Err(format!("「{}」からの接続は拒否されています", c.name));
        }
        let more = !asked.is_empty() || permissions.iter().any(|p| !c.permissions.contains(p));
        if !more {
            return update(core, hub, |list| {
                let c = list
                    .iter_mut()
                    .find(|c| c.key == who.key)
                    .ok_or("接続の許可が取り消されました")?;
                c.last = now;
                seen_on(c, who);
                Ok(c.clone())
            });
        }
    }
    let shown: Vec<_> = asked
        .iter()
        .map(|l| json!({ "id": l.id, "name": l.name, "secret": l.secret }))
        .collect();
    let mut body = asker(who, "connect");
    body["permissions"] = json!(permissions);
    body["libraries"] = json!(shown);
    let answer = asks::ask(hub, body);
    update(core, hub, |list| {
        let mut c = list
            .iter()
            .find(|c| c.key == who.key)
            .cloned()
            .unwrap_or_else(|| RemoteClient {
                key: who.key.clone(),
                name: who.name.clone(),
                ..RemoteClient::default()
            });
        c.last = now;
        seen_on(&mut c, who);
        if answer.allow {
            c.allowed = true;
            for p in &permissions {
                if !c.permissions.contains(p) {
                    c.permissions.push(p.clone());
                }
            }
            c.permissions = known_permissions(&c.permissions);
            choose(&mut c, &known, &asked, |c| {
                for l in asked.iter().filter(|l| answer.libraries.contains(&l.id)) {
                    if let LibraryScope::Only(ids) = &mut c.libraries
                        && !ids.contains(&l.id)
                    {
                        ids.push(l.id.clone());
                    }
                    if l.secret && !c.secret.contains(&l.id) {
                        c.secret.push(l.id.clone());
                    }
                }
            });
        } else if prev.is_none() {
            c.allowed = false;
        }
        list.retain(|x| x.key != who.key);
        list.push(c.clone());
        Ok(c)
    })
    .and_then(|c| {
        if answer.allow {
            Ok(c)
        } else {
            Err(format!("「{}」からの接続は拒否されました", who.name))
        }
    })
}

/// 拡張機能がつないできたブラウザを覚える。
fn seen_on(c: &mut RemoteClient, who: &Who) {
    if who.browser.is_some() {
        c.browser.clone_from(&who.browser);
    }
}

/// 名乗った口が求めた権限の追加。まだ許していない権限があれば、コアの窓で確かめる。断られたら変えない。
/// 返すのは、その口に許した権限の全体。
pub fn request(
    core: &Core,
    hub: &Hub,
    who: &Who,
    permissions: &[String],
) -> Result<Vec<String>, String> {
    let turn = turn(&who.key);
    let _turn = turn.lock().unwrap_or_else(PoisonError::into_inner);
    let c = get(&who.key)
        .filter(|c| c.allowed)
        .ok_or("接続の許可が取り消されました")?;
    let more: Vec<String> = known_permissions(permissions)
        .into_iter()
        .filter(|p| !c.permissions.contains(p))
        .collect();
    if more.is_empty() {
        return Ok(c.permissions);
    }
    let mut body = asker(who, "permission");
    body["permissions"] = json!(more);
    if !asks::ask(hub, body).allow {
        return Ok(c.permissions);
    }
    update(core, hub, |list| {
        let c = list
            .iter_mut()
            .find(|c| c.key == who.key)
            .ok_or("接続の許可が取り消されました")?;
        c.permissions.extend(more);
        c.permissions = known_permissions(&c.permissions);
        Ok(c.permissions.clone())
    })
}
