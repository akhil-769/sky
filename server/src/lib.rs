//! SKY identity server and message relay (Phases 2–3).
//!
//! Scope: device-key accounts, sessions, usernames, directory, connection
//! requests, QR and pairing codes, blocks, recovery with Registration Lock.
//! It never receives message plaintext or private keys: messages arrive already
//! encrypted on the device, and identity proofs are Ed25519 signatures made on
//! the device.

pub mod auth;
pub mod crypto;
pub mod db;
pub mod error;
pub mod hub;
pub mod kt;
pub mod push;
pub mod ratelimit;
pub mod routes;
pub mod sealed;
pub mod username;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::{ConnectInfo, MatchedPath, Request};
use axum::middleware::{self, Next};
use axum::response::Response;
use sqlx::PgPool;

pub use ratelimit::RateLimiter;

pub struct AppState {
    pub db: PgPool,
    /// Server secret for HMAC of low-entropy codes. Never logged, never in git.
    pub secret: [u8; 32],
    pub limiter: RateLimiter,
    pub hub: hub::Hub,
    /// Issues sealed-sender certificates (ADR-018).
    pub sealed: sealed::Issuer,
    /// GIF provider proxy; None when no provider key is configured.
    pub gifs: Option<routes::gifs::Gifs>,
    /// Push providers (FCM, APNs); none configured means no pushes are sent.
    pub push: push::Push,
    /// Bytes of unexpired attachments one account may hold (tests lower it).
    pub blob_quota: std::sync::atomic::AtomicI64,
    /// Key transparency (ADR-024): its keys, and the directory, opened on first use.
    pub kt_keys: kt::KtKeys,
    kt: tokio::sync::OnceCell<Arc<kt::Kt>>,
}

impl AppState {
    /// With a throwaway sealed-sender root (development and tests).
    pub fn new(db: PgPool, secret: [u8; 32]) -> Shared {
        Self::with_sealed(db, secret, sealed::Issuer::ephemeral())
    }

    pub fn with_sealed(db: PgPool, secret: [u8; 32], sealed: sealed::Issuer) -> Shared {
        Self::with_all(db, secret, sealed, None)
    }

    pub fn with_all(
        db: PgPool,
        secret: [u8; 32],
        sealed: sealed::Issuer,
        gifs: Option<routes::gifs::Gifs>,
    ) -> Shared {
        Self::with_push(db, secret, sealed, gifs, push::Push::none())
    }

    pub fn with_push(
        db: PgPool,
        secret: [u8; 32],
        sealed: sealed::Issuer,
        gifs: Option<routes::gifs::Gifs>,
        push: push::Push,
    ) -> Shared {
        Self::with_kt(db, secret, sealed, gifs, push, kt::KtKeys::development())
    }

    pub fn with_kt(
        db: PgPool,
        secret: [u8; 32],
        sealed: sealed::Issuer,
        gifs: Option<routes::gifs::Gifs>,
        push: push::Push,
        kt_keys: kt::KtKeys,
    ) -> Shared {
        Arc::new(AppState {
            kt_keys,
            kt: tokio::sync::OnceCell::new(),
            gifs,
            push,
            blob_quota: std::sync::atomic::AtomicI64::new(routes::messaging::BLOB_QUOTA),
            db,
            secret,
            limiter: RateLimiter::default(),
            hub: hub::Hub::default(),
            sealed,
        })
    }
}

impl AppState {
    /// The key transparency directory (opened, and created if new, on first use).
    pub async fn kt(&self) -> Result<&Arc<kt::Kt>, error::ApiError> {
        self.kt
            .get_or_try_init(|| kt::Kt::new(self.db.clone(), self.kt_keys.clone()))
            .await
            .map_err(|e| error::ApiError::Internal(format!("key transparency: {e:?}")))
    }
}

pub type Shared = Arc<AppState>;

pub const ACCESS_TTL: Duration = Duration::from_secs(15 * 60);
pub const REFRESH_IDLE_TTL: Duration = Duration::from_secs(30 * 24 * 3600);
pub const CHALLENGE_TTL: Duration = Duration::from_secs(120);
pub const PAIRING_TTL: Duration = Duration::from_secs(5 * 60);

