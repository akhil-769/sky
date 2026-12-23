//! Sealed sender (ADR-018): certificates, access keys, and the anonymous send.
//!
//! The sealed send is the one way to queue a message without saying who you are.
//! The relay still learns the recipient, the size, the time, and the sender's IP
//! address (sealed sender does not hide network metadata). Abuse controls: the
//! recipient's access key, an IP rate limit, a per-recipient rate limit, and only
//! `message` envelopes (receipts and Ghost-Mode signals stay identified).

use std::net::SocketAddr;
use std::time::Duration;

use axum::Json;
use axum::extract::{ConnectInfo, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use super::messaging::{
    MAX_ENVELOPE, TTL_MAX, TTL_MIN, enqueue, envelope_frame, live_devices, match_devices, ms,
};
use crate::auth::Authed;
use crate::crypto::{self, b64, unb64, unb64_fixed};
use crate::error::{ApiError, ApiResult};
use crate::{Shared, client_ip, db, username};

const MINUTE: Duration = Duration::from_secs(60);
pub const ACCESS_KEY_HEADER: &str = "unidentified-access-key";

/// A sender certificate for this device: my username, my Signal device id, and my
/// identity key, valid for 24 hours.
pub async fn certificate(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    st.limiter.hit(&format!("cert:{}", me.device), 30, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let row: Option<(String, Option<i32>, Option<Vec<u8>>)> = sqlx::query_as(
        "SELECT a.username, d.signal_device_id, d.signal_identity_key
           FROM devices d JOIN accounts a ON a.id = d.account_id
          WHERE d.id = $1 AND d.revoked_at IS NULL",
    )
    .bind(me.device)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    let (name, Some(device), Some(identity)) = row.ok_or(ApiError::Unauthorized)? else {
        return Err(ApiError::Conflict("no_keys"));
    };
    let now = ms(OffsetDateTime::now_utc()) as u64;
    let (cert, expires) = st
        .sealed
        .issue(&name, device, &identity, now)
        .ok_or_else(|| ApiError::Internal("certificate".into()))?;
    Ok(Json(json!({
        "certificate": b64(&cert),
        "expires_at": expires,
        "trust_root": b64(st.sealed.trust_root()),
    })))
}

#[derive(Deserialize)]
pub struct AccessKeyReq {
    key: String,
}

/// Set (or rotate) my access key. Anyone holding the old key can no longer send
/// sealed messages to me.
pub async fn set_access_key(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<AccessKeyReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("akey:{}", me.account), 30, MINUTE)?;
    let key: [u8; 16] = unb64_fixed(&req.key).ok_or(ApiError::BadRequest("bad_key"))?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query(
        "INSERT INTO access_keys (account_id, key_hash) VALUES ($1, $2)
         ON CONFLICT (account_id) DO UPDATE SET key_hash = EXCLUDED.key_hash, updated_at = now()",
    )
    .bind(me.account)
    .bind(&crypto::sha256(&[b"SKY-v1|access-key|", &key])[..])
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct SealedReq {
    to: String,
    body: String,
    ttl: i64,
    devices: Vec<i32>,
    /// Wake the recipient's offline devices with a content-free push. Senders mark
    /// receipts, typing and syncs non-urgent so they never wake anyone. Default true.
    #[serde(default = "yes")]
    urgent: bool,
}

fn yes() -> bool {
    true
}

/// Anonymous: queue a sealed message for `to`. Wrong key, no key and unknown user
/// all answer 401 the same way.
pub async fn send_sealed(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<SealedReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("sealed:{}", client_ip(&ci)), 300, MINUTE)?;
    if !(TTL_MIN..=TTL_MAX).contains(&req.ttl) {
        return Err(ApiError::BadRequest("bad_ttl"));
    }
    let body = unb64(&req.body)
        .filter(|b| !b.is_empty() && b.len() <= MAX_ENVELOPE)
        .ok_or(ApiError::BadRequest("bad_body"))?;
    let key: [u8; 16] = headers
        .get(ACCESS_KEY_HEADER)
        .and_then(|v| v.to_str().ok())
        .and_then(unb64_fixed)
        .ok_or(ApiError::Unauthorized)?;
    let name = username::validate(&req.to).map_err(|_| ApiError::Unauthorized)?;

    let mut tx = db::begin_system(&st.db).await?;
    let row: Option<(Uuid, Vec<u8>)> = sqlx::query_as(
        "SELECT a.id, k.key_hash FROM accounts a JOIN access_keys k ON k.account_id = a.id
          WHERE a.username = $1",
    )
    .bind(&name)
    .fetch_optional(&mut *tx)
    .await?;
    let want = crypto::sha256(&[b"SKY-v1|access-key|", &key]);
    let recipient = match row {
        Some((id, hash)) if crypto::ct_eq(&hash, &want) => id,
        _ => return Err(ApiError::Unauthorized),
    };
    st.limiter
        .hit(&format!("sealed-to:{recipient}"), 120, MINUTE)?;
    let live = live_devices(&mut tx, recipient, None).await?;
    let targets = match_devices(&req.devices, &live)?;
    let (id, sent, expires) = enqueue(
        &mut tx, recipient, None, "message", &body, req.ttl, &targets,
    )
    .await?;
    tx.commit().await?;
    st.hub.send_devices(
        recipient,
        &targets,
        &envelope_frame(id, None, "message", &body, sent, expires).to_string(),
    );
    if req.urgent {
        crate::push::wake(&st, recipient, &targets);
    }
    Ok(Json(
        json!({ "accepted": true, "id": id, "sent_at": ms(sent), "expires_at": ms(expires) }),
    ))
}
