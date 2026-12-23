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
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::auth::Authed;
use crate::crypto::{b64, unb64};
use crate::db::{self, Tx};
use crate::error::{ApiError, ApiResult};
use crate::{Shared, username};

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(3600);
pub const MAX_ENVELOPE: usize = 64 * 1024;
/// One attachment (photos and voice notes are far smaller; files use the room).
pub const MAX_BLOB: usize = 16 * 1024 * 1024;
/// All of one account's unexpired attachments together: the bigger single limit can't
/// be used to fill the server.
pub const BLOB_QUOTA: i64 = 200 * 1024 * 1024;
/// Bytes of all my unexpired attachments, 1:1 and group.
pub async fn owner_blob_bytes(tx: &mut crate::db::Tx, me: Uuid) -> crate::error::ApiResult<i64> {
    crate::db::elevate(tx).await?;
    Ok(sqlx::query_scalar(
        "SELECT (SELECT COALESCE(SUM(octet_length(data)), 0) FROM blobs WHERE owner = $1 AND expires_at > now())
              + (SELECT COALESCE(SUM(octet_length(data)), 0) FROM group_blobs WHERE owner = $1 AND expires_at > now())",
    )
    .bind(me)
    .fetch_one(&mut **tx)
    .await?)
}
/// Message timers: 5 seconds to 7 days, matching the app's custom timer range.
pub const TTL_MIN: i64 = 5;
pub const TTL_MAX: i64 = 7 * 24 * 3600;

pub fn ms(t: OffsetDateTime) -> i64 {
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

/// `raw` is me (sending to my own other devices) or a connection.
pub async fn peer_or_self(tx: &mut Tx, me: Uuid, raw: &str) -> ApiResult<(Uuid, bool)> {
    let mine = my_username(tx, me).await?;
    if username::normalize(raw) == mine {
        return Ok((me, true));
    }
    Ok((connected_peer(tx, me, raw).await?, false))
}

pub async fn my_username(tx: &mut Tx, me: Uuid) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SELECT username FROM accounts WHERE id = $1")
        .bind(me)
        .fetch_one(&mut **tx)
        .await
}

// ---- Envelopes ----------------------------------------------------------------

#[derive(Deserialize)]
pub struct SendReq {
    to: String,
    kind: String,
    body: String,
    ttl: i64,
    /// The recipient's Signal device ids the body was encrypted for. Must match their
    /// live devices, or the send is refused with `device_mismatch` and the list.
    devices: Vec<i32>,
    /// Wake the recipient's offline devices with a content-free push. Senders mark
    /// receipts, typing and syncs non-urgent so they never wake anyone. Default true.
    #[serde(default = "yes")]
    urgent: bool,
}

fn yes() -> bool {
    true
}

/// An account's live Signal devices as (Signal device id, device uuid), leaving out
/// `except` (the sending device, for sends to my own devices). Elevated read.
pub async fn live_devices(
    tx: &mut Tx,
    account: Uuid,
    except: Option<Uuid>,
) -> Result<Vec<(i32, Uuid)>, sqlx::Error> {
    // In the caller's transaction (one connection per request; migration 0014).
    sqlx::query_as("SELECT signal_device_id, id FROM sky_live_devices($1, $2)")
        .bind(account)
        .bind(except)
        .fetch_all(&mut **tx)
        .await
}

/// Check the sender's device list against the live one; on success, the device
/// uuids the envelope goes to.
pub fn match_devices(claimed: &[i32], live: &[(i32, Uuid)]) -> ApiResult<Vec<Uuid>> {
    let ids: Vec<i32> = live.iter().map(|(i, _)| *i).collect();
    if ids.is_empty() {
        return Err(ApiError::Conflict("no_keys"));
    }
    let mut c = claimed.to_vec();
    c.sort_unstable();
    c.dedup();
    if c != ids || c.len() != claimed.len() {
        return Err(ApiError::DeviceMismatch(ids));
    }
    Ok(live.iter().map(|(_, d)| *d).collect())
}

