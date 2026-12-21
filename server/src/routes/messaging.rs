//! Message relay. The server moves ciphertext between connected accounts and keeps
//! it only until the recipient acknowledges it or it expires. It never sees message
//! content, and it cannot read or change the keys clients use to encrypt.
//!
//! Ghost Mode is enforced here, not just in the app: read receipts and typing are
//! relayed only when both people allowed them for each other; active status only to
//! people the subject put in their Close Circle. No presence history exists.

use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::auth::Authed;
use crate::crypto::{self, b64, unb64, unb64_fixed};
use crate::db::{self, Tx};
use crate::error::{ApiError, ApiResult};
use crate::routes::identity::proof_message;
use crate::{Shared, username};

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(3600);
pub const MAX_ENVELOPE: usize = 64 * 1024;
pub const MAX_BLOB: usize = 2 * 1024 * 1024;
/// Message timers: 5 seconds to 7 days, matching the app's custom timer range.
pub const TTL_MIN: i64 = 5;
pub const TTL_MAX: i64 = 7 * 24 * 3600;

fn ms(t: OffsetDateTime) -> i64 {
    (t.unix_timestamp_nanos() / 1_000_000) as i64
}

/// The account behind `raw`, only if the caller is connected to it. Everything that
/// carries content or signals between people requires an accepted connection.
pub async fn connected_peer(tx: &mut Tx, me: Uuid, raw: &str) -> ApiResult<Uuid> {
    let name = username::validate(raw).map_err(|_| ApiError::NotFound)?;
    let peer: Option<Uuid> = sqlx::query_scalar(
        "SELECT a.id FROM accounts a JOIN connections c ON c.peer = a.id AND c.owner = $1 WHERE a.username = $2",
    )
    .bind(me)
    .bind(name)
    .fetch_optional(&mut **tx)
    .await?;
    peer.ok_or(ApiError::NotFound)
}

/// Both sides granted `kind` to each other. Elevated for one query: a user can only
/// see their own grant rows.
pub async fn mutual(tx: &mut Tx, a: Uuid, b: Uuid, kind: &str) -> Result<bool, sqlx::Error> {
    sqlx::query("SELECT set_config('sky.system', 'on', true)")
        .execute(&mut **tx)
        .await?;
    let n: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM ghost_grants
          WHERE kind = $3 AND ((owner = $1 AND peer = $2) OR (owner = $2 AND peer = $1))",
    )
    .bind(a)
    .bind(b)
    .bind(kind)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("SELECT set_config('sky.system', '', true)")
        .execute(&mut **tx)
        .await?;
    Ok(n == 2)
}

pub async fn my_username(tx: &mut Tx, me: Uuid) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SELECT username FROM accounts WHERE id = $1")
        .bind(me)
        .fetch_one(&mut **tx)
        .await
}

// ---- Keys -------------------------------------------------------------------

#[derive(Deserialize)]
pub struct PutKey {
    kx_public_key: String,
    signature: String,
}

