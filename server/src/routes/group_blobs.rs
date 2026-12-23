//! Encrypted media in groups (photos, voice notes, files, videos).
//!
//! The server stores ciphertext only: each attachment's key travels inside the MLS
//! message, so only group members' phones can read it. Opening works like 1:1 media
//! (`messaging::open_blob`): ask first (a view is counted if the attachment is view
//! limited, per member), get a ticket valid for a minute, then fetch the bytes with it.
//! Only current members may open; whoever leaves or is removed is refused at once.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use super::messaging::{TICKET_SECS, TTL_MAX, TTL_MIN, ms, owner_blob_bytes};
use crate::Shared;
use crate::auth::Authed;
use crate::crypto::{b64, unb64};
use crate::db::{self, Tx};
use crate::error::{ApiError, ApiResult};

const HOUR: std::time::Duration = std::time::Duration::from_secs(3600);
/// Group attachments (videos included) up to 48 MB.
pub const MAX_GROUP_BLOB: usize = 48 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PutQuery {
    ttl: i64,
    /// View limit (1, 2, 3 or 5), counted per member. None: until it expires.
    views: Option<i16>,
}

async fn is_member(tx: &mut Tx, group: Uuid, me: Uuid) -> ApiResult<bool> {
    db::elevate(tx).await?;
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM group_members WHERE group_id = $1 AND account_id = $2)",
    )
    .bind(group)
    .bind(me)
    .fetch_one(&mut **tx)
    .await?)
}

/// Upload an encrypted attachment for a group I'm in.
pub async fn put(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
    Query(q): Query<PutQuery>,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    st.limiter.hit(&format!("blob:{}", me.account), 60, HOUR)?;
    if body.is_empty() || body.len() > MAX_GROUP_BLOB {
        return Err(ApiError::BadRequest("bad_size"));
    }
    if !(TTL_MIN..=TTL_MAX).contains(&q.ttl) {
        return Err(ApiError::BadRequest("bad_ttl"));
    }
    if q.views.is_some_and(|v| ![1, 2, 3, 5].contains(&v)) {
        return Err(ApiError::BadRequest("bad_views"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    if !is_member(&mut tx, group, me.account).await? {
        return Err(ApiError::NotFound);
    }
    let used = owner_blob_bytes(&mut tx, me.account).await?;
    if used + body.len() as i64 > st.blob_quota.load(std::sync::atomic::Ordering::Relaxed) {
        return Err(ApiError::Conflict("storage_full"));
    }
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO group_blobs (id, group_id, owner, data, max_views, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))",
    )
    .bind(id)
    .bind(group)
    .bind(me.account)
    .bind(&body[..])
    .bind(q.views)
    .bind(q.ttl as f64)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "id": id })))
}

fn ticket_mac(st: &crate::AppState, blob: Uuid, account: Uuid, exp_ms: i64) -> [u8; 32] {
    crate::crypto::hmac(
        &st.secret,
        &[
            b"SKY-v1|group-blob-ticket|",
            blob.as_bytes(),
            account.as_bytes(),
            &exp_ms.to_be_bytes(),
        ],
    )
}

/// The live attachment's group, owner and view limit, if I'm a current member.
async fn visible(tx: &mut Tx, id: Uuid, me: Uuid) -> ApiResult<(Uuid, Uuid, Option<i16>)> {
    // Member-read RLS shows the row only to members of its group.
    let row: Option<(Uuid, Uuid, Option<i16>)> = sqlx::query_as(
        "SELECT group_id, owner, max_views FROM group_blobs WHERE id = $1 AND expires_at > now()",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?;
    let (group, owner, max) = row.ok_or(ApiError::NotFound)?;
    if !is_member(tx, group, me).await? {
        return Err(ApiError::NotFound);
    }
    Ok((group, owner, max))
}

/// Open: a view is used if limited (per member); the sender may open only unlimited ones.
pub async fn open(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("blobopen:{}", me.account), 300, HOUR)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let (_, owner, max) = visible(&mut tx, id, me.account).await?;
    let left = match max {
        None => None,
        Some(_) if owner == me.account => return Err(ApiError::Forbidden("view_limited")),
        Some(m) => {
            db::elevate(&mut tx).await?;
            // One atomic step: two opens at once can't both get the last view.
            let views: Option<i16> = sqlx::query_scalar(
                "INSERT INTO group_blob_views (blob_id, account_id, views) VALUES ($1, $2, 1)
                 ON CONFLICT (blob_id, account_id) DO UPDATE SET views = group_blob_views.views + 1
                   WHERE group_blob_views.views < $3
                 RETURNING views",
            )
            .bind(id)
            .bind(me.account)
            .bind(m)
            .fetch_optional(&mut *tx)
            .await?;
            Some(m - views.ok_or(ApiError::Conflict("no_views_left"))?)
        }
    };
    tx.commit().await?;
    let exp = ms(OffsetDateTime::now_utc()) + TICKET_SECS * 1000;
    Ok(Json(
        json!({ "ticket": b64(&ticket_mac(&st, id, me.account, exp)), "ticket_expires": exp, "views_left": left }),
    ))
}

#[derive(Deserialize)]
pub struct TicketQuery {
    t: String,
    e: i64,
}

/// The ciphertext, with a live ticket from `open`, while I'm still a member.
pub async fn get(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
    Query(q): Query<TicketQuery>,
) -> ApiResult<Response> {
    st.limiter
        .hit(&format!("blobget:{}", me.account), 300, HOUR)?;
    let mac = unb64(&q.t).ok_or(ApiError::Forbidden("bad_ticket"))?;
    let now = ms(OffsetDateTime::now_utc());
    if q.e < now
        || q.e > now + TICKET_SECS * 1000
        || !crate::crypto::ct_eq(&mac, &ticket_mac(&st, id, me.account, q.e))
    {
        return Err(ApiError::Forbidden("bad_ticket"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    visible(&mut tx, id, me.account).await?;
    let data: Vec<u8> = sqlx::query_scalar("SELECT data FROM group_blobs WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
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

/// The sender takes an attachment back. Anyone else: the same 404 as a missing one.
pub async fn delete(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    db::elevate(&mut tx).await?;
    let gone = sqlx::query("DELETE FROM group_blobs WHERE id = $1 AND owner = $2")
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
