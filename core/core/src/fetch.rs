//! Web から取り込むものを取ってくる。本文はファイルに書き、失敗は理由を付けて返す。
//! 一時的な失敗は取り直し、同じホストと全体で同時に取る数を抑える。

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};
use std::path::Path;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use patchouli_proto::{RpcError, code};
use serde::Serialize;
use serde_json::json;
use ureq::Body;
use ureq::config::Config;
use ureq::http::{HeaderMap, Response, Uri};
use ureq::unversioned::resolver::{DefaultResolver, ResolvedSocketAddrs, Resolver};
use ureq::unversioned::transport::{DefaultConnector, NextTimeout};
use url::{Host, Url};

/// 取り込める大きさの上限。
pub const LIMIT: u64 = 2 << 30;
/// 名前解決と接続を待つ長さ。
const CONNECT: Duration = Duration::from_secs(30);
/// 送ってから応答のヘッダーを受け取り終えるまでを待つ長さ。
const HEADERS: Duration = Duration::from_secs(60);
/// 本文が届かないまま待つ長さ。
const IDLE: Duration = Duration::from_secs(60);
/// 取り直す回数。
const RETRIES: u32 = 3;
/// 取り直すまでの間の上限。
const BACKOFF_MAX: f64 = 30.0;
/// Retry-After がこれより長ければ、待たずに失敗にする。
const WAIT_MAX: Duration = Duration::from_secs(120);
/// 429 に Retry-After がないときに待つ長さ。
const RATE_WAIT: Duration = Duration::from_secs(60);
const RETRY_STATUS: [u16; 6] = [408, 429, 500, 502, 503, 504];
const PER_HOST: usize = 2;
const TOTAL: usize = 4;
/// たどるリダイレクトの数。
const REDIRECTS: usize = 5;
/// 失敗した応答から、ボット対策の印を探すために読む長さ。
const PEEK: u64 = 64 << 10;

/// 失敗の理由。口のエラーの data の reason になる。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Http,
    Unauthorized,
    Challenge,
    NotFound,
    RateLimited,
    TooLarge,
    NotMedia,
    Empty,
    Truncated,
    Timeout,
    Network,
    Blocked,
}

/// 理由の分かる失敗。理由のない失敗は文字列のエラーから作る。
#[derive(Debug)]
pub struct Fail {
    pub message: String,
    pub reason: Option<Reason>,
    pub status: Option<u16>,
    pub retry_after: Option<u64>,
}

impl Fail {
    pub fn new(reason: Reason, message: impl Into<String>) -> Fail {
        Fail {
            message: message.into(),
            reason: Some(reason),
            status: None,
            retry_after: None,
        }
    }

    fn with_status(mut self, status: u16) -> Fail {
        self.status = Some(status);
        self
    }

    fn with_after(mut self, secs: Option<u64>) -> Fail {
        self.retry_after = secs;
        self
    }
}

impl From<String> for Fail {
    fn from(message: String) -> Fail {
        Fail {
            message,
            reason: None,
            status: None,
            retry_after: None,
        }
    }
}

impl From<&str> for Fail {
    fn from(message: &str) -> Fail {
        message.to_owned().into()
    }
}

impl From<Fail> for RpcError {
    fn from(f: Fail) -> RpcError {
        let data = f.reason.map(|reason| {
            let mut d = json!({ "reason": reason });
            if let Some(s) = f.status {
                d["status"] = json!(s);
            }
            if let Some(s) = f.retry_after {
                d["retryAfter"] = json!(s);
            }
            d
        });
        RpcError {
            code: code::FAILED,
            message: f.message,
            data,
        }
    }
}

/// 取りに行くもの。
pub struct Ask<'a> {
    pub url: &'a Url,
    /// すべての行き先に送る
    pub referer: Option<&'a str>,
    /// 最初の URL と同じホストにだけ送る。どこにも残さない
    pub cookie: Option<&'a str>,
    pub user_agent: Option<&'a str>,
    pub accept: Option<&'a str>,
    /// プライベートなアドレスに行かせない
    pub guard: bool,
    /// 接続の失敗と一時的な失敗を取り直す
    pub retry: bool,
    /// 全体を打ち切るまでの長さ
    pub within: Option<Duration>,
}