/// Publish this device's X25519 key, signed by its Ed25519 identity key over
/// "SKY-v1|kx|<device id>|<key>". Peers verify the same signature, so a server that
/// swaps the key is caught unless it also has the device's private key.
pub async fn put_key(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<PutKey>,
) -> ApiResult<Json<Value>> {
    let kx: [u8; 32] = unb64_fixed(&req.kx_public_key).ok_or(ApiError::BadRequest("bad_key"))?;
    let sig: [u8; 64] = unb64_fixed(&req.signature).ok_or(ApiError::BadRequest("bad_signature"))?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let pk: Vec<u8> = sqlx::query_scalar("SELECT public_key FROM devices WHERE id = $1")
        .bind(me.device)
        .fetch_one(&mut *tx)
        .await?;
    let pk: [u8; 32] = pk
        .try_into()
        .map_err(|_| ApiError::Internal("key length".into()))?;
    let msg = proof_message(&["kx", &me.device.to_string(), &req.kx_public_key]);
    if !crypto::verify_ed25519(&pk, msg.as_bytes(), &sig) {
        return Err(ApiError::BadRequest("bad_signature"));
    }
    sqlx::query("UPDATE devices SET kx_public_key = $2, kx_signature = $3 WHERE id = $1")
        .bind(me.device)
        .bind(&kx[..])
        .bind(&sig[..])
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

/// A connection's current device keys. Connections only.
pub async fn get_keys(
    State(st): State<Shared>,
    me: Authed,
    Path(raw): Path<String>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("keys:{}", me.account), 120, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let peer = connected_peer(&mut tx, me.account, &raw).await?;
    db::elevate(&mut tx).await?; // the device row belongs to the peer
    type Row = (
        String,
        String,
        Uuid,
        Vec<u8>,
        Option<Vec<u8>>,
        Option<Vec<u8>>,
    );
    let row: Option<Row> = sqlx::query_as(
        "SELECT a.username, a.sky_id, d.id, d.public_key, d.kx_public_key, d.kx_signature
           FROM devices d JOIN accounts a ON a.id = d.account_id
          WHERE d.account_id = $1 AND d.revoked_at IS NULL
          ORDER BY d.created_at DESC LIMIT 1",
    )
    .bind(peer)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    match row {
        Some((u, sky, dev, pk, Some(kx), Some(sig))) => Ok(Json(json!({
            "username": u, "sky_id": sky, "device_id": dev,
            "public_key": b64(&pk), "kx_public_key": b64(&kx), "kx_signature": b64(&sig),
        }))),
        _ => Err(ApiError::Conflict("no_keys")),
    }
}

// ---- Envelopes ----------------------------------------------------------------

#[derive(Deserialize)]
pub struct SendReq {
    to: String,
    kind: String,
    body: String,
    ttl: i64,
}

fn envelope_frame(
    id: Uuid,
    from: &str,
    kind: &str,
    body: &[u8],
    sent: OffsetDateTime,
    expires: OffsetDateTime,
) -> Value {
    json!({ "type": "envelope", "id": id, "from": from, "kind": kind, "body": b64(body), "sent_at": ms(sent), "expires_at": ms(expires) })
}

pub async fn send(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<SendReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("send:{}", me.account), 120, MINUTE)?;
    if !matches!(req.kind.as_str(), "message" | "receipt") {
        return Err(ApiError::BadRequest("bad_kind"));
    }
    if !(TTL_MIN..=TTL_MAX).contains(&req.ttl) {
        return Err(ApiError::BadRequest("bad_ttl"));
    }
    let body = unb64(&req.body)
        .filter(|b| !b.is_empty() && b.len() <= MAX_ENVELOPE)
        .ok_or(ApiError::BadRequest("bad_body"))?;

    let mut tx = db::begin_as(&st.db, me.account).await?;
    let peer = connected_peer(&mut tx, me.account, &req.to).await?;
    if req.kind == "receipt" && !mutual(&mut tx, me.account, peer, "receipts").await? {
        // Not allowed by both people: dropped. The answer looks the same either way.
        tx.commit().await?;
        return Ok(Json(json!({ "accepted": true })));
    }
    let id = Uuid::new_v4();
    // No RETURNING: RLS (rightly) won't let the sender read its own envelope back.
    let (sent, expires): (OffsetDateTime, OffsetDateTime) =
        sqlx::query_as("SELECT now(), now() + make_interval(secs => $1)")
            .bind(req.ttl as f64)
            .fetch_one(&mut *tx)
            .await?;
    sqlx::query(
        "INSERT INTO envelopes (id, recipient, sender, kind, body, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(peer)
    .bind(me.account)
    .bind(&req.kind)
    .bind(&body)
    .bind(sent)
    .bind(expires)
    .execute(&mut *tx)
    .await?;
    let from = my_username(&mut tx, me.account).await?;
    tx.commit().await?;
    st.hub.send(
        peer,
        &envelope_frame(id, &from, &req.kind, &body, sent, expires).to_string(),
    );
    Ok(Json(
        json!({ "accepted": true, "id": id, "sent_at": ms(sent), "expires_at": ms(expires) }),
    ))
}

/// Everything waiting for me, oldest first. Expired envelopes are never returned.
pub async fn inbox(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    type Row = (
        Uuid,
        String,
        String,
        Vec<u8>,
        OffsetDateTime,
        OffsetDateTime,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT e.id, a.username, e.kind, e.body, e.created_at, e.expires_at
           FROM envelopes e JOIN accounts a ON a.id = e.sender
          WHERE e.recipient = $1 AND e.expires_at > now()
          ORDER BY e.created_at LIMIT 500",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let list: Vec<Value> = rows
        .iter()
        .map(|(id, from, kind, body, s, e)| envelope_frame(*id, from, kind, body, *s, *e))
        .collect();
    Ok(Json(json!({ "envelopes": list })))
}

#[derive(Deserialize)]
pub struct AckReq {
    pub ids: Vec<Uuid>,
}

/// Delete acknowledged envelopes and tell each sender "delivered" (if they're online;
/// the signal is never stored).
pub async fn ack_ids(st: &Shared, me: Uuid, ids: &[Uuid]) -> ApiResult<usize> {
    if ids.is_empty() || ids.len() > 500 {
        return Err(ApiError::BadRequest("bad_ids"));
    }
    let mut tx = db::begin_as(&st.db, me).await?;
    let gone: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
        "DELETE FROM envelopes WHERE recipient = $1 AND id = ANY($2) RETURNING id, sender, kind",
    )
    .bind(me)
    .bind(ids)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    for (id, sender, kind) in &gone {
        if kind == "message" {
            st.hub.send(
                *sender,
                &json!({ "type": "delivered", "id": id }).to_string(),
            );
        }
    }
    Ok(gone.len())
}

pub async fn ack(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<AckReq>,
) -> ApiResult<Json<Value>> {
    let n = ack_ids(&st, me.account, &req.ids).await?;
    Ok(Json(json!({ "deleted": n })))
}

// ---- Blobs (encrypted attachments) ------------------------------------------------

#[derive(Deserialize)]
pub struct BlobQuery {
    to: String,
    ttl: i64,
}

pub async fn put_blob(
    State(st): State<Shared>,
    me: Authed,
    Query(q): Query<BlobQuery>,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    st.limiter.hit(&format!("blob:{}", me.account), 60, HOUR)?;
    if body.is_empty() || body.len() > MAX_BLOB {
        return Err(ApiError::BadRequest("bad_size"));
    }
    if !(TTL_MIN..=TTL_MAX).contains(&q.ttl) {
        return Err(ApiError::BadRequest("bad_ttl"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let peer = connected_peer(&mut tx, me.account, &q.to).await?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO blobs (id, owner, recipient, data, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))")
        .bind(id)
        .bind(me.account)
        .bind(peer)
        .bind(&body[..])
        .bind(q.ttl as f64)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "id": id })))
}

