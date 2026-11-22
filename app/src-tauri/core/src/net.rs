//! HTTP で取ってくる。リダイレクトは 1 回ずつたどり、行き先ごとに確かめる。

use std::time::Duration;

use serde::Serialize;
pub use url::Url;

/// 一度に取ってこられる大きさ。
const LIMIT: u64 = 16 << 20;
const TIMEOUT: Duration = Duration::from_secs(20);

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

/// 取ってきたもの。頭の 4 バイトが見出しの JSON の長さで、JSON、中身と続く。
pub fn fetch(url: &Url, allow: impl Fn(&Url) -> Result<(), String>) -> Result<Vec<u8>, String> {
    let (head, body) = get(url, allow)?;
    crate::framed::join(&head, &body)
}

/// GET で取ってくる。リダイレクトは 1 回ずつたどり、行き先ごとに allow で確かめる。
pub fn get(
    url: &Url,
    allow: impl Fn(&Url) -> Result<(), String>,
) -> Result<(Head, Vec<u8>), String> {
    get_within(url, allow, &Sent::default(), LIMIT, TIMEOUT)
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
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .max_redirects(0)
        .user_agent(concat!("Patchouli/", env!("CARGO_PKG_VERSION")))
        .build()
        .into();
    let err = |e: ureq::Error| format!("{url}: {e}");
    let mut at = url.clone();
    let mut hops = 0;
    let mut res = loop {
        let mut req = agent.get(at.as_str());
        if let Some(r) = sent.referer {
            req = req.header("referer", r);
        }
        if let Some(c) = sent.cookie
            && at.host_str() == url.host_str()
        {
            req = req.header("cookie", c);
        }
        let res = req.call().map_err(err)?;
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
        allow(&next).map_err(|e| format!("{url} のリダイレクト先を取りに行けません：{e}"))?;
        at = next;
    };
    let head = Head {
        status: res.status().as_u16(),
        url: at.to_string(),
        kind: res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned),
    };
    let body = res
        .body_mut()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .map_err(err)?;
    Ok((head, body))
}
