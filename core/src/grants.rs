//! 口ごとの許可。許した権限と、触れてよいライブラリの ID と、見せる秘匿ライブラリの ID を持つ。
//! 保存は設定の remote.clients。知らせを配るたびに引くので、メモリにも写しを持つ。

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use patchouli_core::Core;
use patchouli_core::library::api as libraries;
use patchouli_core::settings::{self, RemoteClient};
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
        && c.libraries.iter().any(|l| l == library)
        && (!libraries::is_secret(library) || c.secret.iter().any(|l| l == library))
}

/// key の口に permission を許しているか。
pub fn permits(key: &str, permission: &str) -> bool {
    get(key).is_some_and(|c| c.allowed && c.permissions.iter().any(|p| p == permission))
}

/// 名乗った口に許したもの。初めての口と、まだ許していないライブラリを求めた口は、コアの窓で確かめる。
/// wanted が None ならライブラリを新しく求めない。Some(空) ならすべてのライブラリを求める。
pub fn grant(
    core: &Core,
    hub: &Hub,
    who: &Who,
    permissions: Vec<String>,
    wanted: Option<Vec<String>>,
) -> Result<RemoteClient, String> {
    let turn = Arc::clone(
        TURNS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(who.key.clone())
            .or_default(),
    );
    let _turn = turn.lock().unwrap_or_else(PoisonError::into_inner);
    let known = libraries::known(core)?;
    let wanted: Vec<String> = match wanted {
        Some(w) if w.is_empty() => known.iter().map(|l| l.id.clone()).collect(),
        Some(w) => w
            .into_iter()
            .filter(|id| known.iter().any(|l| &l.id == id))
            .collect(),
        None => Vec::new(),
    };
    let permissions = known_permissions(&permissions);
    let now = now();
    let prev = get(&who.key);
    if let Some(c) = &prev {
        if !c.allowed {
            return Err(format!("「{}」からの接続は拒否されています", c.name));
        }
        let more = wanted.iter().any(|w| !c.libraries.contains(w))
            || permissions.iter().any(|p| !c.permissions.contains(p));
        if !more {
            return update(core, hub, |list| {
                let c = list
                    .iter_mut()
                    .find(|c| c.key == who.key)
                    .ok_or("接続の許可が取り消されました")?;
                c.last = now;
                Ok(c.clone())
            });
        }
    }
    let shown: Vec<_> = wanted
        .iter()
        .filter_map(|id| known.iter().find(|l| &l.id == id))
        .map(|l| json!({ "id": l.id, "name": l.name, "secret": l.secret }))
        .collect();
    let answer = asks::ask(
        hub,
        json!({
            "kind": "connect",
            "key": who.key,
            "name": who.name,
            "client": who.kind,
            "permissions": permissions,
            "libraries": shown,
        }),
    );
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
        if answer.allow {
            c.allowed = true;
            for p in &permissions {
                if !c.permissions.contains(p) {
                    c.permissions.push(p.clone());
                }
            }
            c.permissions = known_permissions(&c.permissions);
            for l in &wanted {
                if !c.libraries.contains(l) {
                    c.libraries.push(l.clone());
                }
            }
            for s in answer.secret.iter().filter(|s| wanted.contains(s)) {
                if !c.secret.contains(s) {
                    c.secret.push(s.clone());
                }
            }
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
