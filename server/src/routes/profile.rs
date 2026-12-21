use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{AccountRow, public_profile};
use crate::auth::Authed;
use crate::db;
use crate::error::{ApiError, ApiResult};
use crate::routes::identity::LockReq;
use crate::{Shared, username};

pub async fn me(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let a: AccountRow = sqlx::query_as(concat!(
        "SELECT ",
        crate::account_cols!(),
        " FROM accounts WHERE id = $1"
    ))
    .bind(me.account)
    .fetch_one(&mut *tx)
    .await?;
    let lock: bool =
        sqlx::query_scalar("SELECT reglock_hash IS NOT NULL FROM accounts WHERE id = $1")
            .bind(me.account)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "username": a.username,
        "sky_id": a.sky_id,
        "device_id": me.device,
        "discoverable": a.discoverable,
        "display_name": a.display_name,
        "bio": a.bio,
        "avatar": a.avatar,
        "strangers_see": a.strangers_see,
        "registration_lock": lock,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateMe {
    discoverable: Option<bool>,
    display_name: Option<String>,
    bio: Option<String>,
    avatar: Option<Value>,
    strangers_see: Option<StrangersSee>,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StrangersSee {
    display_name: bool,
    avatar: bool,
    bio: bool,
}

/// Empty string clears a text field.
fn text(v: Option<String>, max: usize) -> ApiResult<Option<Option<String>>> {
    match v {
        None => Ok(None),
        Some(s) => {
            let s = s.trim().to_owned();
            if s.chars().count() > max || s.chars().any(|c| c.is_control()) {
                return Err(ApiError::BadRequest("bad_text"));
            }
            Ok(Some(if s.is_empty() { None } else { Some(s) }))
        }
    }
}

pub async fn update_me(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<UpdateMe>,
) -> ApiResult<Json<Value>> {
    let display_name = text(req.display_name, 32)?;
    let bio = text(req.bio, 120)?;
    if let Some(a) = &req.avatar
        && (!a.is_object() || a.to_string().len() > 2048)
    {
        return Err(ApiError::BadRequest("bad_avatar"));
    }
    let strangers = req
        .strangers_see
        .map(serde_json::to_value)
        .transpose()
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    // RLS (own_update) restricts this to the caller's row as well.
    sqlx::query(
        "UPDATE accounts SET
            discoverable  = coalesce($2, discoverable),
            display_name  = CASE WHEN $3 THEN $4 ELSE display_name END,
            bio           = CASE WHEN $5 THEN $6 ELSE bio END,
            avatar        = coalesce($7, avatar),
            strangers_see = coalesce($8, strangers_see)
          WHERE id = $1",
    )
    .bind(me.account)
    .bind(req.discoverable)
    .bind(display_name.is_some())
    .bind(display_name.flatten())
    .bind(bio.is_some())
    .bind(bio.flatten())
    .bind(req.avatar)
    .bind(strangers)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    self::me(State(st), me).await
}

/// Delete the account and everything tied to it (devices, sessions, graph).
pub async fn delete_me(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    // Connections and requests have rows owned by the other side too.
    db::elevate(&mut tx).await?;
    sqlx::query("DELETE FROM accounts WHERE id = $1")
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    st.hub.drop_account(me.account);
    Ok(Json(json!({ "ok": true })))
}

pub async fn set_lock(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<LockReq>,
) -> ApiResult<Json<Value>> {
    let (salt, hash) = req.prepare().await?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query("UPDATE accounts SET reglock_salt = $2, reglock_hash = $3 WHERE id = $1")
        .bind(me.account)
        .bind(salt)
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "registration_lock": true })))
}

pub async fn clear_lock(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query("UPDATE accounts SET reglock_salt = NULL, reglock_hash = NULL WHERE id = $1")
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "registration_lock": false })))
}

/// Exact-match username lookup. Not discoverable, blocked (either way) and
/// nonexistent all return the same 404, so the directory cannot be used to learn
/// who blocked you. Rate-limited per device to slow enumeration.
pub async fn directory(
    State(st): State<Shared>,
    me: Authed,
    Path(raw): Path<String>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("dir:{}", me.device), 30, Duration::from_secs(60))?;
    st.limiter.hit(
        &format!("dirday:{}", me.account),
        500,
        Duration::from_secs(86_400),
    )?;
    let name = username::validate(&raw).map_err(|_| ApiError::NotFound)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let found = lookup_visible(&mut tx, me.account, &name, false).await?;
    tx.commit().await?;
    let (a, connected, request) = found.ok_or(ApiError::NotFound)?;
    let mut p = public_profile(&a, connected);
    p["request"] = json!(request);
    Ok(Json(p))
}

/// Find an account by username as `viewer` sees it: None when it does not exist,
/// is blocked in either direction, or is hidden from search (unless `ignore_hidden`,
/// used when the viewer already holds a code from that person).
/// Returns (row, connected, pending request direction).
pub async fn lookup_visible(
    tx: &mut db::Tx,
    viewer: uuid::Uuid,
    name: &str,
    ignore_hidden: bool,
) -> ApiResult<Option<(AccountRow, bool, &'static str)>> {
    let a: Option<AccountRow> = sqlx::query_as(concat!(
        "SELECT ",
        crate::account_cols!(),
        " FROM accounts WHERE username = $1"
    ))
    .bind(name)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(a) = a else { return Ok(None) };
    describe(tx, viewer, a, ignore_hidden).await
}

pub async fn describe(
    tx: &mut db::Tx,
    viewer: uuid::Uuid,
    a: AccountRow,
    ignore_hidden: bool,
) -> ApiResult<Option<(AccountRow, bool, &'static str)>> {
    if a.id != viewer && db::blocked_between(tx, viewer, a.id).await? {
        return Ok(None);
    }
    let connected: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM connections WHERE owner = $1 AND peer = $2)",
    )
    .bind(viewer)
    .bind(a.id)
    .fetch_one(&mut **tx)
    .await?;
    if !a.discoverable && !connected && !ignore_hidden && a.id != viewer {
        return Ok(None);
    }
    let dir: Option<bool> = sqlx::query_scalar(
        "SELECT from_account = $1 FROM connection_requests
          WHERE (from_account = $1 AND to_account = $2) OR (from_account = $2 AND to_account = $1) LIMIT 1",
    )
    .bind(viewer)
    .bind(a.id)
    .fetch_optional(&mut **tx)
    .await?;
    let request = match dir {
        Some(true) => "outgoing",
        Some(false) => "incoming",
        None => "none",
    };
    Ok(Some((a, connected, request)))
}
