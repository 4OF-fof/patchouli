wit_bindgen::generate!({
    inline: "
        package local:youtube;

        world youtube {
            include patchouli:plugin/link-thumbnail-role@0.23.0;
            include patchouli:plugin/link-details-role@0.23.0;
        }
    ",
    path: "../../../sdk/plugin/wit",
    world: "local:youtube/youtube",
    generate_all,
});

use std::io::Cursor;

use exports::patchouli::plugin as role;
use patchouli::plugin::host;
use patchouli::plugin::types::{
    Detail, DetailsResult, Dimensions, Fetched, Fit, Method, Request, ThumbnailResult,
};

struct YouTube;

/// URL の動画の ID。
fn video_of(url: &str) -> Option<String> {
    let rest = url.split_once("://")?.1;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = rest[..end].to_ascii_lowercase();
    let host = host.rsplit_once('@').map_or(host.as_str(), |(_, h)| h);
    let host = host.split(':').next().unwrap_or(host);
    let tail = &rest[end..];
    let (path, query) = match tail.split_once('?') {
        Some((p, q)) => (p, q.split('#').next().unwrap_or(q)),
        None => (tail.split('#').next().unwrap_or(tail), ""),
    };
    let id = if host == "youtu.be" {
        path.trim_start_matches('/').split('/').next()
    } else {
        query
            .split('&')
            .find_map(|kv| kv.strip_prefix("v="))
            .or_else(|| {
                let mut seg = path.trim_start_matches('/').split('/');
                matches!(seg.next(), Some("shorts" | "embed" | "live"))
                    .then(|| seg.next())
                    .flatten()
            })
    }?;
    let id: String = id
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .collect();
    (!id.is_empty()).then_some(id)
}

fn get(url: String) -> Result<Fetched, String> {
    host::fetch(&Request {
        method: Method::Get,
        url,
        headers: Vec::new(),
        body: None,
        timeout_ms: None,
    })
}

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

impl role::link_thumbnail::Guest for YouTube {
    /// 動画の ID から決まる画像。hqdefault は 4:3 で上下に黒い帯が付いているので、16:9 に切り抜く。
    fn thumbnail(url: String, edge: u32) -> Result<Option<ThumbnailResult>, String> {
        let Some(id) = video_of(&url) else {
            return Ok(None);
        };
        let f = get(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"))?;
        if f.status >= 400 {
            return Ok(None);
        }
        let img = image::load_from_memory(&f.body).map_err(|e| e.to_string())?;
        let (w, h) = (img.width(), img.height());
        let ch = (w * 9 / 16).min(h);
        let img = img.crop_imm(0, (h - ch) / 2, w, ch);
        let img = if w > edge {
            img.thumbnail(edge, edge)
        } else {
            img
        };
        let mut png = Vec::new();
        img.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        Ok(Some(ThumbnailResult {
            image: Some(png),
            size: Some(Dimensions {
                width: w,
                height: ch,
            }),
            fit: Fit::Center,
            media: None,
        }))
    }
}

impl role::link_details::Guest for YouTube {
    /// oEmbed の動画のタイトル。タイトルで検索できるようにする。
    fn details(url: String) -> Result<DetailsResult, String> {
        let f = get(format!(
            "https://www.youtube.com/oembed?format=json&url={}",
            encode(&url)
        ))?;
        if f.status >= 400 {
            return Ok(DetailsResult {
                rows: Vec::new(),
                text: None,
            });
        }
        let o: serde_json::Value = serde_json::from_slice(&f.body).map_err(|e| e.to_string())?;
        let title = o
            .get("title")
            .and_then(|t| t.as_str())
            .filter(|t| !t.is_empty())
            .map(str::to_owned);
        Ok(DetailsResult {
            rows: title
                .iter()
                .map(|t| Detail {
                    label: "タイトル".into(),
                    value: t.clone(),
                    filter: None,
                })
                .collect(),
            text: title,
        })
    }
}

export!(YouTube);