/// 取れた応答（2xx）。本文はまだ読んでいない。持っているあいだは同時に取る数に入る。
pub struct Got {
    /// リダイレクトをたどったあとの URL
    pub url: Url,
    res: Response<Body>,
    _slot: Slot,
}

impl Got {
    pub fn header(&self, name: &str) -> Option<String> {
        header(self.res.headers(), name)
    }

    /// 本文を to に書き、書いた大きさを返す。limit を超えたら失敗にする。
    pub fn save(mut self, to: &Path, limit: u64) -> Result<u64, Fail> {
        let len = self
            .header("content-length")
            .and_then(|v| v.trim().parse::<u64>().ok());
        // 圧縮を解いて読むと、Content-Length と合わない
        let encoded = self
            .header("content-encoding")
            .is_some_and(|e| !e.trim().is_empty() && !e.trim().eq_ignore_ascii_case("identity"));
        if len.is_some_and(|n| n > limit) {
            return Err(too_large());
        }
        let wrote = |e: io::Error| Fail::from(format!("{}: {e}", to.display()));
        let mut out = File::create(to).map_err(wrote)?;
        let url = &self.url;
        let mut r = self.res.body_mut().as_reader();
        let mut buf = vec![0u8; 256 << 10];
        let mut got = 0u64;
        loop {
            let n = match r.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(read_failed(url, e)),
            };
            got += n as u64;
            if got > limit {
                return Err(too_large());
            }
            out.write_all(&buf[..n]).map_err(wrote)?;
        }
        out.flush().map_err(wrote)?;
        if let Some(n) = len
            && !encoded
            && got < n
        {
            return Err(Fail::new(
                Reason::Truncated,
                format!("{url}: 途中で切れました（{got} / {n} バイト）"),
            ));
        }
        Ok(got)
    }

    /// 本文を limit まで読む。残りは読まない。
    pub fn read(mut self, limit: u64) -> Result<Vec<u8>, Fail> {
        let mut out = Vec::new();
        let url = &self.url;
        self.res
            .body_mut()
            .as_reader()
            .take(limit)
            .read_to_end(&mut out)
            .map_err(|e| read_failed(url, e))?;
        Ok(out)
    }
}

fn too_large() -> Fail {
    Fail::new(
        Reason::TooLarge,
        format!("大きすぎるため取り込めません（上限：{} GB）", LIMIT >> 30),
    )
}

fn read_failed(url: &Url, e: io::Error) -> Fail {
    let timed = e.kind() == io::ErrorKind::TimedOut
        || e.get_ref()
            .and_then(|x| x.downcast_ref::<ureq::Error>())
            .is_some_and(|x| matches!(x, ureq::Error::Timeout(_)));
    let reason = if timed {
        Reason::Timeout
    } else if e.kind() == io::ErrorKind::UnexpectedEof {
        Reason::Truncated
    } else {
        Reason::Network
    };
    Fail::new(reason, format!("{url}: {e}"))
}

fn header(h: &HeaderMap, name: &str) -> Option<String> {
    let v = h.get(name)?.as_bytes();
    Some(match std::str::from_utf8(v) {
        Ok(s) => s.to_owned(),
        Err(_) => v.iter().map(|&b| char::from(b)).collect(),
    })
}

