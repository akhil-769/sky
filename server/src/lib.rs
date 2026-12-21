//! SKY identity server and message relay (Phases 2–3).
//!
//! Scope: device-key accounts, sessions, usernames, directory, connection
//! requests, QR and pairing codes, blocks, recovery with Registration Lock.
//! It never receives message plaintext or private keys: there are no message
//! endpoints in this phase, and identity proofs are Ed25519 signatures made on
//! the device.

pub mod auth;
pub mod crypto;
pub mod db;
pub mod error;
pub mod hub;
pub mod ratelimit;
pub mod routes;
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
}

impl AppState {
    pub fn new(db: PgPool, secret: [u8; 32]) -> Shared {
        Arc::new(AppState {
            db,
            secret,
            limiter: RateLimiter::default(),
            hub: hub::Hub::default(),
        })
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

/// Client IP used as a rate-limit key. Behind a reverse proxy this is the proxy's
/// address; production must put the real client address in ConnectInfo (Phase 9).
pub fn client_ip(ci: &ConnectInfo<SocketAddr>) -> String {
    ci.0.ip().to_string()
}

/// Delete expired challenges, access tokens and pairing codes.
pub async fn sweep(db: &PgPool) -> Result<(), sqlx::Error> {
    let mut tx = db::begin_system(db).await?;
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
    sqlx::query("DELETE FROM blobs WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}
