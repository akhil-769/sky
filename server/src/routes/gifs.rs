//! GIF search through a licensed provider (GIPHY), proxied so the provider never
//! sees who is searching: it gets SKY's address, a SKY API key and the search words,
//! nothing else. The words aren't logged or stored here either.
//!
//! Media URLs go back to the app signed (HMAC with the server secret), and the media
//! endpoint fetches only signed URLs, only from the provider's media hosts, only over
//! HTTPS, with redirects off and a size cap. It can't be used to reach anything else.
//! The app then sends the GIF end to end encrypted like a photo: the relay can't
//! tell a GIF from any other attachment.

use std::time::Duration;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::Shared;
use crate::auth::Authed;
use crate::crypto::{b64, ct_eq, hmac, unb64};
use crate::error::{ApiError, ApiResult};

/// Under the relay's 2 MiB blob limit, with room for encryption.
pub const MAX_GIF_BYTES: usize = 1_800_000;
const RESULTS: u32 = 24;
const HOUR: Duration = Duration::from_secs(3600);

/// Production media hosts. Tests override the whole config.
const GIPHY_MEDIA_HOSTS: &[&str] = &[
    "media.giphy.com",
    "media0.giphy.com",
    "media1.giphy.com",
    "media2.giphy.com",
    "media3.giphy.com",
    "media4.giphy.com",
    "i.giphy.com",
];

pub struct Gifs {
    pub api_base: String,
    pub key: String,
    /// Exact `host` or `host:port` values media may come from.
    pub media_hosts: Vec<String>,
    /// Tests only: allow plain http (to a local mock).
    pub allow_http: bool,
    pub client: reqwest::Client,
}

impl Gifs {
    /// GIPHY with the given API key.
    pub fn giphy(key: String) -> Self {
        Self::custom(
            "https://api.giphy.com".into(),
            key,
            GIPHY_MEDIA_HOSTS.iter().map(|h| (*h).into()).collect(),
            false,
        )
    }

    pub fn custom(
        api_base: String,
        key: String,
        media_hosts: Vec<String>,
        allow_http: bool,
    ) -> Self {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .user_agent("sky-server")
            .build()
            .expect("http client");
        Gifs {
            api_base,
            key,
            media_hosts,
            allow_http,
            client,
        }
    }

    fn host_allowed(&self, u: &reqwest::Url) -> bool {
        let scheme_ok = u.scheme() == "https" || (self.allow_http && u.scheme() == "http");
        let host = match (u.host_str(), u.port()) {
            (Some(h), Some(p)) => format!("{h}:{p}"),
            (Some(h), None) => h.to_owned(),
            _ => return false,
        };
        scheme_ok
            && u.username().is_empty()
            && u.password().is_none()
            && self.media_hosts.iter().any(|a| a == &host)
    }
}

fn sign(secret: &[u8; 32], url: &str) -> String {
    let mac = hmac(secret, &[b"SKY-v1|gif-media|", url.as_bytes()]);
    format!("{}.{}", b64(url.as_bytes()), b64(&mac[..16]))
}

fn verify(secret: &[u8; 32], token: &str) -> Option<String> {
    let (u, m) = token.split_once('.')?;
    let url = String::from_utf8(unb64(u)?).ok()?;
    let mac = hmac(secret, &[b"SKY-v1|gif-media|", url.as_bytes()]);
    ct_eq(&unb64(m)?, &mac[..16]).then_some(url)
}

#[derive(Deserialize)]
pub struct SearchQuery {
    q: Option<String>,
    offset: Option<u32>,
}