/// 取りに行く。2xx でなければ理由を付けて失敗にする。
pub fn open(ask: &Ask) -> Result<Got, Fail> {
    let host = ask.url.host_str().unwrap_or_default().to_ascii_lowercase();
    let proxy = ureq::Proxy::try_from_env();
    let agent = agent(ask, proxy.clone());
    let mut attempt = 0;
    loop {
        let slot = enter(&host);
        let wait = match once(ask, &agent, proxy.as_ref()) {
            Ok((url, mut res)) => {
                let status = res.status().as_u16();
                let ok = (200..300).contains(&status);
                if ok && !flagged(res.headers()) {
                    return Ok(Got {
                        url,
                        res,
                        _slot: slot,
                    });
                }
                let mut peek = Vec::new();
                let _ = res.body_mut().as_reader().take(PEEK).read_to_end(&mut peek);
                if flagged(res.headers()) || challenge(status, res.headers(), &peek) {
                    return Err(Fail::new(
                        Reason::Challenge,
                        format!("{url}: ボット対策の確認が求められたため、取得できませんでした"),
                    )
                    .with_status(status));
                }
                let after = retry_after(res.headers());
                if !ask.retry || !RETRY_STATUS.contains(&status) || attempt == RETRIES {
                    return Err(failed_status(&url, status, after));
                }
                let wait = match (after, status) {
                    (Some(s), _) => Duration::from_secs(s),
                    (None, 429) => RATE_WAIT,
                    _ => backoff(attempt),
                };
                if wait > WAIT_MAX {
                    return Err(Fail::new(
                        Reason::RateLimited,
                        format!(
                            "{url}: 混み合っているため取得できませんでした（{} 秒後から取得できます）",
                            wait.as_secs()
                        ),
                    )
                    .with_status(status)
                    .with_after(Some(wait.as_secs())));
                }
                if status == 429 {
                    pause(
                        &url.host_str().unwrap_or_default().to_ascii_lowercase(),
                        wait,
                    );
                }
                wait
            }
            Err(Broke::Done(f)) => return Err(f),
            Err(Broke::Call { fail, retry }) => {
                if !ask.retry || attempt == RETRIES || !retry {
                    return Err(fail);
                }
                backoff(attempt)
            }
        };
        drop(slot);
        std::thread::sleep(wait);
        attempt += 1;
    }
}

enum Broke {
    /// 送れなかった。retry なら取り直せる
    Call {
        fail: Fail,
        retry: bool,
    },
    Done(Fail),
}

fn agent(ask: &Ask, proxy: Option<ureq::Proxy>) -> ureq::Agent {
    let ua = ask
        .user_agent
        .filter(|u| !u.trim().is_empty())
        .unwrap_or(concat!("Patchouli/", env!("CARGO_PKG_VERSION")));
    let config = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .proxy(proxy)
        .user_agent(ua)
        .timeout_global(ask.within)
        .timeout_resolve(Some(CONNECT))
        .timeout_connect(Some(CONNECT))
        .timeout_recv_response(Some(HEADERS))
        .timeout_per_read(Some(IDLE))
        .build();
    if ask.guard {
        ureq::Agent::with_parts(config, DefaultConnector::default(), Guarded)
    } else {
        config.into()
    }
}

/// 1 回取りに行く。リダイレクトは 1 回ずつたどる。
fn once(
    ask: &Ask,
    agent: &ureq::Agent,
    proxy: Option<&ureq::Proxy>,
) -> Result<(Url, Response<Body>), Broke> {
    let mut at = ask.url.clone();
    let mut hops = 0;
    loop {
        if ask.guard {
            through_proxy(&at, proxy).map_err(Broke::Done)?;
        }
        let mut req = agent.get(at.as_str());
        if let Some(r) = ask.referer {
            req = req.header("referer", r);
        }
        if let Some(c) = ask.cookie
            && at.host_str() == ask.url.host_str()
        {
            req = req.header("cookie", c);
        }
        if let Some(a) = ask.accept {
            req = req.header("accept", a);
        }
        let res = req.call().map_err(|e| Broke::Call {
            retry: retryable(&e),
            fail: failed_call(&at, e),
        })?;
        let status = res.status();
        let location = status
            .is_redirection()
            .then(|| header(res.headers(), "location"))
            .flatten();
        let Some(location) = location else {
            return Ok((at, res));
        };
        let bad = |m: String| Broke::Done(Fail::new(Reason::Http, m).with_status(status.as_u16()));
        if hops == REDIRECTS {
            return Err(bad(format!("{}: リダイレクトが多すぎます", ask.url)));
        }
        hops += 1;
        let next = at
            .join(&location)
            .map_err(|e| format!("{}: リダイレクト先が正しくありません：{e}", ask.url))
            .and_then(|u| crate::net::parse(u.as_str()))
            .map_err(bad)?;
        at = next;
    }
}

