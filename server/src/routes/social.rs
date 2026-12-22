//! Connection requests, connections, blocks, QR tokens and pairing codes.
//! Nobody can message anyone in SKY without an accepted connection (Phase 4
//! enforces this on delivery); this module is the only way to create one.

use std::net::SocketAddr;
use std::time::Duration;

use axum::Json;
use axum::extract::{ConnectInfo, Path, State};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::profile::{describe, lookup_visible};
use super::{AccountRow, public_profile};
use crate::auth::Authed;
use crate::crypto::{self, CROCKFORD, sha256};
use crate::db::{self, Tx};
use crate::error::{ApiError, ApiResult};
use crate::{PAIRING_TTL, Shared, client_ip, username};

const HOUR: Duration = Duration::from_secs(3600);
const TEN_MIN: Duration = Duration::from_secs(600);

#[derive(Deserialize)]
pub struct ByUsername {
    username: String,
}

/// Make `a` and `b` connected both ways and clear any requests between them.
/// The transaction must be elevated (the peer's row belongs to the peer).
async fn connect(tx: &mut Tx, a: Uuid, b: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO connections (owner, peer) VALUES ($1, $2), ($2, $1) ON CONFLICT DO NOTHING",
    )
    .bind(a)
    .bind(b)
    .execute(&mut **tx)
    .await?;
    clear_requests(tx, a, b).await
}

async fn clear_requests(tx: &mut Tx, a: Uuid, b: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM connection_requests
          WHERE (from_account = $1 AND to_account = $2) OR (from_account = $2 AND to_account = $1)",
    )
    .bind(a)
    .bind(b)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Send a request, or connect at once if the other side already asked us.
async fn request_or_connect(
    tx: &mut Tx,
    me: Uuid,
    target: &AccountRow,
    connected: bool,
    pending: &str,
    via: &str,
) -> ApiResult<Value> {
    if target.id == me {
        return Err(ApiError::BadRequest("self"));
    }
    let status = if connected {
        "connected"
    } else if pending == "incoming" {
        db::elevate(tx).await?;
        connect(tx, me, target.id).await?;
        "connected"
    } else {
        sqlx::query(
            "INSERT INTO connection_requests (id, from_account, to_account, via) VALUES ($1, $2, $3, $4)
             ON CONFLICT (from_account, to_account) DO NOTHING",
        )
        .bind(Uuid::new_v4())
        .bind(me)
        .bind(target.id)
        .bind(via)
        .execute(&mut **tx)
        .await?;
        "sent"
    };
    let mut p = public_profile(target, status == "connected");
    p["status"] = json!(status);
    Ok(p)
}

pub async fn send_request(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<ByUsername>,
) -> ApiResult<Json<Value>> {
    st.limiter.hit(&format!("req:{}", me.account), 50, HOUR)?;
    let name = username::validate(&req.username).map_err(|_| ApiError::NotFound)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let (target, connected, pending) = lookup_visible(&mut tx, me.account, &name, false)
        .await?
        .ok_or(ApiError::NotFound)?;
    let out =
        request_or_connect(&mut tx, me.account, &target, connected, pending, "username").await?;
    tx.commit().await?;
    Ok(Json(out))
}

#[derive(sqlx::FromRow)]
struct RequestRow {
    request_id: Uuid,
    incoming: bool,
    via: String,
    created_at: time::OffsetDateTime,
    #[sqlx(flatten)]
    other: AccountRow,
}

pub async fn list_requests(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    // RLS already limits connection_requests to rows where the caller is a party.
    let rows: Vec<RequestRow> = sqlx::query_as("SELECT r.id AS request_id, r.to_account = $1 AS incoming, r.via, r.created_at,
                a.id, a.username, a.sky_id, a.discoverable, a.display_name, a.bio, a.avatar, a.strangers_see
           FROM connection_requests r
           JOIN accounts a ON a.id = CASE WHEN r.to_account = $1 THEN r.from_account ELSE r.to_account END
          ORDER BY r.created_at DESC")
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let (mut incoming, mut outgoing) = (vec![], vec![]);
    for r in rows {
        let item = json!({
            "id": r.request_id,
            "via": r.via,
            "created_at": r.created_at.unix_timestamp(),
            "profile": public_profile(&r.other, false),
        });
        if r.incoming {
            incoming.push(item)
        } else {
            outgoing.push(item)
        }
    }
    Ok(Json(json!({ "incoming": incoming, "outgoing": outgoing })))
}

pub async fn accept_request(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let from: Option<Uuid> = sqlx::query_scalar(
        "SELECT from_account FROM connection_requests WHERE id = $1 AND to_account = $2",
    )
    .bind(id)
    .bind(me.account)
    .fetch_optional(&mut *tx)
    .await?;
    let from = from.ok_or(ApiError::NotFound)?;
    db::elevate(&mut tx).await?;
    connect(&mut tx, me.account, from).await?;
    tx.commit().await?;
    Ok(Json(json!({ "status": "connected" })))
}

/// Reject (incoming) or cancel (outgoing). The sender is never told which.
pub async fn drop_request(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let n = sqlx::query(
        "DELETE FROM connection_requests WHERE id = $1 AND (from_account = $2 OR to_account = $2)",
    )
    .bind(id)
    .bind(me.account)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    if n == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn list_connections(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let rows: Vec<AccountRow> = sqlx::query_as(concat!(
        "SELECT ", crate::account_cols!(),
        " FROM accounts WHERE id IN (SELECT peer FROM connections WHERE owner = $1) ORDER BY username"
    ))
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "connections": rows.iter().map(|a| public_profile(a, true)).collect::<Vec<_>>() }),
    ))
}