pub async fn get_blob(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
) -> ApiResult<Response> {
    st.limiter
        .hit(&format!("blobget:{}", me.account), 300, HOUR)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    // RLS returns the row only to its owner or recipient.
    let data: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT data FROM blobs WHERE id = $1 AND expires_at > now()")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    tx.commit().await?;
    let data = data.ok_or(ApiError::NotFound)?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        data,
    )
        .into_response())
}

// ---- Ghost Mode grants -----------------------------------------------------------

#[derive(Deserialize)]
pub struct GhostReq {
    receipts: bool,
    typing: bool,
    active: bool,
}

pub async fn put_ghost(
    State(st): State<Shared>,
    me: Authed,
    Path(raw): Path<String>,
    Json(req): Json<GhostReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("ghost:{}", me.account), 300, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let peer = connected_peer(&mut tx, me.account, &raw).await?;
    sqlx::query("DELETE FROM ghost_grants WHERE owner = $1 AND peer = $2")
        .bind(me.account)
        .bind(peer)
        .execute(&mut *tx)
        .await?;
    for (on, kind) in [
        (req.receipts, "receipts"),
        (req.typing, "typing"),
        (req.active, "active"),
    ] {
        if on {
            sqlx::query("INSERT INTO ghost_grants (owner, peer, kind) VALUES ($1, $2, $3)")
                .bind(me.account)
                .bind(peer)
                .bind(kind)
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

/// Connections who are online right now AND put me in their Close Circle. Nobody
/// else's status is ever reachable. Computed from live sockets; nothing is stored.
pub async fn active(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("active:{}", me.account), 60, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    db::elevate(&mut tx).await?; // grant rows belong to their owners
    let rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT a.id, a.username FROM ghost_grants g
           JOIN accounts a ON a.id = g.owner
           JOIN connections c ON c.owner = $1 AND c.peer = g.owner
          WHERE g.peer = $1 AND g.kind = 'active'",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let names: Vec<&String> = rows
        .iter()
        .filter(|(id, _)| st.hub.online(*id))
        .map(|(_, u)| u)
        .collect();
    Ok(Json(json!({ "active": names })))
}
