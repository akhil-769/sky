//! Key transparency endpoints (ADR-024).
//!
//! - `GET /v1/kt/keys`: the head-signing and VRF public keys (development builds without
//!   pins use these; release builds pin them and compare).
//! - `GET /v1/kt/lookup/{username}`: the latest entry for a connection (or yourself),
//!   with its proof and signed head. Same audience as the Signal key bundles.
//! - `GET /v1/kt/history`: every version of your own entry, for self-monitoring.
//! - `GET /v1/kt/heads`, `GET /v1/kt/audit`: public, for auditors: signed heads, and
//!   proofs that the directory only grew between two epochs.

use std::net::SocketAddr;

use axum::Json;
use axum::extract::{ConnectInfo, Path, Query, State};
use serde::Deserialize;
use serde_json::{Value, json};

use super::messaging::{my_username, peer_or_self};
use crate::auth::Authed;
use crate::crypto::b64;
use crate::db;
use crate::error::{ApiError, ApiResult};
use crate::kt::{Head, KtError};
use crate::{Shared, client_ip};

const MINUTE: std::time::Duration = std::time::Duration::from_secs(60);
/// Most epochs one audit request may span.
pub const MAX_AUDIT_SPAN: u64 = 64;
const MAX_HEADS: i64 = 500;

fn kt_err(e: KtError) -> ApiError {
    match e {
        KtError::NotFound => ApiError::NotFound,
        KtError::Busy => ApiError::Unavailable("kt_busy"),
        KtError::Other(m) => ApiError::Internal(format!("key transparency: {m}")),
    }
}

fn answer(head: Option<Head>, proof: Option<Vec<u8>>, pending: bool) -> Json<Value> {
    Json(json!({
        "head": head.map(|h| h.json()),
        "proof": proof.map(|p| b64(&p)),
        "pending": pending,
    }))
}

pub async fn keys(State(st): State<Shared>) -> ApiResult<Json<Value>> {
    let kt = st.kt().await?;
    Ok(Json(
        json!({ "signing_key": b64(&kt.signing_public()), "vrf_key": b64(&kt.vrf_public()) }),
    ))
}

pub async fn lookup(
    State(st): State<Shared>,
    me: Authed,
    Path(raw): Path<String>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("ktlookup:{}", me.account), 120, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let (peer, _) = peer_or_self(&mut tx, me.account, &raw).await?;
    db::elevate(&mut tx).await?;
    let username: String = sqlx::query_scalar("SELECT username FROM accounts WHERE id = $1")
        .bind(peer)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    entry(&st, &username, false).await
}

/// `username`'s MLS device keys (ADR-030), for myself, a connection, or someone I'm in a
/// group with (their devices get added to my groups, so I check them).
pub async fn lookup_devices(
    State(st): State<Shared>,
    me: Authed,
    Path(raw): Path<String>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("ktlookup:{}", me.account), 120, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let wanted = crate::username::normalize(&raw);
    db::elevate(&mut tx).await?;
    let peer: Option<(uuid::Uuid, String)> =
        sqlx::query_as("SELECT id, username FROM accounts WHERE username = $1")
            .bind(&wanted)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((peer, username)) = peer else {
        return Err(ApiError::NotFound);
    };
    let allowed: bool = sqlx::query_scalar(
        "SELECT $1 = $2
             OR EXISTS (SELECT 1 FROM connections WHERE owner = $1 AND peer = $2)
             OR EXISTS (SELECT 1 FROM group_members x JOIN group_members y ON x.group_id = y.group_id
                         WHERE x.account_id = $1 AND y.account_id = $2)",
    )
    .bind(me.account)
    .bind(peer)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    if !allowed {
        return Err(ApiError::NotFound); // same answer as an unknown username
    }
    entry(&st, &sky_kt::mls_label(&username), false).await
}

/// Every version of my own MLS device keys, to check that only my devices are logged.
pub async fn history_devices(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("kthistory:{}", me.account), 30, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let username = my_username(&mut tx, me.account).await?;
    tx.commit().await?;
    entry(&st, &sky_kt::mls_label(&username), true).await
}

pub async fn history(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("kthistory:{}", me.account), 30, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let username = my_username(&mut tx, me.account).await?;
    tx.commit().await?;
    entry(&st, &username, true).await
}

async fn entry(st: &Shared, username: &str, full: bool) -> ApiResult<Json<Value>> {
    let kt = st.kt().await?;
    let pending = kt.is_pending(username).await.map_err(kt_err)?;
    let r = if full {
        kt.history(username).await
    } else {
        kt.lookup(username).await
    };
    match r {
        Ok((head, proof)) => Ok(answer(Some(head), Some(proof), pending)),
        // Not published yet (a new account): say so, so the phone can check again.
        Err(KtError::NotFound) => Ok(answer(None, None, pending)),
        Err(e) => Err(kt_err(e)),
    }
}

#[derive(Deserialize)]
pub struct HeadsQ {
    #[serde(default)]
    after: i64,
    limit: Option<i64>,
}

pub async fn heads(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Query(q): Query<HeadsQ>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("ktheads:{}", client_ip(&ci)), 60, MINUTE)?;
    let limit = q.limit.unwrap_or(100).clamp(1, MAX_HEADS);
    // Make sure the newest head is signed and stored.
    st.kt().await?;
    let mut tx = db::begin_system(&st.db).await?;
    let rows: Vec<(i64, Vec<u8>, Vec<u8>, time::OffsetDateTime)> = sqlx::query_as(
        "SELECT epoch, root, signature, published_at FROM kt_heads WHERE epoch > $1 ORDER BY epoch LIMIT $2",
    )
    .bind(q.after.max(0))
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    let latest: Option<i64> = sqlx::query_scalar("SELECT max(epoch) FROM kt_heads")
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "latest": latest.unwrap_or(0),
        "heads": rows.iter().map(|(e, r, s, at)| json!({
            "epoch": e, "root": b64(r), "signature": b64(s),
            "published_at": at.unix_timestamp() * 1000,
        })).collect::<Vec<_>>(),
    })))
}

#[derive(Deserialize)]
pub struct AuditQ {
    start: u64,
    end: u64,
}

pub async fn audit(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Query(q): Query<AuditQ>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("ktaudit:{}", client_ip(&ci)), 30, MINUTE)?;
    if q.start < 1 || q.end <= q.start || q.end - q.start > MAX_AUDIT_SPAN {
        return Err(ApiError::BadRequest("bad_range"));
    }
    let kt = st.kt().await?;
    let proof = kt.audit(q.start, q.end).await.map_err(kt_err)?;
    Ok(Json(
        json!({ "start": q.start, "end": q.end, "proof": b64(&proof) }),
    ))
}