async fn account_id(tx: &mut Tx, raw: &str) -> ApiResult<Uuid> {
    let name = username::validate(raw).map_err(|_| ApiError::NotFound)?;
    let id: Option<Uuid> = sqlx::query_scalar("SELECT id FROM accounts WHERE username = $1")
        .bind(name)
        .fetch_optional(&mut **tx)
        .await?;
    id.ok_or(ApiError::NotFound)
}

pub async fn remove_connection(
    State(st): State<Shared>,
    me: Authed,
    Path(raw): Path<String>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let peer = account_id(&mut tx, &raw).await?;
    let connected: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM connections WHERE owner = $1 AND peer = $2)",
    )
    .bind(me.account)
    .bind(peer)
    .fetch_one(&mut *tx)
    .await?;
    if !connected {
        return Err(ApiError::NotFound);
    }
    db::elevate(&mut tx).await?;
    sqlx::query(
        "DELETE FROM connections WHERE (owner = $1 AND peer = $2) OR (owner = $2 AND peer = $1)",
    )
    .bind(me.account)
    .bind(peer)
    .execute(&mut *tx)
    .await?;
    // Ghost Mode and Vibe grants only exist between connections.
    sqlx::query(
        "DELETE FROM vibe_grants WHERE (owner = $1 AND peer = $2) OR (owner = $2 AND peer = $1)",
    )
    .bind(me.account)
    .bind(peer)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM ghost_grants WHERE (owner = $1 AND peer = $2) OR (owner = $2 AND peer = $1)",
    )
    .bind(me.account)
    .bind(peer)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

/// Block: removes any connection and pending requests both ways. The blocked
/// person is not notified; to them you simply stop existing in search.
pub async fn block(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<ByUsername>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let other = account_id(&mut tx, &req.username).await?;
    if other == me.account {
        return Err(ApiError::BadRequest("self"));
    }
    sqlx::query("INSERT INTO blocks (blocker, blocked) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(me.account)
        .bind(other)
        .execute(&mut *tx)
        .await?;
    db::elevate(&mut tx).await?;
    sqlx::query(
        "DELETE FROM connections WHERE (owner = $1 AND peer = $2) OR (owner = $2 AND peer = $1)",
    )
    .bind(me.account)
    .bind(other)
    .execute(&mut *tx)
    .await?;
    // Ghost Mode and Vibe grants only exist between connections.
    sqlx::query(
        "DELETE FROM vibe_grants WHERE (owner = $1 AND peer = $2) OR (owner = $2 AND peer = $1)",
    )
    .bind(me.account)
    .bind(other)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM ghost_grants WHERE (owner = $1 AND peer = $2) OR (owner = $2 AND peer = $1)",
    )
    .bind(me.account)
    .bind(other)
    .execute(&mut *tx)
    .await?;
    clear_requests(&mut tx, me.account, other).await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn list_blocks(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT a.username, a.sky_id FROM blocks b JOIN accounts a ON a.id = b.blocked WHERE b.blocker = $1 ORDER BY a.username",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "blocks": rows.into_iter().map(|(u, s)| json!({ "username": u, "sky_id": s })).collect::<Vec<_>>() }),
    ))
}

pub async fn unblock(
    State(st): State<Shared>,
    me: Authed,
    Path(raw): Path<String>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let other = account_id(&mut tx, &raw).await?;
    let n = sqlx::query("DELETE FROM blocks WHERE blocker = $1 AND blocked = $2")
        .bind(me.account)
        .bind(other)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    tx.commit().await?;
    if n == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

// ---- QR -------------------------------------------------------------------

/// Issue a fresh QR token. Only one is live per account: rotating kills the old
/// one, so a leaked screenshot stops working as soon as you refresh your code.
/// A QR scan creates a request (the token can be shared beyond the room);
/// a pairing code connects directly (it is short-lived and single-use).
pub async fn rotate_qr(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    st.limiter.hit(&format!("qr:{}", me.device), 30, HOUR)?;
    let token = format!("sky_qr_{}", crypto::b64(&crypto::random_bytes::<24>()));
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query(
        "INSERT INTO qr_tokens (account_id, token_hash) VALUES ($1, $2)
         ON CONFLICT (account_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = now()",
    )
    .bind(me.account)
    .bind(&sha256(&[token.as_bytes()])[..])
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "token": token, "link": format!("sky://add/{token}") }),
    ))
}