fn retryable(e: &ureq::Error) -> bool {
    use io::ErrorKind as K;
    match e {
        ureq::Error::Timeout(t) => matches!(t, ureq::Timeout::Connect | ureq::Timeout::Resolve),
        ureq::Error::ConnectionFailed => true,
        ureq::Error::Io(e) => {
            !is_blocked(e)
                && matches!(
                    e.kind(),
                    K::ConnectionRefused
                        | K::ConnectionReset
                        | K::ConnectionAborted
                        | K::NotConnected
                        | K::TimedOut
                        | K::HostUnreachable
                        | K::NetworkUnreachable
                        | K::AddrNotAvailable
                        | K::UnexpectedEof
                        | K::BrokenPipe
                )
        }
        _ => false,
    }
}

fn failed_call(url: &Url, e: ureq::Error) -> Fail {
    if let ureq::Error::Io(io) = &e
        && is_blocked(io)
    {
        return blocked(url);
    }
    let timed = match &e {
        ureq::Error::Timeout(_) => true,
        ureq::Error::Io(io) => io.kind() == io::ErrorKind::TimedOut,
        _ => false,
    };
    let reason = if timed {
        Reason::Timeout
    } else {
        Reason::Network
    };
    Fail::new(reason, format!("{url}: {e}"))
}

fn failed_status(url: &Url, status: u16, after: Option<u64>) -> Fail {
    let (reason, message) = match status {
        401 | 403 => (
            Reason::Unauthorized,
            format!("{url}: アクセスが拒否されました（{status}）"),
        ),
        404 | 410 => (
            Reason::NotFound,
            format!("{url}: 見つかりません（{status}）"),
        ),
        429 => (
            Reason::RateLimited,
            format!("{url}: 混み合っているため取得できませんでした（{status}）"),
        ),
        _ => (
            Reason::Http,
            format!("{url}: 取得に失敗しました（{status}）"),
        ),
    };
    Fail::new(reason, message)
        .with_status(status)
        .with_after(after)
}

/// 状態によらず、ボット対策のチャレンジだと名乗っている応答か。
fn flagged(h: &HeaderMap) -> bool {
    header(h, "cf-mitigated").is_some_and(|v| v.trim().eq_ignore_ascii_case("challenge"))
        || header(h, "x-amzn-waf-action").is_some_and(|v| {
            let v = v.trim();
            v.eq_ignore_ascii_case("challenge") || v.eq_ignore_ascii_case("captcha")
        })
}

/// 403・429・503 に、ボット対策のサービスのチャレンジの印があるか。
fn challenge(status: u16, h: &HeaderMap, body: &[u8]) -> bool {
    if !matches!(status, 403 | 429 | 503) {
        return false;
    }
    if h.contains_key("x-datadome") || h.contains_key("x-dd-b") {
        return true;
    }
    const MARKS: [&str; 16] = [
        // Cloudflare
        "/cdn-cgi/challenge-platform",
        "cf_chl_",
        "cf-chl-",
        "challenges.cloudflare.com",
        // DataDome
        "captcha-delivery.com",
        // PerimeterX
        "px-captcha",
        "_pxcaptcha",
        "perimeterx",
        // Akamai
        "bm-verify",
        "_sec/cp_challenge",
        // Imperva
        "_incapsula_resource",
        // AWS WAF
        "awswafintegration",
        "aws-waf-token",
        // 共通の CAPTCHA
        "g-recaptcha",
        "hcaptcha.com",
        "h-captcha",
    ];
    let text = String::from_utf8_lossy(body).to_ascii_lowercase();
    MARKS.iter().any(|m| text.contains(m))
}

