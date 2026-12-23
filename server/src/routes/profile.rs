use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{AccountRow, public_profile};
use crate::auth::Authed;
use crate::db;
use crate::error::{ApiError, ApiResult};
use uuid::Uuid;

use crate::crypto;
use crate::routes::identity::{self, LockReq};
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
    let (lock, auto_days, delete_after): (bool, Option<i16>, Option<String>) = sqlx::query_as(
        "SELECT reglock_hash IS NOT NULL, autodelete_days, delete_after::text
           FROM accounts WHERE id = $1",
    )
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
        // Only ever shown to the account itself.
        "auto_delete_days": auto_days.unwrap_or(0),
        "delete_after": delete_after,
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
    /// Delete the account after this many days without using SKY; 0 = never.
    auto_delete_days: Option<i16>,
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
    if let Some(d) = req.auto_delete_days
        && ![0, 30, 90, 183, 365].contains(&d)
    {
        return Err(ApiError::BadRequest("bad_auto_delete"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    if let Some(d) = req.auto_delete_days {
        // Setting it counts as activity: the clock starts today.
        sqlx::query(
            "UPDATE accounts SET autodelete_days = nullif($2, 0),
                    delete_after = CASE WHEN $2 = 0 THEN NULL ELSE current_date + $2 END,
                    delete_reminded = NULL
              WHERE id = $1",
        )
        .bind(me.account)
        .bind(d)
        .execute(&mut *tx)
        .await?;
    }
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
#[derive(Deserialize)]
pub struct DeleteReq {
    challenge_id: Uuid,
    signature: String,
}

/// Deleting the account can't be undone, so a bearer token alone isn't enough: the
/// device must also sign a fresh, single-use challenge with its identity key.
pub async fn delete_me(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<DeleteReq>,
) -> ApiResult<Json<Value>> {
    let signature = identity::sig(&req.signature)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let nonce = identity::consume_challenge(&mut tx, req.challenge_id, "delete").await?;
    let pk: Vec<u8> = sqlx::query_scalar("SELECT public_key FROM devices WHERE id = $1")
        .bind(me.device)
        .fetch_one(&mut *tx)
        .await?;
    let pk: [u8; 32] = pk
        .try_into()
        .map_err(|_| ApiError::Internal("key length".into()))?;
    let msg = identity::proof_message(&["delete", &nonce, &me.device.to_string()]);
    if !crypto::verify_ed25519(&pk, msg.as_bytes(), &signature) {
        tx.commit().await?; // keep the challenge burned
        return Err(ApiError::BadRequest("bad_signature"));
    }
    // Connections and requests have rows owned by the other side too.
    db::elevate(&mut tx).await?;
    let username: String =
        sqlx::query_scalar("DELETE FROM accounts WHERE id = $1 RETURNING username")
            .bind(me.account)
            .fetch_one(&mut *tx)
            .await?;
    tracing::info!(target: "audit", "account deleted");
    // The key transparency log keeps a tombstone (ADR-024).
    crate::kt::enqueue(&mut tx, &username, &crate::kt::Entry::Deleted).await?;
    tx.commit().await?;
    st.hub.drop_account(me.account);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct SetLockReq {
    salt: String,
    verifier: String,
    /// Required when a lock is already set: the current PIN's verifier.
    current_verifier: Option<String>,
}

#[derive(Deserialize)]
pub struct ClearLockReq {
    current_verifier: Option<String>,
}

/// If a Registration Lock is set, check the current PIN before it can be changed or
/// removed, so someone holding an unlocked phone can't quietly take the lock off.
/// Wrong PINs share the restore backoff (2^n s, up to a day), so this can't be used
/// to guess the PIN faster than a restore could.
async fn check_current_pin(
    tx: &mut db::Tx,
    account: Uuid,
    current: Option<&str>,
) -> ApiResult<bool> {
    let (hash, failures, wait): (Option<String>, i32, Option<f64>) = sqlx::query_as(
        "SELECT reglock_hash, recovery_failures,
                extract(epoch FROM recovery_next_at - clock_timestamp())::float8
           FROM accounts WHERE id = $1 FOR UPDATE",
    )
    .bind(account)
    .fetch_one(&mut **tx)
    .await?;
    let Some(phc) = hash else { return Ok(true) };
    if let Some(w) = wait.filter(|w| *w > 0.0) {
        return Err(ApiError::RateLimited {
            retry_after_secs: w.ceil() as u64,
        });
    }
    let current = current.ok_or(ApiError::BadRequest("pin_required"))?;
    let v: [u8; 32] = crypto::unb64_fixed(current).ok_or(ApiError::BadRequest("bad_lock"))?;
    if identity::argon2_verify(v.to_vec(), phc).await? {
        sqlx::query(
            "UPDATE accounts SET recovery_failures = 0, recovery_next_at = NULL WHERE id = $1",
        )
        .bind(account)
        .execute(&mut **tx)
        .await?;
        return Ok(true);
    }
    identity::pin_failure(tx, account, failures).await?;
    Ok(false)
}

pub async fn set_lock(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<SetLockReq>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    if !check_current_pin(&mut tx, me.account, req.current_verifier.as_deref()).await? {
        tx.commit().await?; // keep the failure on record
        return Err(ApiError::Forbidden("wrong_pin"));
    }
    let (salt, hash) = LockReq {
        salt: req.salt,
        verifier: req.verifier,
    }
    .prepare()
    .await?;
    sqlx::query("UPDATE accounts SET reglock_salt = $2, reglock_hash = $3 WHERE id = $1")
        .bind(me.account)
        .bind(salt)
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "registration_lock": true })))
}

pub async fn clear_lock(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<ClearLockReq>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    if !check_current_pin(&mut tx, me.account, req.current_verifier.as_deref()).await? {
        tx.commit().await?;
        return Err(ApiError::Forbidden("wrong_pin"));
    }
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