/// Queue an envelope for these devices of `recipient` and push it to any that are
/// online. `sender` is None for a sealed-sender envelope.
pub async fn enqueue(
    tx: &mut Tx,
    recipient: Uuid,
    sender: Option<Uuid>,
    kind: &str,
    body: &[u8],
    ttl: i64,
    devices: &[Uuid],
) -> ApiResult<(Uuid, OffsetDateTime, OffsetDateTime)> {
    let id = Uuid::new_v4();
    let (sent, expires): (OffsetDateTime, OffsetDateTime) =
        sqlx::query_as("SELECT now(), now() + make_interval(secs => $1)")
            .bind(ttl as f64)
            .fetch_one(&mut **tx)
            .await?;
    // No RETURNING: RLS (rightly) won't let the sender read its own envelope back.
    sqlx::query(
        "INSERT INTO envelopes (id, recipient, sender, kind, body, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(recipient)
    .bind(sender)
    .bind(kind)
    .bind(body)
    .bind(sent)
    .bind(expires)
    .execute(&mut **tx)
    .await?;
    db::elevate(tx).await?; // delivery rows belong to the recipient's devices
    for d in devices {
        sqlx::query("INSERT INTO envelope_deliveries (envelope_id, device_id) VALUES ($1, $2)")
            .bind(id)
            .bind(d)
            .execute(&mut **tx)
            .await?;
    }
    Ok((id, sent, expires))
}

pub fn envelope_frame(
    id: Uuid,
    from: Option<&str>,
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
    let (peer, to_self) = peer_or_self(&mut tx, me.account, &req.to).await?;
    if req.kind == "receipt" && (to_self || !mutual(&mut tx, me.account, peer, "receipts").await?) {
        // Not allowed by both people: dropped. The answer looks the same either way.
        tx.commit().await?;
        return Ok(Json(json!({ "accepted": true })));
    }
    let live = live_devices(&mut tx, peer, to_self.then_some(me.device)).await?;
    let targets = match_devices(&req.devices, &live)?;
    let from = my_username(&mut tx, me.account).await?;
    let (id, sent, expires) = enqueue(
        &mut tx,
        peer,
        Some(me.account),
        &req.kind,
        &body,
        req.ttl,
        &targets,
    )
    .await?;
    tx.commit().await?;
    st.hub.send_devices(
        peer,
        &targets,
        &envelope_frame(id, Some(&from), &req.kind, &body, sent, expires).to_string(),
    );
    if req.urgent && req.kind == "message" && !to_self {
        crate::push::wake(&st, peer, &targets);
    }
    Ok(Json(
        json!({ "accepted": true, "id": id, "sent_at": ms(sent), "expires_at": ms(expires) }),
    ))
}

/// Everything waiting for this device, oldest first. Expired envelopes are never returned.
pub async fn inbox(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    type Row = (
        Uuid,
        Option<String>,
        String,
        Vec<u8>,
        OffsetDateTime,
        OffsetDateTime,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT e.id, a.username, e.kind, e.body, e.created_at, e.expires_at
           FROM envelopes e
           JOIN envelope_deliveries d ON d.envelope_id = e.id AND d.device_id = $2
           LEFT JOIN accounts a ON a.id = e.sender
          WHERE e.recipient = $1 AND e.expires_at > now()
          ORDER BY e.created_at LIMIT 500",
    )
    .bind(me.account)
    .bind(me.device)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let list: Vec<Value> = rows
        .iter()
        .map(|(id, from, kind, body, s, e)| {
            envelope_frame(*id, from.as_deref(), kind, body, *s, *e)
        })
        .collect();
    Ok(Json(json!({ "envelopes": list })))
}

#[derive(Deserialize)]
pub struct AckReq {
    pub ids: Vec<Uuid>,
}

/// This device has the envelopes: drop its delivery rows, delete envelopes no
/// device still needs, and tell an identified sender "delivered" the first time
/// (if they're online; the signal is never stored). Sealed envelopes have no sender
/// on record, so their delivery receipts travel end to end instead.
pub async fn ack_ids(st: &Shared, me: &Authed, ids: &[Uuid]) -> ApiResult<usize> {
    if ids.is_empty() || ids.len() > 500 {
        return Err(ApiError::BadRequest("bad_ids"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let mine: Vec<Uuid> = sqlx::query_scalar(
        "DELETE FROM envelope_deliveries WHERE device_id = $1 AND envelope_id = ANY($2)
         RETURNING envelope_id",
    )
    .bind(me.device)
    .bind(ids)
    .fetch_all(&mut *tx)
    .await?;
    let gone: Vec<(Uuid, Option<Uuid>, String)> = sqlx::query_as(
        "DELETE FROM envelopes e WHERE e.recipient = $1 AND e.id = ANY($2)
            AND NOT EXISTS (SELECT 1 FROM envelope_deliveries d WHERE d.envelope_id = e.id)
         RETURNING e.id, e.sender, e.kind",
    )
    .bind(me.account)
    .bind(&mine)
    .fetch_all(&mut *tx)
    .await?;
    let first: Vec<(Uuid, Option<Uuid>, String)> = if gone.len() == mine.len() {
        gone.clone()
    } else {
        // Some are still waiting for my other devices: still "delivered" to the person.
        sqlx::query_as(
            "SELECT id, sender, kind FROM envelopes WHERE recipient = $1 AND id = ANY($2)",
        )
        .bind(me.account)
        .bind(&mine)
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .chain(gone.iter().cloned())
        .collect()
    };
    tx.commit().await?;
    for (id, sender, kind) in &first {
        if let (Some(sender), "message") = (sender, kind.as_str())
            && *sender != me.account
        {
            st.hub.send(
                *sender,
                &json!({ "type": "delivered", "id": id }).to_string(),
            );
        }
    }
    Ok(mine.len())
}

pub async fn ack(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<AckReq>,
) -> ApiResult<Json<Value>> {
    let n = ack_ids(&st, &me, &req.ids).await?;
    Ok(Json(json!({ "deleted": n })))
}

// ---- Blobs (encrypted attachments) ------------------------------------------------

#[derive(Deserialize)]
pub struct BlobQuery {
    to: String,
    ttl: i64,
    /// View limit (1, 2, 3 or 5). None: unlimited until expiry.
    views: Option<i16>,
}

/// How long an opened blob's ticket works.
pub const TICKET_SECS: i64 = 60;

fn ticket_mac(st: &crate::AppState, blob: Uuid, account: Uuid, exp_ms: i64) -> [u8; 32] {
    crate::crypto::hmac(
        &st.secret,
        &[
            b"SKY-v1|blob-ticket|",
            blob.as_bytes(),
            account.as_bytes(),
            &exp_ms.to_be_bytes(),
        ],
    )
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
    if q.views.is_some_and(|v| ![1, 2, 3, 5].contains(&v)) {
        return Err(ApiError::BadRequest("bad_views"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    // My own devices too (history transfer to a newly linked phone).
    let (peer, _) = peer_or_self(&mut tx, me.account, &q.to).await?;
    let used = owner_blob_bytes(&mut tx, me.account).await?;
    if used + body.len() as i64 > st.blob_quota.load(std::sync::atomic::Ordering::Relaxed) {
        return Err(ApiError::Conflict("storage_full"));
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO blobs (id, owner, recipient, data, expires_at, max_views) VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5), $6)")
        .bind(id)
        .bind(me.account)
        .bind(peer)
        .bind(&body[..])
        .bind(q.ttl as f64)
        .bind(q.views)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "id": id })))
}

/// Open a blob: the recipient uses up one view (refused once none are left); the
/// sender may open only unlimited blobs, and that isn't counted. Returns a ticket
/// for `GET /v1/blobs/{id}`, valid for a minute.
pub async fn open_blob(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("blobopen:{}", me.account), 300, HOUR)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    // RLS returns the row only to its owner or recipient.
    let row: Option<(Uuid, Option<i16>)> = sqlx::query_as(
        "SELECT recipient, max_views FROM blobs WHERE id = $1 AND expires_at > now()",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (recipient, max) = row.ok_or(ApiError::NotFound)?;
    let left = if recipient == me.account {
        // One atomic step: two opens at once can't both get the last view.
        let counted: Option<(i16, Option<i16>)> = sqlx::query_as(
            "UPDATE blobs SET views = views + 1, opened_at = now()
              WHERE id = $1 AND expires_at > now() AND (max_views IS NULL OR views < max_views)
              RETURNING views, max_views",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        let (views, max) = counted.ok_or(ApiError::Conflict("no_views_left"))?;
        max.map(|m| m - views)
    } else if max.is_some() {
        return Err(ApiError::Forbidden("view_limited"));
    } else {
        None
    };
    tx.commit().await?;
    let exp = ms(OffsetDateTime::now_utc()) + TICKET_SECS * 1000;
    Ok(Json(json!({
        "ticket": b64(&ticket_mac(&st, id, me.account, exp)),
        "ticket_expires": exp,
        "views_left": left,
    })))
}

/// The sender takes a blob back (deleting the message deletes its media). Only the
/// owner can; anyone else gets the same 404 as for a blob that doesn't exist.
pub async fn delete_blob(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let gone = sqlx::query("DELETE FROM blobs WHERE id = $1 AND owner = $2")
        .bind(id)
        .bind(me.account)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    tx.commit().await?;
    if gone == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct TicketQuery {
    t: String,
    e: i64,
}

/// The encrypted bytes, only with a live ticket from `open_blob` for this account.
/// When that open used the last view, the blob is deleted as it's served.
pub async fn get_blob(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
    Query(q): Query<TicketQuery>,
) -> ApiResult<Response> {
    st.limiter
        .hit(&format!("blobget:{}", me.account), 300, HOUR)?;
    let mac = unb64(&q.t).ok_or(ApiError::Forbidden("bad_ticket"))?;
    if q.e < ms(OffsetDateTime::now_utc())
        || q.e > ms(OffsetDateTime::now_utc()) + TICKET_SECS * 1000
        || !crate::crypto::ct_eq(&mac, &ticket_mac(&st, id, me.account, q.e))
    {
        return Err(ApiError::Forbidden("bad_ticket"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    type Row = (Vec<u8>, Uuid, Option<i16>, i16);
    let row: Option<Row> = sqlx::query_as(
        "SELECT data, recipient, max_views, views FROM blobs WHERE id = $1 AND expires_at > now()",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (data, recipient, max, views) = row.ok_or(ApiError::NotFound)?;
    if recipient == me.account && max.is_some_and(|m| views >= m) {
        db::elevate(&mut tx).await?; // only the owner may delete; the last view does too
        sqlx::query("DELETE FROM blobs WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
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
