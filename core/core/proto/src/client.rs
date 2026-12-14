//! コアにつなぐ側。要求を送って応答を待ちながら、コアからの知らせを別のスレッドで受ける。

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, PoisonError};

use interprocess::local_socket::{Stream, prelude::*};
use serde_json::{Value, json};

use crate::{EVENT_METHOD, Event, RpcError, code, pipe_name};

type Reply = Result<Value, RpcError>;

struct Shared {
    stream: Stream,
    /// 1 行を書き終えるまで、ほかの書き込みを待たせる
    send: Mutex<()>,
    pending: Mutex<HashMap<u64, Sender<Reply>>>,
    next: AtomicU64,
    closed: AtomicBool,
}

/// コアとの接続。複製しても同じ接続を指す。
#[derive(Clone)]
pub struct Client(Arc<Shared>);

fn lost() -> RpcError {
    RpcError::new(code::FAILED, "コアとの接続が切れました")
}

impl Client {
    /// コアにつなぐ。知らせは on_event に、切れたことは on_close に、受けたスレッドから渡す。
    pub fn connect(
        on_event: impl Fn(Event) + Send + 'static,
        on_close: impl FnOnce() + Send + 'static,
    ) -> io::Result<Client> {
        let stream = Stream::connect(pipe_name()?)?;
        let shared = Arc::new(Shared {
            stream,
            send: Mutex::new(()),
            pending: Mutex::default(),
            next: AtomicU64::new(1),
            closed: AtomicBool::new(false),
        });
        let reader = Arc::clone(&shared);
        std::thread::Builder::new()
            .name("patchouli-proto".into())
            .spawn(move || {
                read(&reader, on_event);
                reader.closed.store(true, Ordering::SeqCst);
                for (_, tx) in reader
                    .pending
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .drain()
                {
                    let _ = tx.send(Err(lost()));
                }
                on_close();
            })?;
        Ok(Client(shared))
    }

    pub fn is_closed(&self) -> bool {
        self.0.closed.load(Ordering::SeqCst)
    }

    /// 要求を送り、応答を待つ。
    pub fn call(&self, method: &str, params: Value) -> Reply {
        if self.is_closed() {
            return Err(lost());
        }
        let id = self.0.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        self.0
            .pending
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id, tx);
        let line = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let sent = {
            let _send = self.0.send.lock().unwrap_or_else(PoisonError::into_inner);
            let mut w = &self.0.stream;
            w.write_all(format!("{line}\n").as_bytes())
                .and_then(|()| w.flush())
        };
        if sent.is_err() {
            self.0
                .pending
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .remove(&id);
            return Err(lost());
        }
        rx.recv().unwrap_or_else(|_| Err(lost()))
    }
}

fn read(shared: &Shared, on_event: impl Fn(Event)) {
    for line in BufReader::new(&shared.stream).lines() {
        let Ok(line) = line else { return };
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if msg.get("method").and_then(Value::as_str) == Some(EVENT_METHOD) {
            if let Some(e) = msg
                .get("params")
                .cloned()
                .and_then(|p| serde_json::from_value::<Event>(p).ok())
            {
                on_event(e);
            }
            continue;
        }
        let Some(id) = msg.get("id").and_then(Value::as_u64) else {
            continue;
        };
        let reply = match msg.get("error") {
            Some(e) => Err(serde_json::from_value(e.clone())
                .unwrap_or_else(|_| RpcError::new(code::FAILED, e.to_string()))),
            None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
        };
        if let Some(tx) = shared
            .pending
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id)
        {
            let _ = tx.send(reply);
        }
    }
}
