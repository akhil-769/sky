//! Push registration and Remote Vibe (Phase 8, ADR-022).
//!
//! The server enforces every Vibe rule, so a modified app can't get around them:
//! - mutual opt-in: each person's setting must include the other (policy 'everyone' =
//!   all connections, 'friends' = connections they picked, 'nobody' = off);
//! - connections only, never across a block;
//! - the recipient's cooldown between two Vibes from the same person, at most
//!   `PAIR_PER_HOUR` per pair and `SENDER_PER_HOUR` per sender (counted in the database,
//!   so restarts don't reset them).
//!
//! Status is honest: "sent" when accepted, "delivered" only when the recipient's phone
//! confirmed with the one-time token inside the encrypted push (or fetched it). There is
//! no "vibrated": the server can't know, and Do Not Disturb or silent mode may stop it.

use axum::Json;
use axum::extract::{ConnectInfo, Path, State};
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::SocketAddr;
use time::OffsetDateTime;
use uuid::Uuid;

use super::messaging::connected_peer;
use crate::auth::Authed;
use crate::crypto::{b64, random_bytes, sha256, unb64, unb64_fixed};
use crate::error::{ApiError, ApiResult};
use crate::push::{self, Payload, Platform};
const MINUTE: std::time::Duration = std::time::Duration::from_secs(60);
use crate::{Shared, client_ip, db};

pub const PATTERNS: [&str; 5] = ["single", "double", "triple", "heartbeat", "long"];
pub const COOLDOWNS: [i32; 5] = [10, 30, 60, 300, 900];
pub const PAIR_PER_HOUR: i64 = 20;
pub const SENDER_PER_HOUR: i64 = 60;

// ---------------------------------------------------------------- push tokens

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PushReq {
    platform: String,
    token: String,
    /// 32 random bytes, base64url, made on the phone: push payloads are encrypted with it.
    key: String,
}

/// Register (or replace) this device's push token.
pub async fn put_push(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<PushReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("push:{}", me.account), 20, MINUTE)?;
    let platform = Platform::parse(&req.platform).ok_or(ApiError::BadRequest("bad_platform"))?;
    let token = req.token.trim();
    if !(8..=4096).contains(&token.len()) || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(ApiError::BadRequest("bad_token"));
    }
    let key: [u8; 32] = unb64_fixed(&req.key).ok_or(ApiError::BadRequest("bad_key"))?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    // A token belongs to one device: if this phone was set up before (another account
    // or a reinstall), the old row lets go of it. Elevated: it may be another account's.
    db::elevate(&mut tx).await?;
    sqlx::query(
        "UPDATE devices SET push_platform = NULL, push_token = NULL, push_key = NULL
          WHERE push_token = $1 AND id <> $2",
    )
    .bind(token)
    .bind(me.device)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE devices SET push_platform = $2, push_token = $3, push_key = $4
          WHERE id = $1 AND account_id = $5 AND revoked_at IS NULL",
    )
    .bind(me.device)
    .bind(&req.platform)
    .bind(token)
    .bind(&key[..])
    .bind(me.account)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "ok": true, "delivering": st.push.configured(platform) }),
    ))
}

