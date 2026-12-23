//! Linked devices and security events (Phase 4).
//!
//! Linking, as in Signal: the new device shows a QR code with a one-off
//! provisioning public key (which never reaches the server) and registers a
//! pending link carrying only its new device key. An existing device of the
//! account scans the code, signs the link with its own device key, and uploads the
//! account's secrets *sealed to the provisioning key* (libsignal HPKE, on the
//! phone). The server stores that sealed blob until the new device fetches it once,
//! and cannot read it.
//!
//! Every change to an account's devices (linked, revoked, recovered) is recorded as
//! a security event and pushed to all of the account's devices.

use std::net::SocketAddr;
use std::time::Duration;

use axum::Json;
use axum::extract::{ConnectInfo, Path, Query, State};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::auth::Authed;
use crate::crypto::{self, b64, sha256, unb64, unb64_fixed};
use crate::db::{self, Tx};
use crate::error::{ApiError, ApiResult};
use crate::routes::identity::{consume_challenge, proof_message, revoke_session, sig};
use crate::{Shared, client_ip};

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(3600);
/// Live devices per account (Signal allows a phone plus a handful of linked devices).
pub const MAX_DEVICES: i64 = 5;
const LINK_TTL_SECS: f64 = 600.0;
const MAX_SEALED: usize = 64 * 1024;

fn ms(t: OffsetDateTime) -> i64 {
    (t.unix_timestamp_nanos() / 1_000_000) as i64
}

/// A device name the person chose ("Pixel 9", "Work iPad"): 1–40 visible characters.
fn device_name(raw: &str) -> ApiResult<String> {
    let n: String = raw.trim().chars().filter(|c| !c.is_control()).collect();
    if n.is_empty() || n.chars().count() > 40 {
        return Err(ApiError::BadRequest("bad_name"));
    }
    Ok(n)
}

/// Record a security event (caller's transaction must be elevated) and push it to
/// every device of the account after commit (see [`announce`]).
pub async fn record_event(
    tx: &mut Tx,
    account: Uuid,
    kind: &str,
    device_name: Option<&str>,
) -> Result<Value, sqlx::Error> {
    // Content-free audit trail: the kind of event only (INCIDENT_RESPONSE.md).
    tracing::info!(target: "audit", kind, "security event");
    let id = Uuid::new_v4();
    let at: OffsetDateTime = sqlx::query_scalar(
        "INSERT INTO security_events (id, account_id, kind, device_name) VALUES ($1, $2, $3, $4)
         RETURNING created_at",
    )
    .bind(id)
    .bind(account)
    .bind(kind)
    .bind(device_name)
    .fetch_one(&mut **tx)
    .await?;
    Ok(
        json!({ "type": "security", "id": id, "kind": kind, "device_name": device_name, "at": ms(at) }),
    )
}

pub fn announce(st: &Shared, account: Uuid, frame: &Value) {
    st.hub.send(account, &frame.to_string());
}

/// Revoke a device: its sessions, prekeys and pending deliveries go, and envelopes
/// that only it still needed are deleted. Returns the revoked session ids.
pub async fn revoke_device(
    tx: &mut Tx,
    device: Uuid,
    reason: &str,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query(
        "UPDATE devices SET revoked_at = coalesce(revoked_at, now()), revoke_reason = coalesce(revoke_reason, $2),
                push_platform = NULL, push_token = NULL, push_key = NULL WHERE id = $1",
    )
    .bind(device)
    .bind(reason)
    .execute(&mut **tx)
    .await?;
    // Group access ends now: nothing more is queued for it (delivery skips revoked
    // devices) and what was queued goes. Its key packages can't be claimed any more.
    sqlx::query("DELETE FROM group_deliveries WHERE device_id = $1")
        .bind(device)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM mls_key_packages WHERE device_id = $1")
        .bind(device)
        .execute(&mut **tx)
        .await?;
    let sessions: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM sessions WHERE device_id = $1 AND revoked_at IS NULL")
            .bind(device)
            .fetch_all(&mut **tx)
            .await?;
    for s in &sessions {
        revoke_session(tx, *s, reason).await?;
    }
    sqlx::query("DELETE FROM signal_prekeys WHERE device_id = $1")
        .bind(device)
        .execute(&mut **tx)
        .await?;
    let pending: Vec<Uuid> = sqlx::query_scalar(
        "DELETE FROM envelope_deliveries WHERE device_id = $1 RETURNING envelope_id",
    )
    .bind(device)
    .fetch_all(&mut **tx)
    .await?;
    sqlx::query(
        "DELETE FROM envelopes e WHERE e.id = ANY($1)
            AND NOT EXISTS (SELECT 1 FROM envelope_deliveries d WHERE d.envelope_id = e.id)",
    )
    .bind(&pending)
    .execute(&mut **tx)
    .await?;
    Ok(sessions)
}

// ---- Linking -------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkStart {
    device_public_key: String,
    name: String,
}