pub fn app(state: Shared) -> Router {
    routes::router()
        .layer(middleware::from_fn(access_log))
        .with_state(state)
}

/// CORS for the browser preview only (native apps don't send Origin). Exact
/// origins from SKY_CORS_ORIGINS, comma-separated; no wildcard, no credentials.
pub fn with_cors(router: Router, origins: &str) -> Router {
    use axum::http::{HeaderValue, Method, header};
    use tower_http::cors::CorsLayer;
    let list: Vec<HeaderValue> = origins
        .split(',')
        .filter_map(|o| HeaderValue::from_str(o.trim()).ok())
        .collect();
    if list.is_empty() {
        return router;
    }
    router.layer(
        CorsLayer::new()
            .allow_origin(list)
            .allow_methods([
                Method::GET,
                Method::POST,
                Method::PATCH,
                Method::PUT,
                Method::DELETE,
            ])
            .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]),
    )
}

/// Logs method, route template, status and latency. Deliberately not the concrete
/// path (it can hold usernames or codes), headers (tokens) or bodies.
async fn access_log(req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(|p| p.as_str().to_owned())
        .unwrap_or_else(|| "<unmatched>".into());
    let start = std::time::Instant::now();
    let res = next.run(req).await;
    tracing::info!(%method, %route, status = res.status().as_u16(), ms = start.elapsed().as_millis() as u64, "request");
    res
}

/// Behind a reverse proxy every request comes from the proxy, so per-IP limits
/// would lump all users together. When the TCP peer is one of `proxies` (exact
/// addresses from SKY_TRUSTED_PROXIES, e.g. Caddy on 127.0.0.1), take the client
/// address from the **last** `X-Forwarded-For` entry, the one the proxy itself
/// appended. Anyone else's `X-Forwarded-For` is ignored, so clients can't spoof it.
pub fn with_trusted_proxies(router: Router, proxies: Vec<std::net::IpAddr>) -> Router {
    if proxies.is_empty() {
        return router;
    }
    let proxies = Arc::new(proxies);
    router.layer(middleware::from_fn(move |mut req: Request, next: Next| {
        let proxies = proxies.clone();
        async move {
            let peer = req
                .extensions()
                .get::<ConnectInfo<SocketAddr>>()
                .map(|c| c.0);
            if let Some(peer) = peer.filter(|p| proxies.contains(&p.ip())) {
                let forwarded = req
                    .headers()
                    .get_all("x-forwarded-for")
                    .iter()
                    .filter_map(|v| v.to_str().ok())
                    .flat_map(|v| v.split(','))
                    .map(str::trim)
                    .rfind(|v| !v.is_empty())
                    .and_then(|v| v.parse::<std::net::IpAddr>().ok());
                if let Some(ip) = forwarded {
                    req.extensions_mut()
                        .insert(ConnectInfo(SocketAddr::new(ip, peer.port())));
                }
            }
            next.run(req).await
        }
    }))
}

/// Client IP used as a rate-limit key (the real client when behind a trusted proxy,
/// see [`with_trusted_proxies`]).
pub fn client_ip(ci: &ConnectInfo<SocketAddr>) -> String {
    ci.0.ip().to_string()
}

/// The client's network range, for limits that rotating addresses must not escape:
/// IPv4 /24, IPv6 /48 (one site's allocation).
pub fn client_range(ci: &ConnectInfo<SocketAddr>) -> String {
    match ci.0.ip() {
        std::net::IpAddr::V4(a) => {
            let o = a.octets();
            format!("{}.{}.{}.0/24", o[0], o[1], o[2])
        }
        std::net::IpAddr::V6(a) => match a.to_ipv4_mapped() {
            Some(v4) => {
                let o = v4.octets();
                format!("{}.{}.{}.0/24", o[0], o[1], o[2])
            }
            None => {
                let s = a.segments();
                format!("{:x}:{:x}:{:x}::/48", s[0], s[1], s[2])
            }
        },
    }
}