/// Retry-After の秒数。日時なら今からの秒数にする。
fn retry_after(h: &HeaderMap) -> Option<u64> {
    let v = header(h, "retry-after")?;
    let v = v.trim();
    if let Ok(n) = v.parse::<u64>() {
        return Some(n);
    }
    let at = http_date(v)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
    Some(at.saturating_sub(now))
}

/// IMF-fixdate（例：Sun, 06 Nov 1994 08:49:37 GMT）を UNIX 時間の秒にする。
fn http_date(s: &str) -> Option<u64> {
    let (_, rest) = s.split_once(',')?;
    let p: Vec<&str> = rest.split_whitespace().collect();
    let [day, month, year, time, ..] = p.as_slice() else {
        return None;
    };
    const MONTHS: [&str; 12] = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    let m = MONTHS.iter().position(|x| x.eq_ignore_ascii_case(month))? as i64 + 1;
    let (d, y): (i64, i64) = (day.parse().ok()?, year.parse().ok()?);
    let t: Vec<i64> = time.split(':').filter_map(|x| x.parse().ok()).collect();
    let [h, mi, se] = t.as_slice() else {
        return None;
    };
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    u64::try_from(days * 86_400 + h * 3_600 + mi * 60 + se).ok()
}

/// attempt 回目の失敗のあとに待つ長さ。1 秒から倍にしていき、ずらす。
fn backoff(attempt: u32) -> Duration {
    let base = f64::from(1u32 << attempt.min(5)).min(BACKOFF_MAX);
    let r = (uuid::Uuid::new_v4().as_u128() as u64 >> 11) as f64 / (1u64 << 53) as f64;
    Duration::from_secs_f64((base * (0.5 + r)).clamp(1.0, BACKOFF_MAX))
}

/// 同時に取っている数と、429 を受けて止めているホスト。
struct Gate {
    running: BTreeMap<String, usize>,
    total: usize,
    paused: BTreeMap<String, Instant>,
}

static GATE: Mutex<Gate> = Mutex::new(Gate {
    running: BTreeMap::new(),
    total: 0,
    paused: BTreeMap::new(),
});
static FREED: Condvar = Condvar::new();

fn gate() -> MutexGuard<'static, Gate> {
    GATE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 同時に取る数の 1 つ分。手放すと待っているほかの取得が進む。
struct Slot(String);

impl Drop for Slot {
    fn drop(&mut self) {
        let mut g = gate();
        g.total -= 1;
        if let Some(n) = g.running.get_mut(&self.0) {
            *n -= 1;
            if *n == 0 {
                g.running.remove(&self.0);
            }
        }
        FREED.notify_all();
    }
}

/// host を取れるまで待つ。止めているあいだと、数がいっぱいのあいだは待つ。
fn enter(host: &str) -> Slot {
    let mut g = gate();
    loop {
        let now = Instant::now();
        let paused = match g.paused.get(host) {
            Some(&until) if until > now => Some(until - now),
            Some(_) => {
                g.paused.remove(host);
                None
            }
            None => None,
        };
        let used = g.running.get(host).copied().unwrap_or(0);
        if paused.is_none() && g.total < TOTAL && used < PER_HOST {
            g.total += 1;
            *g.running.entry(host.to_owned()).or_default() += 1;
            return Slot(host.to_owned());
        }
        g = match paused {
            Some(d) => {
                FREED
                    .wait_timeout(g, d)
                    .unwrap_or_else(PoisonError::into_inner)
                    .0
            }
            None => FREED.wait(g).unwrap_or_else(PoisonError::into_inner),
        };
    }
}

/// host へのほかの取得を d のあいだ止める。
fn pause(host: &str, d: Duration) {
    let until = Instant::now() + d;
    let mut g = gate();
    let at = g.paused.entry(host.to_owned()).or_insert(until);
    *at = (*at).max(until);
}

