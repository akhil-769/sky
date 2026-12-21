//! Bearer-token authentication. Access tokens are opaque random strings; the
//! database holds only their SHA-256. A token is valid only while its session and
//! device are not revoked.

use axum::extract::FromRequestParts;
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use uuid::Uuid;

use crate::crypto::{b64, random_bytes, sha256};
use crate::error::ApiError;
use crate::{ACCESS_TTL, Shared, db};

#[derive(Clone, Copy, Debug)]
pub struct Authed {
    pub account: Uuid,
    pub device: Uuid,
    pub session: Uuid,
}

impl FromRequestParts<Shared> for Authed {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &Shared) -> Result<Self, ApiError> {
        let token = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(ApiError::Unauthorized)?;
        lookup(state, token).await
    }
}

/// Resolve an access token to its live session. Used by the HTTP extractor and by
/// the WebSocket handshake (where the token arrives in the first frame, never the URL).
pub async fn lookup(state: &Shared, token: &str) -> Result<Authed, ApiError> {
    if !token.starts_with("sky_at_") || token.len() >= 128 {
        return Err(ApiError::Unauthorized);
    }
    let hash = sha256(&[token.as_bytes()]);
    // Elevated: we do not know whose token this is until we look it up.
    let mut tx = db::begin_system(&state.db).await?;
    let row: Option<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "SELECT s.account_id, s.device_id, s.id
           FROM access_tokens t
           JOIN sessions s ON s.id = t.session_id
           JOIN devices d ON d.id = s.device_id
          WHERE t.token_hash = $1 AND t.expires_at > now()
            AND s.revoked_at IS NULL AND d.revoked_at IS NULL",
    )
    .bind(&hash[..])
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    let (account, device, session) = row.ok_or(ApiError::Unauthorized)?;
    Ok(Authed {
        account,
        device,
        session,
    })
}

/// Is this session (and its device) still live? Long-lived sockets re-check this.
pub async fn session_live(state: &Shared, session: Uuid) -> Result<bool, ApiError> {
    let mut tx = db::begin_system(&state.db).await?;
    let live: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM sessions s JOIN devices d ON d.id = s.device_id
                         WHERE s.id = $1 AND s.revoked_at IS NULL AND d.revoked_at IS NULL)",
    )
    .bind(session)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(live)
}

pub struct Tokens {
    pub access: String,
    pub refresh: String,
}

pub fn new_token(prefix: &str) -> (String, [u8; 32]) {
    let t = format!("{prefix}{}", b64(&random_bytes::<32>()));
    let h = sha256(&[t.as_bytes()]);
    (t, h)
}

/// Create a session for a device and return fresh tokens. Caller's transaction
/// must be allowed to write the session row (own account, or elevated).
pub async fn open_session(
    tx: &mut db::Tx,
    account: Uuid,
    device: Uuid,
) -> Result<(Uuid, Tokens), sqlx::Error> {
    let session = Uuid::new_v4();
    let (refresh, refresh_hash) = new_token("sky_rt_");
    sqlx::query(
        "INSERT INTO sessions (id, account_id, device_id, refresh_hash) VALUES ($1, $2, $3, $4)",
    )
    .bind(session)
    .bind(account)
    .bind(device)
    .bind(&refresh_hash[..])
    .execute(&mut **tx)
    .await?;
    let access = issue_access(tx, session).await?;
    Ok((session, Tokens { access, refresh }))
}

pub async fn issue_access(tx: &mut db::Tx, session: Uuid) -> Result<String, sqlx::Error> {
    let (access, access_hash) = new_token("sky_at_");
    sqlx::query("INSERT INTO access_tokens (token_hash, session_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))")
        .bind(&access_hash[..])
        .bind(session)
        .bind(ACCESS_TTL.as_secs() as f64)
        .execute(&mut **tx)
        .await?;
    Ok(access)
}

pub fn token_json(t: &Tokens) -> serde_json::Value {
    serde_json::json!({
        "access_token": t.access,
        "refresh_token": t.refresh,
        "access_expires_in": ACCESS_TTL.as_secs(),
    })
}