/// `GET /v1/gifs?q=` (search) or without `q` (trending).
pub async fn search(
    State(st): State<Shared>,
    me: Authed,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Json<Value>> {
    let g = st
        .gifs
        .as_ref()
        .ok_or(ApiError::Unavailable("gifs_not_configured"))?;
    st.limiter
        .hit(&format!("gifsearch:{}", me.account), 120, HOUR)?;
    let words = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if words.is_some_and(|w| w.chars().count() > 50) {
        return Err(ApiError::BadRequest("query_too_long"));
    }
    let offset = q.offset.unwrap_or(0).min(4_000).to_string();
    let limit = RESULTS.to_string();
    let mut params: Vec<(&str, &str)> = vec![
        ("api_key", &g.key),
        ("limit", &limit),
        ("offset", &offset),
        ("rating", "pg-13"),
        ("bundle", "messaging_non_clips"),
    ];
    let path = match words {
        Some(w) => {
            params.push(("q", w));
            "/v1/gifs/search"
        }
        None => "/v1/gifs/trending",
    };
    let res = g
        .client
        .get(format!("{}{path}", g.api_base))
        .query(&params)
        .send()
        .await
        .map_err(|_| ApiError::Unavailable("gif_provider_unavailable"))?;
    if !res.status().is_success() {
        return Err(ApiError::Unavailable("gif_provider_unavailable"));
    }
    let body: Value = res
        .json()
        .await
        .map_err(|_| ApiError::Unavailable("gif_provider_unavailable"))?;
    let mut out = Vec::new();
    for item in body["data"].as_array().into_iter().flatten() {
        if let Some(r) = rendition(g, &st.secret, item) {
            out.push(r);
        }
    }
    Ok(Json(
        json!({ "results": out, "attribution": "Powered by GIPHY" }),
    ))
}

/// The pieces the app needs, with signed media links. Anything odd is skipped.
fn rendition(g: &Gifs, secret: &[u8; 32], item: &Value) -> Option<Value> {
    let id = item["id"]
        .as_str()
        .filter(|s| s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric()))?;
    let pick = |names: &[&str]| {
        names.iter().find_map(|n| {
            let r = &item["images"][*n];
            let url = r["url"].as_str()?;
            let size: usize = r["size"].as_str()?.parse().ok()?;
            let w: u32 = r["width"].as_str()?.parse().ok()?;
            let h: u32 = r["height"].as_str()?.parse().ok()?;
            let parsed = reqwest::Url::parse(url).ok()?;
            (size <= MAX_GIF_BYTES
                && w > 0
                && h > 0
                && w <= 2048
                && h <= 2048
                && g.host_allowed(&parsed))
            .then(|| (url.to_owned(), w, h))
        })
    };
    let (full, w, h) = pick(&[
        "fixed_width",
        "fixed_width_downsampled",
        "fixed_height_small",
    ])?;
    let (preview, _, _) = pick(&[
        "fixed_width_small",
        "preview_gif",
        "fixed_width_downsampled",
    ])
    .unwrap_or((full.clone(), w, h));
    let title: String = item["title"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(80)
        .collect();
    Some(
        json!({ "id": id, "title": title, "w": w, "h": h, "full": sign(secret, &full), "preview": sign(secret, &preview) }),
    )
}

#[derive(Deserialize)]
pub struct MediaQuery {
    t: String,
}

/// `GET /v1/gifs/media?t=` — the bytes of a signed provider URL.
pub async fn media(
    State(st): State<Shared>,
    me: Authed,
    Query(q): Query<MediaQuery>,
) -> ApiResult<Response> {
    let g = st
        .gifs
        .as_ref()
        .ok_or(ApiError::Unavailable("gifs_not_configured"))?;
    st.limiter
        .hit(&format!("gifmedia:{}", me.account), 1_000, HOUR)?;
    let url = verify(&st.secret, &q.t).ok_or(ApiError::Forbidden("bad_media_token"))?;
    let parsed = reqwest::Url::parse(&url).map_err(|_| ApiError::Forbidden("bad_media_token"))?;
    if !g.host_allowed(&parsed) {
        return Err(ApiError::Forbidden("bad_media_host"));
    }
    let mut res = g
        .client
        .get(parsed)
        .send()
        .await
        .map_err(|_| ApiError::Unavailable("gif_provider_unavailable"))?;
    if !res.status().is_success() {
        return Err(ApiError::Unavailable("gif_provider_unavailable"));
    }
    let ctype = match res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        Some(c) if c.starts_with("image/gif") => "image/gif",
        Some(c) if c.starts_with("image/webp") => "image/webp",
        _ => return Err(ApiError::Unavailable("gif_bad_type")),
    };
    if res
        .content_length()
        .is_some_and(|n| n as usize > MAX_GIF_BYTES)
    {
        return Err(ApiError::Unavailable("gif_too_large"));
    }
    let mut buf = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| ApiError::Unavailable("gif_provider_unavailable"))?
    {
        buf.extend_from_slice(&chunk);
        if buf.len() > MAX_GIF_BYTES {
            return Err(ApiError::Unavailable("gif_too_large"));
        }
    }
    Ok((
        [
            (header::CONTENT_TYPE, ctype),
            (header::CACHE_CONTROL, "no-store"),
        ],
        buf,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_bound_to_the_url() {
        let k = [7u8; 32];
        let t = sign(&k, "https://media1.giphy.com/media/abc/200w.gif");
        assert_eq!(
            verify(&k, &t).as_deref(),
            Some("https://media1.giphy.com/media/abc/200w.gif")
        );
        assert_eq!(verify(&[8u8; 32], &t), None);
        let (_, mac) = t.split_once('.').unwrap();
        let forged = format!("{}.{mac}", b64(b"https://169.254.169.254/latest/meta-data"));
        assert_eq!(verify(&k, &forged), None);
        assert_eq!(verify(&k, "nonsense"), None);
    }

    #[test]
    fn only_provider_media_hosts_over_https() {
        let g = Gifs::giphy("k".into());
        let ok = |u: &str| g.host_allowed(&reqwest::Url::parse(u).unwrap());
        assert!(ok("https://media2.giphy.com/media/x/200w.gif"));
        assert!(!ok("http://media2.giphy.com/media/x/200w.gif"));
        assert!(!ok("https://evil.example/x.gif"));
        assert!(!ok("https://media2.giphy.com.evil.example/x.gif"));
        assert!(!ok("https://user:pw@media2.giphy.com/x.gif"));
        assert!(!ok("https://media2.giphy.com:8443/x.gif"));
        assert!(!ok("https://127.0.0.1/x.gif"));
    }
}
