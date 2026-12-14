//! HTTP で取ってくる。リダイレクトは 1 回ずつたどり、行き先ごとに確かめる。

use std::time::Duration;

use serde::Serialize;
pub use url::Url;

/// 一度に取ってこられる大きさ。
const LIMIT: u64 = 16 << 20;
/// 打ち切るまでの時間を指定しないときの長さ。
const TIMEOUT: Duration = Duration::from_secs(20);
/// プラグインが指定できる、打ち切るまでの時間の上限。
const TIMEOUT_MAX: Duration = Duration::from_secs(600);

/// プラグインが指定した打ち切るまでの時間（ミリ秒）。指定しなければ 20 秒にし、上限より長ければ上限にする。
pub fn timeout_of(ms: Option<u32>) -> Duration {
    ms.map_or(TIMEOUT, |ms| {
        Duration::from_millis(ms.into()).min(TIMEOUT_MAX)
    })
}

pub fn parse(url: &str) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|e| format!("URL「{url}」が正しくありません：{e}"))?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err(format!("http か https の URL ではありません：{url}"));
    }
    Ok(u)
}

/// 取ってきたものの見出し。url はリダイレクトをたどったあとのもの。
#[derive(Serialize)]
pub struct Head {
    pub status: u16,
    pub url: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// たどるリダイレクトの数。
const REDIRECTS: usize = 5;

/// GET で取ってくる。リダイレクトは 1 回ずつたどり、行き先ごとに allow で確かめる。
pub fn get(
    url: &Url,
    allow: impl Fn(&Url) -> Result<(), String>,
) -> Result<(Head, Vec<u8>), String> {
    get_within(url, allow, &Sent::default(), LIMIT, TIMEOUT)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

/// 送るもの。headers は名前と値。timeout は送り始めてから本文を受け取り終えるまでの長さ。
pub struct Request<'a> {
    pub method: Method,
    pub url: &'a Url,
    pub headers: &'a [(String, String)],
    pub body: Option<&'a [u8]>,
    pub timeout: Duration,
}

/// 受け取ったもの。headers は名前と値。
pub struct Reply {
    pub head: Head,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// 送り方に関わるため、指定させないヘッダー。
const FIXED: [&str; 5] = [
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "upgrade",
];

/// 別のホストへリダイレクトするときに外すヘッダー。
const PRIVATE: [&str; 3] = ["authorization", "proxy-authorization", "cookie"];

/// req を送る。リダイレクトは 1 回ずつたどり、行き先ごとに allow で確かめる。
/// 303 と、POST への 301・302 は GET に変えて本文を送らない。
pub fn send(req: &Request, allow: impl Fn(&Url) -> Result<(), String>) -> Result<Reply, String> {
    for (k, _) in req.headers {
        if FIXED.contains(&k.to_ascii_lowercase().as_str()) {
            return Err(format!("ヘッダー「{k}」は指定できません"));
        }
    }
    send_within(req, allow, &Sent::default(), LIMIT)
}

/// 取得するときに付けるヘッダー。Cookie は最初の URL と同じホストにだけ送る。
#[derive(Default)]
pub struct Sent<'a> {
    pub referer: Option<&'a str>,
    pub cookie: Option<&'a str>,
}

pub fn get_within(
    url: &Url,
    allow: impl Fn(&Url) -> Result<(), String>,
    sent: &Sent,
    limit: u64,
    timeout: Duration,
) -> Result<(Head, Vec<u8>), String> {
    let req = Request {
        method: Method::Get,
        url,
        headers: &[],
        body: None,
        timeout,
    };
    let r = send_within(&req, allow, sent, limit)?;
    Ok((r.head, r.body))
}

fn headed<B>(
    mut b: ureq::RequestBuilder<B>,
    headers: &[(String, String)],
) -> ureq::RequestBuilder<B> {
    for (k, v) in headers {
        b = b.header(k, v);
    }
    b
}

fn send_within(
    req: &Request,
    allow: impl Fn(&Url) -> Result<(), String>,
    sent: &Sent,
    limit: u64,
) -> Result<Reply, String> {
    let url = req.url;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(req.timeout))
        .http_status_as_error(false)
        .max_redirects(0)
        .user_agent(concat!("Patchouli/", env!("CARGO_PKG_VERSION")))
        .build()
        .into();
    let err = |e: ureq::Error| format!("{url}: {e}");
    let mut at = url.clone();
    let mut method = req.method;
    let mut body = req.body;
    let mut headers = req.headers.to_vec();
    let mut hops = 0;
    let mut res = loop {
        let mut hs = headers.clone();
        if let Some(r) = sent.referer {
            hs.push(("referer".into(), r.into()));
        }
        if let Some(c) = sent.cookie
            && at.host_str() == url.host_str()
        {
            hs.push(("cookie".into(), c.into()));
        }
        let u = at.as_str();
        let res = match (method, body) {
            (Method::Get, None) => headed(agent.get(u), &hs).call(),
            (Method::Get, Some(b)) => headed(agent.get(u), &hs).force_send_body().send(b),
            (Method::Delete, None) => headed(agent.delete(u), &hs).call(),
            (Method::Delete, Some(b)) => headed(agent.delete(u), &hs).force_send_body().send(b),
            (Method::Post, b) => headed(agent.post(u), &hs).send(b.unwrap_or_default()),
            (Method::Put, b) => headed(agent.put(u), &hs).send(b.unwrap_or_default()),
            (Method::Patch, b) => headed(agent.patch(u), &hs).send(b.unwrap_or_default()),
        }
        .map_err(err)?;
        let status = res.status().as_u16();
        let location = res
            .status()
            .is_redirection()
            .then(|| res.headers().get("location"))
            .flatten()
            .and_then(|v| v.to_str().ok());
        let Some(location) = location else { break res };
        if hops == REDIRECTS {
            return Err(format!("{url}: リダイレクトが多すぎます"));
        }
        hops += 1;
        let next = at
            .join(location)
            .map_err(|e| format!("{url}: リダイレクト先が正しくありません：{e}"))
            .and_then(|u| parse(u.as_str()))?;
        allow(&next).map_err(|e| format!("{url} のリダイレクト先に接続できません：{e}"))?;
        if status == 303 || (matches!(status, 301 | 302) && method == Method::Post) {
            method = Method::Get;
            body = None;
        }
        if next.host_str() != at.host_str() {
            headers.retain(|(k, _)| !PRIVATE.contains(&k.to_ascii_lowercase().as_str()));
        }
        at = next;
    };
    let text = |v: &ureq::http::HeaderValue| v.to_str().ok().map(str::to_owned);
    let head = Head {
        status: res.status().as_u16(),
        url: at.to_string(),
        kind: res.headers().get("content-type").and_then(text),
    };
    let headers = res
        .headers()
        .iter()
        .filter_map(|(k, v)| Some((k.as_str().to_owned(), text(v)?)))
        .collect();
    let body = res
        .body_mut()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .map_err(err)?;
    Ok(Reply {
        head,
        headers,
        body,
    })
}