/// 確かめた IP だけに接続させる名前解決。プライベートなアドレスに解決されたら断る。
#[derive(Debug)]
struct Guarded;

impl Resolver for Guarded {
    fn resolve(
        &self,
        uri: &Uri,
        config: &Config,
        timeout: NextTimeout,
    ) -> Result<ResolvedSocketAddrs, ureq::Error> {
        let addrs = DefaultResolver::default().resolve(uri, config, timeout)?;
        // プロキシそのものの名前解決は確かめない
        let proxy = config.proxy().is_some_and(|p| uri.host() == Some(p.host()));
        if !proxy && addrs.iter().any(|a| !public(a.ip())) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, Blocked).into());
        }
        Ok(addrs)
    }
}

#[derive(Debug)]
struct Blocked;

impl std::fmt::Display for Blocked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("プライベートなアドレスには接続しません")
    }
}

impl std::error::Error for Blocked {}

fn is_blocked(e: &io::Error) -> bool {
    e.get_ref().is_some_and(|x| x.is::<Blocked>())
}

fn blocked(url: &Url) -> Fail {
    Fail::new(
        Reason::Blocked,
        format!("{url}: プライベートなアドレスのため接続しません"),
    )
}

/// プロキシを通すときは行き先の名前解決をプロキシが行うので、手元で解決して確かめる。
fn through_proxy(at: &Url, proxy: Option<&ureq::Proxy>) -> Result<(), Fail> {
    let Some(p) = proxy else { return Ok(()) };
    let direct = at.as_str().parse::<Uri>().is_ok_and(|u| p.is_no_proxy(&u));
    if direct || addresses(at).is_none_or(|a| a.into_iter().all(public)) {
        return Ok(());
    }
    Err(blocked(at))
}

/// page から取るものを、プライベートなアドレスに行かせないか。page のホストがプライベートなら、そのネットワークの中を見ているので確かめない。
pub fn guards(page: &str) -> bool {
    let Ok(u) = Url::parse(page) else { return true };
    addresses(&u).is_none_or(|a| a.into_iter().all(public))
}

/// url のホストのアドレス。解決できなければ None。
fn addresses(url: &Url) -> Option<Vec<IpAddr>> {
    match url.host()? {
        Host::Ipv4(a) => Some(vec![a.into()]),
        Host::Ipv6(a) => Some(vec![a.into()]),
        Host::Domain(d) => {
            let target = format!("{d}:{}", url.port_or_known_default().unwrap_or(80));
            let (tx, rx) = mpsc::sync_channel(1);
            std::thread::spawn(move || {
                let r = target
                    .to_socket_addrs()
                    .map(|a| a.map(|s| s.ip()).collect::<Vec<_>>());
                let _ = tx.send(r);
            });
            rx.recv_timeout(CONNECT)
                .ok()?
                .ok()
                .filter(|a| !a.is_empty())
        }
    }
}

/// インターネットの上のアドレスか。
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => public_v4(a),
        IpAddr::V6(a) => match a.to_ipv4_mapped() {
            Some(v4) => public_v4(v4),
            None => public_v6(a),
        },
    }
}

fn public_v4(a: Ipv4Addr) -> bool {
    let [o0, o1, ..] = a.octets();
    !(a.is_loopback()
        || a.is_private()
        || a.is_link_local()
        || a.is_unspecified()
        || a.is_multicast()
        || a.is_broadcast()
        || o0 == 0
        || (o0 == 100 && o1 & 0xC0 == 64))
}

fn public_v6(a: Ipv6Addr) -> bool {
    let s0 = a.segments()[0];
    !(a.is_loopback()
        || a.is_unspecified()
        || a.is_multicast()
        || s0 & 0xFFC0 == 0xFE80
        || s0 & 0xFFC0 == 0xFEC0
        || s0 & 0xFE00 == 0xFC00)
}