#[derive(Deserialize)]
pub struct TokenReq {
    token: String,
}

async fn qr_owner(
    st: &Shared,
    me: &Authed,
    token: &str,
    tx: &mut Tx,
) -> ApiResult<(AccountRow, bool, &'static str)> {
    st.limiter.hit(&format!("qrscan:{}", me.device), 60, HOUR)?;
    let token = token.trim().trim_start_matches("sky://add/");
    if !token.starts_with("sky_qr_") || token.len() > 64 {
        return Err(ApiError::NotFound);
    }
    // Elevated only for the lookup: the token row belongs to its owner.
    db::elevate(tx).await?;
    let owner: Option<AccountRow> = sqlx::query_as(concat!(
        "SELECT ",
        crate::account_cols!(),
        " FROM accounts WHERE id = (SELECT account_id FROM qr_tokens WHERE token_hash = $1)"
    ))
    .bind(&sha256(&[token.as_bytes()])[..])
    .fetch_optional(&mut **tx)
    .await?;
    sqlx::query("SELECT set_config('sky.system', '', true)")
        .execute(&mut **tx)
        .await?;
    let owner = owner.ok_or(ApiError::NotFound)?;
    if owner.id == me.account {
        return Err(ApiError::BadRequest("own_code"));
    }
    describe(tx, me.account, owner, true)
        .await?
        .ok_or(ApiError::NotFound)
}

/// Preview whose code this is before sending anything.
pub async fn resolve_qr(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<TokenReq>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let (owner, connected, pending) = qr_owner(&st, &me, &req.token, &mut tx).await?;
    tx.commit().await?;
    let mut p = public_profile(&owner, connected);
    p["request"] = json!(pending);
    Ok(Json(p))
}

pub async fn redeem_qr(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<TokenReq>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let (owner, connected, pending) = qr_owner(&st, &me, &req.token, &mut tx).await?;
    let out = request_or_connect(&mut tx, me.account, &owner, connected, pending, "qr").await?;
    tx.commit().await?;
    Ok(Json(out))
}

// ---- Pairing codes ----------------------------------------------------------

fn pairing_hash(st: &Shared, code: &str) -> [u8; 32] {
    crypto::hmac(&st.secret, &[b"SKY-pair-v1|", code.as_bytes()])
}

pub async fn create_pairing(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("paircreate:{}", me.device), 20, HOUR)?;
    let code = crypto::crockford(&crypto::random_bytes::<5>(), 8);
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query("DELETE FROM pairing_codes WHERE account_id = $1")
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO pairing_codes (code_hash, account_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))")
        .bind(&pairing_hash(&st, &code)[..])
        .bind(me.account)
        .bind(PAIRING_TTL.as_secs() as f64)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "code": format!("{}-{}", &code[..4], &code[4..]), "expires_in": PAIRING_TTL.as_secs() }),
    ))
}

pub async fn cancel_pairing(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query("DELETE FROM pairing_codes WHERE account_id = $1")
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct CodeReq {
    code: String,
}

/// 40-bit codes are only safe because guessing is throttled: 5 wrong codes per
/// device and 20 per IP per 10 minutes, and each code lives 5 minutes.
pub async fn redeem_pairing(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    me: Authed,
    Json(req): Json<CodeReq>,
) -> ApiResult<Json<Value>> {
    let dev_key = format!("pairfail:{}", me.device);
    let ip_key = format!("pairfail-ip:{}", client_ip(&ci));
    st.limiter.check(&dev_key, 5, TEN_MIN)?;
    st.limiter.check(&ip_key, 20, TEN_MIN)?;
    let fail = |st: &Shared| {
        st.limiter.record(&dev_key, TEN_MIN);
        st.limiter.record(&ip_key, TEN_MIN);
        ApiError::NotFound
    };
    let code = crypto::normalize_crockford(&req.code);
    if code.len() != 8 || !code.bytes().all(|b| CROCKFORD.contains(&b)) {
        return Err(fail(&st));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    db::elevate(&mut tx).await?;
    let owner: Option<Uuid> = sqlx::query_scalar(
        "UPDATE pairing_codes SET used_at = now()
          WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() AND account_id <> $2
          RETURNING account_id",
    )
    .bind(&pairing_hash(&st, &code)[..])
    .bind(me.account)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(owner) = owner else {
        tx.commit().await?;
        return Err(fail(&st));
    };
    let row: AccountRow = sqlx::query_as(concat!(
        "SELECT ",
        crate::account_cols!(),
        " FROM accounts WHERE id = $1"
    ))
    .bind(owner)
    .fetch_one(&mut *tx)
    .await?;
    if db::blocked_between(&mut tx, me.account, owner).await? {
        tx.commit().await?; // the code is burned either way
        return Err(ApiError::NotFound);
    }
    db::elevate(&mut tx).await?;
    connect(&mut tx, me.account, owner).await?;
    tx.commit().await?;
    let mut p = public_profile(&row, true);
    p["status"] = json!("connected");
    Ok(Json(p))
}