/// Takes the single-active-instance lock on `conn` (held while the connection lives).
/// With `wait`, blocks until the active instance stops; otherwise returns whether it
/// was free.
pub async fn take_active_lock(
    conn: &mut sqlx::PgConnection,
    wait: bool,
) -> Result<bool, sqlx::Error> {
    let got: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(ACTIVE_LOCK)
        .fetch_one(&mut *conn)
        .await?;
    if got || !wait {
        return Ok(got);
    }
    sqlx::query("SELECT pg_advisory_lock($1)")
        .bind(ACTIVE_LOCK)
        .execute(&mut *conn)
        .await?;
    Ok(true)
}

/// Key for the single-active-instance lock ("SKY-ACT" in ASCII).
pub const ACTIVE_LOCK: i64 = 0x0053_4b59_2d41_4354;

/// Delete expired challenges, access tokens and pairing codes.
/// Activity pushes an opted-in account's deletion date forward (Phase 7). Called
/// on login and token refresh, which an app in use does every 15 minutes; the
/// date only changes once a day, so it records nothing finer than the day.
pub async fn touch_activity(tx: &mut db::Tx, account: uuid::Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE accounts SET delete_after = current_date + autodelete_days
          WHERE id = $1 AND autodelete_days IS NOT NULL
            AND delete_after < current_date + autodelete_days",
    )
    .bind(account)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn sweep(db: &PgPool) -> Result<(), sqlx::Error> {
    let mut tx = db::begin_system(db).await?;
    // Accounts inactive past the period their owner chose (with everything tied
    // to them: devices, keys, sessions, connections, queued messages, files).
    let gone: Vec<String> = sqlx::query_scalar(
        "DELETE FROM accounts WHERE delete_after < current_date RETURNING username",
    )
    .fetch_all(&mut *tx)
    .await?;
    for username in &gone {
        kt::enqueue(&mut tx, username, &kt::Entry::Deleted).await?;
    }
    sqlx::query("DELETE FROM challenges WHERE expires_at < now() - interval '1 hour'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM access_tokens WHERE expires_at < now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM pairing_codes WHERE expires_at < now() - interval '1 hour'")
        .execute(&mut *tx)
        .await?;
    // Expired ciphertext is deleted even if it was never delivered.
    sqlx::query("DELETE FROM envelopes WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM vibes WHERE created_at < now() - interval '1 day'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM blobs WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await?;
    // Used-up view-limited blobs whose last ticket was never redeemed.
    sqlx::query(
        "DELETE FROM blobs WHERE max_views IS NOT NULL AND views >= max_views
            AND opened_at < now() - interval '2 minutes'",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM device_links WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await?;
    // Group messages expire with the group's timer (or after 7 days); unused invites,
    // links and key packages of revoked devices go too. Reports are kept 90 days.
    sqlx::query("DELETE FROM group_messages WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM group_invites WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM group_links WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM reports WHERE created_at < now() - interval '90 days'")
        .execute(&mut *tx)
        .await?;
    // Security events are shown for 90 days, then forgotten.
    sqlx::query("DELETE FROM security_events WHERE created_at < now() - interval '90 days'")
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

#[cfg(test)]
mod range_tests {
    use super::*;

    #[test]
    fn ranges_group_neighbours_and_unwrap_mapped_v4() {
        let r = |s: &str| client_range(&ConnectInfo(s.parse::<SocketAddr>().unwrap()));
        assert_eq!(r("203.0.113.7:1"), "203.0.113.0/24");
        assert_eq!(r("203.0.113.250:1"), r("203.0.113.7:1"));
        assert_ne!(r("203.0.114.7:1"), r("203.0.113.7:1"));
        assert_eq!(r("[2001:db8:abcd:12::1]:1"), "2001:db8:abcd::/48");
        assert_eq!(r("[2001:db8:abcd:ffff::9]:1"), r("[2001:db8:abcd:12::1]:1"));
        assert_eq!(r("[::ffff:203.0.113.9]:1"), "203.0.113.0/24");
    }
}