/// New device: register a pending link. Anonymous (it has no account yet), so it's
/// rate limited per IP and expires in 10 minutes.
pub async fn create_link(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Json(req): Json<LinkStart>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("link:{}", client_ip(&ci)), 10, HOUR)?;
    let pk: [u8; 32] =
        unb64_fixed(&req.device_public_key).ok_or(ApiError::BadRequest("bad_public_key"))?;
    let name = device_name(&req.name)?;
    let id = Uuid::new_v4();
    let poll = b64(&crypto::random_bytes::<32>());
    let mut tx = db::begin_system(&st.db).await?;
    let taken: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM devices WHERE public_key = $1)")
            .bind(&pk[..])
            .fetch_one(&mut *tx)
            .await?;
    if taken {
        return Err(ApiError::Conflict("device_exists"));
    }
    sqlx::query(
        "INSERT INTO device_links (id, poll_hash, device_public_key, name, expires_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))",
    )
    .bind(id)
    .bind(&sha256(&[poll.as_bytes()])[..])
    .bind(&pk[..])
    .bind(&name)
    .bind(LINK_TTL_SECS)
    .execute(&mut *tx)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(d) if d.is_unique_violation() => ApiError::Conflict("device_exists"),
        e => e.into(),
    })?;
    tx.commit().await?;
    Ok(Json(
        json!({ "link_id": id, "poll_token": poll, "expires_in": LINK_TTL_SECS as u64 }),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkApprove {
    /// Must equal the key in the QR code: the server can't slip in its own device.
    device_public_key: String,
    /// This (existing) device's signature over `SKY-v1|link|<link id>|<new device key>`.
    signature: String,
    /// Account secrets sealed to the QR's provisioning key. Opaque to the server.
    sealed: String,
}

/// Existing device: approve a link, which adds the new device to my account.
pub async fn approve_link(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
    Json(req): Json<LinkApprove>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("linkok:{}", me.account), 10, HOUR)?;
    let new_pk: [u8; 32] =
        unb64_fixed(&req.device_public_key).ok_or(ApiError::BadRequest("bad_public_key"))?;
    let signature = sig(&req.signature)?;
    let sealed = unb64(&req.sealed)
        .filter(|s| !s.is_empty() && s.len() <= MAX_SEALED)
        .ok_or(ApiError::BadRequest("bad_sealed"))?;

    let mut tx = db::begin_system(&st.db).await?;
    let my_key: Vec<u8> = sqlx::query_scalar("SELECT public_key FROM devices WHERE id = $1")
        .bind(me.device)
        .fetch_one(&mut *tx)
        .await?;
    let my_key: [u8; 32] = my_key
        .try_into()
        .map_err(|_| ApiError::Internal("key length".into()))?;
    let msg = proof_message(&["link", &id.to_string(), &req.device_public_key]);
    if !crypto::verify_ed25519(&my_key, msg.as_bytes(), &signature) {
        return Err(ApiError::BadRequest("bad_signature"));
    }
    let link: Option<(Vec<u8>, String)> = sqlx::query_as(
        "SELECT device_public_key, name FROM device_links
          WHERE id = $1 AND expires_at > now() AND account_id IS NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (stored_pk, name) = link.ok_or(ApiError::NotFound)?;
    if !crypto::ct_eq(&stored_pk, &new_pk) {
        return Err(ApiError::BadRequest("key_mismatch"));
    }
    let live: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM devices WHERE account_id = $1 AND revoked_at IS NULL",
    )
    .bind(me.account)
    .fetch_one(&mut *tx)
    .await?;
    if live >= MAX_DEVICES {
        return Err(ApiError::Conflict("too_many_devices"));
    }
    let device = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO devices (id, account_id, public_key, name, linked_by) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(device)
    .bind(me.account)
    .bind(&new_pk[..])
    .bind(&name)
    .bind(me.device)
    .execute(&mut *tx)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(d) if d.is_unique_violation() => ApiError::Conflict("device_exists"),
        e => e.into(),
    })?;
    sqlx::query(
        "UPDATE device_links SET account_id = $2, device_id = $3, sealed = $4 WHERE id = $1",
    )
    .bind(id)
    .bind(me.account)
    .bind(device)
    .bind(&sealed)
    .execute(&mut *tx)
    .await?;
    let frame = record_event(&mut tx, me.account, "device_linked", Some(&name)).await?;
    tx.commit().await?;
    announce(&st, me.account, &frame);
    Ok(Json(json!({ "device_id": device })))
}

#[derive(Deserialize)]
pub struct InfoQuery {
    /// The new device's key, from the same QR: without the QR there is nothing to see.
    d: String,
}

/// Existing device, before approving: the name the new device gave itself and when
/// its code expires, so the person can check it's their own device (QR phishing:
/// "scan this to join" codes that are really link codes).
pub async fn link_info(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
    Query(q): Query<InfoQuery>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("linkinfo:{}", me.account), 30, HOUR)?;
    let pk: [u8; 32] = unb64_fixed(&q.d).ok_or(ApiError::BadRequest("bad_public_key"))?;
    let mut tx = db::begin_system(&st.db).await?;
    let row: Option<(Vec<u8>, String, OffsetDateTime)> = sqlx::query_as(
        "SELECT device_public_key, name, expires_at FROM device_links
          WHERE id = $1 AND expires_at > now() AND account_id IS NULL",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    match row {
        Some((stored, name, expires)) if crypto::ct_eq(&stored, &pk) => {
            Ok(Json(json!({ "name": name, "expires_at": ms(expires) })))
        }
        _ => Err(ApiError::NotFound),
    }
}