pub async fn delete_push(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query(
        "UPDATE devices SET push_platform = NULL, push_token = NULL, push_key = NULL WHERE id = $1",
    )
    .bind(me.device)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- settings

async fn settings_of(tx: &mut db::Tx, account: Uuid) -> Result<(String, i32), sqlx::Error> {
    let row: Option<(String, i32)> =
        sqlx::query_as("SELECT policy, cooldown_s FROM vibe_settings WHERE account = $1")
            .bind(account)
            .fetch_optional(&mut **tx)
            .await?;
    Ok(row.unwrap_or_else(|| ("friends".into(), 60)))
}

/// My settings, and for each connection: whether I let them, and whether they let me.
pub async fn get_settings(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let (policy, cooldown) = settings_of(&mut tx, me.account).await?;
    db::elevate(&mut tx).await?; // their settings and grants are theirs
    let rows: Vec<(String, bool, bool)> = sqlx::query_as(
        "SELECT a.username,
                EXISTS (SELECT 1 FROM vibe_grants g WHERE g.owner = $1 AND g.peer = a.id),
                coalesce(s.policy, 'friends') = 'everyone'
                  OR (coalesce(s.policy, 'friends') = 'friends'
                      AND EXISTS (SELECT 1 FROM vibe_grants g WHERE g.owner = a.id AND g.peer = $1))
           FROM connections c
           JOIN accounts a ON a.id = c.peer
           LEFT JOIN vibe_settings s ON s.account = a.id
          WHERE c.owner = $1
          ORDER BY a.username",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let people: Vec<Value> = rows
        .into_iter()
        .map(|(u, mine, theirs)| json!({ "username": u, "picked": mine, "they_allow": theirs }))
        .collect();
    Ok(Json(
        json!({ "policy": policy, "cooldown_s": cooldown, "people": people }),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsReq {
    policy: Option<String>,
    cooldown_s: Option<i32>,
}

pub async fn put_settings(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<SettingsReq>,
) -> ApiResult<Json<Value>> {
    if let Some(p) = &req.policy
        && !["everyone", "friends", "nobody"].contains(&p.as_str())
    {
        return Err(ApiError::BadRequest("bad_policy"));
    }
    if let Some(c) = req.cooldown_s
        && !COOLDOWNS.contains(&c)
    {
        return Err(ApiError::BadRequest("bad_cooldown"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query(
        "INSERT INTO vibe_settings (account, policy, cooldown_s) VALUES ($1, coalesce($2, 'friends'), coalesce($3, 60))
         ON CONFLICT (account) DO UPDATE SET policy = coalesce($2, vibe_settings.policy),
                                             cooldown_s = coalesce($3, vibe_settings.cooldown_s)",
    )
    .bind(me.account)
    .bind(req.policy)
    .bind(req.cooldown_s)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    get_settings(State(st), me).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GrantReq {
    allow: bool,
}

/// Pick (or un-pick) a connection who may send me VIBEs.
pub async fn put_grant(
    State(st): State<Shared>,
    me: Authed,
    Path(raw): Path<String>,
    Json(req): Json<GrantReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("vibegrant:{}", me.account), 120, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let peer = connected_peer(&mut tx, me.account, &raw).await?;
    let q = if req.allow {
        "INSERT INTO vibe_grants (owner, peer) VALUES ($1, $2) ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM vibe_grants WHERE owner = $1 AND peer = $2"
    };
    sqlx::query(q)
        .bind(me.account)
        .bind(peer)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- sending

/// `owner`'s setting includes `peer` (they must already be connected).
async fn lets(tx: &mut db::Tx, owner: Uuid, peer: Uuid) -> Result<bool, sqlx::Error> {
    let (policy, _) = settings_of(tx, owner).await?;
    Ok(match policy.as_str() {
        "everyone" => true,
        "friends" => {
            sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM vibe_grants WHERE owner = $1 AND peer = $2)",
            )
            .bind(owner)
            .bind(peer)
            .fetch_one(&mut **tx)
            .await?
        }
        _ => false,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SendReq {
    to: String,
    pattern: String,
}

pub async fn send(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<SendReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("vibe:{}", me.account), 10, MINUTE)?;
    if !PATTERNS.contains(&req.pattern.as_str()) {
        return Err(ApiError::BadRequest("bad_pattern"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    // Every refusal below looks the same, so the sender can't tell a block from a setting.
    let not_allowed = ApiError::Forbidden("vibe_not_allowed");
    let Ok(peer) = connected_peer(&mut tx, me.account, &req.to).await else {
        return Err(not_allowed);
    };
    db::elevate(&mut tx).await?; // the recipient's settings, grants and Vibes are theirs
    let back: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM connections WHERE owner = $1 AND peer = $2)",
    )
    .bind(peer)
    .bind(me.account)
    .fetch_one(&mut *tx)
    .await?;
    if !back || db::blocked_between(&mut tx, me.account, peer).await? {
        return Err(not_allowed);
    }
    db::elevate(&mut tx).await?; // blocked_between turns elevation off again
    if !lets(&mut tx, peer, me.account).await? || !lets(&mut tx, me.account, peer).await? {
        return Err(not_allowed);
    }
    // Flood limits and the recipient's cooldown.
    let (_, cooldown) = settings_of(&mut tx, peer).await?;
    let (last_secs, pair_hour, sender_hour): (Option<f64>, i64, i64) = sqlx::query_as(
        "SELECT (SELECT extract(epoch FROM now() - max(created_at))::float8 FROM vibes
                  WHERE sender = $1 AND recipient = $2),
                (SELECT count(*) FROM vibes WHERE sender = $1 AND recipient = $2
                  AND created_at > now() - interval '1 hour'),
                (SELECT count(*) FROM vibes WHERE sender = $1 AND created_at > now() - interval '1 hour')",
    )
    .bind(me.account)
    .bind(peer)
    .fetch_one(&mut *tx)
    .await?;
    if let Some(s) = last_secs
        && s < cooldown as f64
    {
        return Err(ApiError::RateLimited {
            retry_after_secs: (cooldown as f64 - s).ceil().max(1.0) as u64,
        });
    }
    if pair_hour >= PAIR_PER_HOUR || sender_hour >= SENDER_PER_HOUR {
        return Err(ApiError::RateLimited {
            retry_after_secs: 600,
        });
    }
    let id = Uuid::new_v4();
    let ack: [u8; 32] = random_bytes();
    let ack_b64 = b64(&ack);
    let at: OffsetDateTime = sqlx::query_scalar(
        "INSERT INTO vibes (id, sender, recipient, pattern, ack_hash) VALUES ($1, $2, $3, $4, $5)
         RETURNING created_at",
    )
    .bind(id)
    .bind(me.account)
    .bind(peer)
    .bind(&req.pattern)
    .bind(&sha256(&[&ack])[..])
    .fetch_one(&mut *tx)
    .await?;
    let from: String = sqlx::query_scalar("SELECT username FROM accounts WHERE id = $1")
        .bind(me.account)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    let at_ms = (at.unix_timestamp_nanos() / 1_000_000) as i64;
    push::notify(
        &st,
        peer,
        None,
        Payload::Vibe {
            id,
            from: from.clone(),
            pattern: req.pattern.clone(),
            ack: ack_b64,
            at_ms,
        },
    );
    // Open apps hear it at once over their socket (same content as the push).
    st.hub.send(
        peer,
        &json!({ "type": "vibe", "id": id, "from": from, "pattern": req.pattern, "at": at_ms })
            .to_string(),
    );
    Ok(Json(json!({ "id": id, "status": "sent", "at": at_ms })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AckReq {
    ack: String,
}

/// The recipient's phone confirms a VIBE arrived. No account needed (it runs from the
/// notification handler, which may have no session); the token is single-use and only
/// ever travelled inside the encrypted push. The answer is the same either way.
pub async fn ack(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Json(req): Json<AckReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("vibeack:{}", client_ip(&ci)), 60, MINUTE)?;
    if let Some(raw) = unb64(&req.ack).filter(|b| b.len() == 32) {
        let mut tx = db::begin_system(&st.db).await?;
        sqlx::query(
            "UPDATE vibes SET delivered_at = now() WHERE ack_hash = $1 AND delivered_at IS NULL",
        )
        .bind(&sha256(&[&raw])[..])
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// The last day's VIBEs: incoming (fetching them counts as delivered to this device)
/// and outgoing with their status.
pub async fn list(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("vibelist:{}", me.account), 60, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    type Row = (Uuid, String, String, OffsetDateTime, bool);
    let incoming: Vec<Row> = sqlx::query_as(
        "SELECT v.id, a.username, v.pattern, v.created_at, true FROM vibes v
           JOIN accounts a ON a.id = v.sender
          WHERE v.recipient = $1 AND v.created_at > now() - interval '1 day'
          ORDER BY v.created_at DESC LIMIT 100",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    let outgoing: Vec<Row> = sqlx::query_as(
        "SELECT v.id, a.username, v.pattern, v.created_at, v.delivered_at IS NOT NULL FROM vibes v
           JOIN accounts a ON a.id = v.recipient
          WHERE v.sender = $1 AND v.created_at > now() - interval '1 day'
          ORDER BY v.created_at DESC LIMIT 100",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    if !incoming.is_empty() {
        db::elevate(&mut tx).await?;
        sqlx::query(
            "UPDATE vibes SET delivered_at = now() WHERE recipient = $1 AND delivered_at IS NULL
               AND created_at > now() - interval '1 day'",
        )
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    let ms = |t: &OffsetDateTime| (t.unix_timestamp_nanos() / 1_000_000) as i64;
    let inc: Vec<Value> = incoming
        .iter()
        .map(|(id, u, p, t, _)| json!({ "id": id, "from": u, "pattern": p, "at": ms(t) }))
        .collect();
    let out: Vec<Value> = outgoing
        .iter()
        .map(|(id, u, p, t, d)| {
            json!({ "id": id, "to": u, "pattern": p, "at": ms(t), "status": if *d { "delivered" } else { "sent" } })
        })
        .collect();
    Ok(Json(json!({ "incoming": inc, "outgoing": out })))
}