#[derive(Deserialize)]
pub struct PollQuery {
    token: String,
}

/// New device: has my link been approved? Once it has, the sealed payload is
/// handed over exactly once and the link is deleted. The device then signs in with
/// its own key (`/v1/auth/session`).
pub async fn poll_link(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Path(id): Path<Uuid>,
    Query(q): Query<PollQuery>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("linkpoll:{}", client_ip(&ci)), 120, MINUTE)?;
    let mut tx = db::begin_system(&st.db).await?;
    type Row = (Vec<u8>, Option<Uuid>, Option<Vec<u8>>);
    let row: Option<Row> = sqlx::query_as(
        "SELECT poll_hash, device_id, sealed FROM device_links WHERE id = $1 AND expires_at > now() FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((hash, device, sealed)) = row else {
        return Err(ApiError::NotFound);
    };
    if !crypto::ct_eq(&hash, &sha256(&[q.token.as_bytes()])) {
        return Err(ApiError::NotFound);
    }
    let (Some(device), Some(sealed)) = (device, sealed) else {
        tx.commit().await?;
        return Ok(Json(json!({ "status": "pending" })));
    };
    sqlx::query("DELETE FROM device_links WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "status": "approved", "device_id": device, "sealed": b64(&sealed) }),
    ))
}

// ---- Devices and security events ----------------------------------------------------

pub async fn list_devices(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    type Row = (
        Uuid,
        Option<String>,
        OffsetDateTime,
        Option<i32>,
        Option<Uuid>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, name, created_at, signal_device_id, linked_by FROM devices
          WHERE account_id = $1 AND revoked_at IS NULL ORDER BY created_at",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let list: Vec<Value> = rows
        .iter()
        .map(|(id, name, at, sid, linked_by)| {
            json!({ "id": id, "name": name, "created_at": ms(*at), "signal_device_id": sid,
                    "linked": linked_by.is_some(), "current": *id == me.device })
        })
        .collect();
    Ok(Json(json!({ "devices": list, "max": MAX_DEVICES })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RevokeReq {
    challenge_id: Uuid,
    /// This device's signature over `SKY-v1|revoke|<nonce>|<target device id>`.
    signature: String,
}

/// Remove another of my devices (a lost or sold phone). Needs a fresh signature.
pub async fn revoke(
    State(st): State<Shared>,
    me: Authed,
    Path(target): Path<Uuid>,
    Json(req): Json<RevokeReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("revoke:{}", me.account), 10, HOUR)?;
    if target == me.device {
        return Err(ApiError::BadRequest("use_logout"));
    }
    let signature = sig(&req.signature)?;
    let mut tx = db::begin_system(&st.db).await?;
    let nonce = consume_challenge(&mut tx, req.challenge_id, "revoke").await?;
    let my_key: Vec<u8> = sqlx::query_scalar("SELECT public_key FROM devices WHERE id = $1")
        .bind(me.device)
        .fetch_one(&mut *tx)
        .await?;
    let my_key: [u8; 32] = my_key
        .try_into()
        .map_err(|_| ApiError::Internal("key length".into()))?;
    let msg = proof_message(&["revoke", &nonce, &target.to_string()]);
    if !crypto::verify_ed25519(&my_key, msg.as_bytes(), &signature) {
        tx.commit().await?; // keep the challenge burned
        return Err(ApiError::BadRequest("bad_signature"));
    }
    let name: Option<Option<String>> = sqlx::query_scalar(
        "SELECT name FROM devices WHERE id = $1 AND account_id = $2 AND revoked_at IS NULL FOR UPDATE",
    )
    .bind(target)
    .bind(me.account)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(name) = name else {
        tx.commit().await?;
        return Err(ApiError::NotFound);
    };
    let sessions = revoke_device(&mut tx, target, "revoked_by_device").await?;
    let frame = record_event(&mut tx, me.account, "device_revoked", name.as_deref()).await?;
    crate::kt::enqueue_devices(&mut tx, me.account).await?;
    tx.commit().await?;
    st.hub.drop_sessions(&sessions);
    announce(&st, me.account, &frame);
    Ok(Json(json!({ "ok": true })))
}

pub async fn security_events(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let rows: Vec<(Uuid, String, Option<String>, OffsetDateTime)> = sqlx::query_as(
        "SELECT id, kind, device_name, created_at FROM security_events
          WHERE account_id = $1 ORDER BY created_at DESC LIMIT 50",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let list: Vec<Value> = rows
        .iter()
        .map(|(id, kind, name, at)| json!({ "id": id, "kind": kind, "device_name": name, "at": ms(*at) }))
        .collect();
    Ok(Json(json!({ "events": list })))
}
