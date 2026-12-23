//! Groups: the MLS Delivery Service and the roster (Phase 9, ADR-023).
//!
//! What the server does, and enforces whatever the app does:
//! - stores MLS key packages, bound to the uploading device (`sky:<username>:<device>`,
//!   signature checked, signature key pinned per device);
//! - keeps the roster (members, admins) and decides who receives anything. Delivery goes
//!   only to devices that are leaves of the group's MLS tree AND whose account is on the
//!   roster AND that are not revoked. Removing someone, or revoking a device, cuts
//!   delivery at once, before any MLS commit, and drops what was still queued for them;
//! - orders commits: one per epoch, first wins (`stale_epoch` for the rest);
//! - accepts application messages only for the current epoch;
//! - invites: admins only; strangers' invites only if the invitee allows them; links
//!   (also shown as QR) with expiry, use limits and revocation; optional admin approval;
//! - rate limits on creating groups, invites, links and joins.
//!
//! What it cannot do: read messages, group names, pictures or descriptions (all inside
//! MLS); forge a member into the MLS group without a device's key package. What it could
//! do if compromised: put an account it controls on a roster, which honest clients would
//! then add; THREAT_MODEL §5i covers this and the app shows every join.

use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use super::messaging::{TTL_MAX, ms};
use crate::auth::Authed;
use crate::crypto::{b64, random_bytes, sha256, unb64};
use crate::db::{self, Tx};
use crate::error::{ApiError, ApiResult};
use crate::{Shared, username};

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(3600);
const DAY: Duration = Duration::from_secs(86_400);
/// People per group (each may have several devices; MLS caps leaves at 500).
pub const MAX_MEMBERS: i64 = 256;
/// Groups one account can be in.
pub const MAX_GROUPS: i64 = 300;
pub const MAX_ONE_TIME_PACKAGES: i64 = 100;
pub const MAX_APP_MESSAGE: usize = 64 * 1024;
pub const MAX_HANDSHAKE: usize = 128 * 1024;
/// The routes that carry commits, welcomes and key-package batches.
pub const MAX_BIG_BODY: usize = 384 * 1024;
const INVITE_DAYS: i64 = 7;
const LINK_MAX_SECS: i64 = 30 * 86_400;
const PREVIEW_MAX: usize = 12 * 1024;

// ---------------------------------------------------------------- helpers

fn frame_event(group: Uuid) -> String {
    json!({ "type": "group_event", "group": group }).to_string()
}

async fn my_username(tx: &mut Tx, me: Uuid) -> ApiResult<String> {
    Ok(super::messaging::my_username(tx, me).await?)
}

/// My role in the group, or None. Reads my own roster row (allowed by RLS).
async fn role_of(tx: &mut Tx, group: Uuid, me: Uuid) -> ApiResult<Option<String>> {
    Ok(
        sqlx::query_scalar(
            "SELECT role FROM group_members WHERE group_id = $1 AND account_id = $2",
        )
        .bind(group)
        .bind(me)
        .fetch_optional(&mut **tx)
        .await?,
    )
}

/// Not a member: a uniform 404, so non-members learn nothing about the group.
async fn require_member(tx: &mut Tx, group: Uuid, me: Uuid) -> ApiResult<String> {
    role_of(tx, group, me).await?.ok_or(ApiError::NotFound)
}

async fn require_admin(tx: &mut Tx, group: Uuid, me: Uuid) -> ApiResult<()> {
    match require_member(tx, group, me).await?.as_str() {
        "admin" => Ok(()),
        _ => Err(ApiError::Forbidden("admin_only")),
    }
}

async fn account_by_name(tx: &mut Tx, raw: &str) -> ApiResult<Option<Uuid>> {
    let Ok(name) = username::validate(raw) else {
        return Ok(None);
    };
    db::elevate(tx).await?;
    Ok(
        sqlx::query_scalar("SELECT id FROM accounts WHERE username = $1")
            .bind(name)
            .fetch_optional(&mut **tx)
            .await?,
    )
}

async fn member_accounts(tx: &mut Tx, group: Uuid) -> ApiResult<Vec<Uuid>> {
    Ok(
        sqlx::query_scalar("SELECT account_id FROM group_members WHERE group_id = $1")
            .bind(group)
            .fetch_all(&mut **tx)
            .await?,
    )
}

/// Devices that receive the group's messages right now (elevated).
async fn delivery_targets(tx: &mut Tx, group: Uuid) -> ApiResult<Vec<(Uuid, Uuid)>> {
    Ok(sqlx::query_as(
        "SELECT gd.account_id, gd.device_id FROM group_devices gd
           JOIN group_members gm ON gm.group_id = gd.group_id AND gm.account_id = gd.account_id
           JOIN devices d ON d.id = gd.device_id AND d.revoked_at IS NULL
          WHERE gd.group_id = $1",
    )
    .bind(group)
    .fetch_all(&mut **tx)
    .await?)
}

/// This device may post to the group: it is a leaf, its account is on the roster.
async fn require_leaf(tx: &mut Tx, group: Uuid, me: &Authed) -> ApiResult<()> {
    require_member(tx, group, me.account).await?;
    let leaf: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM group_devices WHERE group_id = $1 AND device_id = $2)",
    )
    .bind(group)
    .bind(me.device)
    .fetch_one(&mut **tx)
    .await?;
    if leaf {
        Ok(())
    } else {
        Err(ApiError::Conflict("not_in_group_yet"))
    }
}

struct Queued {
    id: Uuid,
    sent: OffsetDateTime,
    expires: OffsetDateTime,
}

async fn queue(
    tx: &mut Tx,
    group: Uuid,
    kind: &str,
    epoch: i64,
    body: &[u8],
    ttl: i64,
    to: &[Uuid],
) -> ApiResult<Queued> {
    let id = Uuid::new_v4();
    let (sent, expires): (OffsetDateTime, OffsetDateTime) = sqlx::query_as(
        "INSERT INTO group_messages (id, group_id, kind, epoch, body, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
         RETURNING created_at, expires_at",
    )
    .bind(id)
    .bind(group)
    .bind(kind)
    .bind(epoch)
    .bind(body)
    .bind(ttl as f64)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("INSERT INTO group_deliveries (message_id, device_id, group_id) SELECT $1, unnest($2::uuid[]), $3")
        .bind(id)
        .bind(to)
        .bind(group)
        .execute(&mut **tx)
        .await?;
    Ok(Queued { id, sent, expires })
}

fn message_frame(q: &Queued, group: Uuid, kind: &str, epoch: i64, body: &[u8]) -> String {
    json!({ "type": "group", "id": q.id, "group": group, "kind": kind, "epoch": epoch, "body": b64(body),
            "sent_at": ms(q.sent), "expires_at": ms(q.expires) })
    .to_string()
}

fn push_frames(st: &Shared, targets: &[(Uuid, Uuid)], frame: &str, wake: bool) {
    let mut by_account: std::collections::BTreeMap<Uuid, Vec<Uuid>> = Default::default();
    for (a, d) in targets {
        by_account.entry(*a).or_default().push(*d);
    }
    for (a, devices) in by_account {
        st.hub.send_devices(a, &devices, frame);
        if wake {
            crate::push::wake(st, a, &devices);
        }
    }
}

fn notify(st: &Shared, accounts: &[Uuid], group: Uuid) {
    let f = frame_event(group);
    for a in accounts {
        st.hub.send(*a, &f);
    }
}

/// Take someone off the roster: their queued group messages go too, and if the last
/// admin left, the longest-standing member becomes admin. An empty group is deleted.
async fn drop_member(tx: &mut Tx, group: Uuid, account: Uuid) -> ApiResult<bool> {
    db::elevate(tx).await?;
    let gone = sqlx::query("DELETE FROM group_members WHERE group_id = $1 AND account_id = $2")
        .bind(group)
        .bind(account)
        .execute(&mut **tx)
        .await?
        .rows_affected()
        > 0;
    sqlx::query(
        "DELETE FROM group_deliveries WHERE group_id = $1
            AND device_id IN (SELECT id FROM devices WHERE account_id = $2)",
    )
    .bind(group)
    .bind(account)
    .execute(&mut **tx)
    .await?;
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM group_members WHERE group_id = $1")
        .bind(group)
        .fetch_one(&mut **tx)
        .await?;
    if left == 0 {
        sqlx::query("DELETE FROM groups WHERE id = $1")
            .bind(group)
            .execute(&mut **tx)
            .await?;
        return Ok(gone);
    }
    sqlx::query(
        "UPDATE group_members SET role = 'admin'
          WHERE group_id = $1 AND NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = $1 AND role = 'admin')
            AND account_id = (SELECT account_id FROM group_members WHERE group_id = $1 ORDER BY joined_at, account_id LIMIT 1)",
    )
    .bind(group)
    .execute(&mut **tx)
    .await?;
    Ok(gone)
}

/// Put someone on the roster (invite accepted, link used, request approved).
async fn add_member(tx: &mut Tx, group: Uuid, account: Uuid) -> ApiResult<()> {
    db::elevate(tx).await?;
    let (count, theirs): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM group_members WHERE group_id = $1),
                (SELECT count(*) FROM group_members WHERE account_id = $2)",
    )
    .bind(group)
    .bind(account)
    .fetch_one(&mut **tx)
    .await?;
    if count >= MAX_MEMBERS {
        return Err(ApiError::Conflict("group_full"));
    }
    if theirs >= MAX_GROUPS {
        return Err(ApiError::Conflict("too_many_groups"));
    }
    sqlx::query(
        "INSERT INTO group_members (group_id, account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    )
    .bind(group)
    .bind(account)
    .execute(&mut **tx)
    .await?;
    sqlx::query("DELETE FROM group_invites WHERE group_id = $1 AND invitee = $2")
        .bind(group)
        .bind(account)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM group_requests WHERE group_id = $1 AND account_id = $2")
        .bind(group)
        .bind(account)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn group_blocked(tx: &mut Tx, account: Uuid, group: Uuid) -> ApiResult<bool> {
    db::elevate(tx).await?;
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM group_blocks WHERE account_id = $1 AND group_id = $2)",
    )
    .bind(account)
    .bind(group)
    .fetch_one(&mut **tx)
    .await?)
}

// ---------------------------------------------------------------- key packages

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeyPackagesReq {
    #[serde(default)]
    packages: Vec<String>,
    last_resort: Option<String>,
}

pub async fn put_key_packages(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<KeyPackagesReq>,
) -> ApiResult<Json<Value>> {
    st.limiter.hit(&format!("mlskp:{}", me.device), 30, HOUR)?;
    if req.packages.len() > MAX_ONE_TIME_PACKAGES as usize
        || (req.packages.is_empty() && req.last_resort.is_none())
    {
        return Err(ApiError::BadRequest("bad_packages"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let expected = format!(
        "sky:{}:{}",
        my_username(&mut tx, me.account).await?,
        me.device
    );
    let pinned: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT mls_signature_key FROM devices WHERE id = $1")
            .bind(me.device)
            .fetch_one(&mut *tx)
            .await?;
    let mut sig: Option<Vec<u8>> = pinned.clone();
    let mut check = |raw: &str| -> ApiResult<Vec<u8>> {
        let bytes = unb64(raw)
            .filter(|b| (64..=4096).contains(&b.len()))
            .ok_or(ApiError::BadRequest("bad_packages"))?;
        let (who, key) =
            sky_mls::inspect_key_package(&bytes).ok_or(ApiError::BadRequest("bad_packages"))?;
        if who != expected {
            return Err(ApiError::BadRequest("wrong_identity"));
        }
        match &sig {
            Some(s) if *s != key => return Err(ApiError::Conflict("signature_key_changed")),
            None => sig = Some(key),
            _ => {}
        }
        Ok(bytes)
    };
    let one_time: Vec<Vec<u8>> = req
        .packages
        .iter()
        .map(|p| check(p))
        .collect::<ApiResult<_>>()?;
    let last = req.last_resort.as_deref().map(&mut check).transpose()?;
    let newly_pinned = pinned.is_none();
    if newly_pinned {
        sqlx::query("UPDATE devices SET mls_signature_key = $2 WHERE id = $1")
            .bind(me.device)
            .bind(&sig)
            .execute(&mut *tx)
            .await?;
    }
    let have: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM mls_key_packages WHERE device_id = $1 AND NOT last_resort",
    )
    .bind(me.device)
    .fetch_one(&mut *tx)
    .await?;
    let room = (MAX_ONE_TIME_PACKAGES - have).max(0) as usize;
    for p in one_time.iter().take(room) {
        sqlx::query("INSERT INTO mls_key_packages (id, device_id, account_id, data) VALUES ($1, $2, $3, $4)")
            .bind(Uuid::new_v4())
            .bind(me.device)
            .bind(me.account)
            .bind(p)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(p) = last {
        sqlx::query("DELETE FROM mls_key_packages WHERE device_id = $1 AND last_resort")
            .bind(me.device)
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO mls_key_packages (id, device_id, account_id, data, last_resort) VALUES ($1, $2, $3, $4, true)")
            .bind(Uuid::new_v4())
            .bind(me.device)
            .bind(me.account)
            .bind(p)
            .execute(&mut *tx)
            .await?;
    }
    if newly_pinned {
        // The new device's MLS key goes into the public log (ADR-030).
        crate::kt::enqueue_devices(&mut tx, me.account).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "stored": one_time.len().min(room) })))
}

pub async fn key_package_count(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let (n, last): (i64, bool) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE NOT last_resort), coalesce(bool_or(last_resort), false)
           FROM mls_key_packages WHERE device_id = $1",
    )
    .bind(me.device)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "one_time": n, "last_resort": last })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClaimReq {
    devices: Vec<Uuid>,
}

/// Key packages for devices that are entitled to the group but not in its tree yet.
/// Admins may claim for anyone on the roster; members only for their own devices.
pub async fn claim_key_packages(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
    Json(req): Json<ClaimReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("mlsclaim:{}", me.account), 60, HOUR)?;
    if req.devices.is_empty() || req.devices.len() > 100 {
        return Err(ApiError::BadRequest("bad_devices"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let admin = require_member(&mut tx, group, me.account).await? == "admin";
    db::elevate(&mut tx).await?;
    let eligible: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
        "SELECT d.id, d.account_id, a.username FROM devices d
           JOIN accounts a ON a.id = d.account_id
           JOIN group_members gm ON gm.group_id = $1 AND gm.account_id = d.account_id
          WHERE d.id = ANY($2) AND d.revoked_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM group_devices gd WHERE gd.group_id = $1 AND gd.device_id = d.id)
            AND ($3 OR d.account_id = $4)",
    )
    .bind(group)
    .bind(&req.devices)
    .bind(admin)
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    let mut out = Vec::new();
    for (device, _, name) in eligible {
        let pkg: Option<(Uuid, Vec<u8>, bool)> = sqlx::query_as(
            "SELECT id, data, last_resort FROM mls_key_packages WHERE device_id = $1
              ORDER BY last_resort, created_at LIMIT 1 FOR UPDATE SKIP LOCKED",
        )
        .bind(device)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some((id, data, last)) = pkg {
            if !last {
                sqlx::query("DELETE FROM mls_key_packages WHERE id = $1")
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
            out.push(json!({ "device": device, "username": name, "package": b64(&data) }));
        }
    }
    tx.commit().await?;
    Ok(Json(json!({ "packages": out })))
}

// ---------------------------------------------------------------- settings

pub async fn get_settings(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let v: bool =
        sqlx::query_scalar("SELECT group_invites_from_strangers FROM accounts WHERE id = $1")
            .bind(me.account)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Json(json!({ "from_strangers": v })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsReq {
    from_strangers: bool,
}

pub async fn put_settings(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<SettingsReq>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query("UPDATE accounts SET group_invites_from_strangers = $2 WHERE id = $1")
        .bind(me.account)
        .bind(req.from_strangers)
        .execute(&mut *tx)
        .await?;
    if !req.from_strangers {
        // Pending invites from people I'm not connected with go too.
        sqlx::query(
            "DELETE FROM group_invites i WHERE i.invitee = $1
                AND NOT EXISTS (SELECT 1 FROM connections c WHERE c.owner = $1 AND c.peer = i.inviter)",
        )
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "from_strangers": req.from_strangers })))
}

// ---------------------------------------------------------------- groups

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateReq {
    id: Uuid,
    #[serde(default = "default_timer")]
    timer_s: Option<i32>,
    #[serde(default)]
    approval: bool,
}

fn default_timer() -> Option<i32> {
    Some(86_400)
}

fn check_timer(t: Option<i32>) -> ApiResult<()> {
    match t {
        Some(s) if !(5..=TTL_MAX as i32).contains(&s) => Err(ApiError::BadRequest("bad_timer")),
        _ => Ok(()),
    }
}

/// Make a group. The creator is its admin and the creating device its first MLS leaf
/// (epoch 0, as the app's MLS core made it).
pub async fn create(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<CreateReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("gcreate:{}", me.account), 10, HOUR)?;
    st.limiter
        .hit(&format!("gcreate-day:{}", me.account), 30, DAY)?;
    check_timer(req.timer_s)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    db::elevate(&mut tx).await?;
    let mine: i64 = sqlx::query_scalar("SELECT count(*) FROM group_members WHERE account_id = $1")
        .bind(me.account)
        .fetch_one(&mut *tx)
        .await?;
    if mine >= MAX_GROUPS {
        return Err(ApiError::Conflict("too_many_groups"));
    }
    let made = sqlx::query(
        "INSERT INTO groups (id, timer_s, approval) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    )
    .bind(req.id)
    .bind(req.timer_s)
    .bind(req.approval)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if made == 0 {
        return Err(ApiError::Conflict("group_exists"));
    }
    sqlx::query("INSERT INTO group_members (group_id, account_id, role) VALUES ($1, $2, 'admin')")
        .bind(req.id)
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO group_devices (group_id, device_id, account_id) VALUES ($1, $2, $3)")
        .bind(req.id)
        .bind(me.device)
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "id": req.id, "epoch": 0, "role": "admin" })))
}

/// My groups, invites waiting for me, and my join requests waiting for approval.
pub async fn list(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    // Not elevated: members read their groups under RLS (migration 0013).
    let mut tx = db::begin_as(&st.db, me.account).await?;
    type G = (Uuid, String, i64, Option<i32>, bool, i64);
    let groups: Vec<G> = sqlx::query_as(
        "SELECT g.id, gm.role, g.epoch, g.timer_s, g.approval,
                (SELECT count(*) FROM group_members x WHERE x.group_id = g.id)
           FROM group_members gm JOIN groups g ON g.id = gm.group_id
          WHERE gm.account_id = $1 ORDER BY gm.joined_at",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    let invites: Vec<(Uuid, Uuid, String, OffsetDateTime)> = sqlx::query_as(
        "SELECT i.id, i.group_id, a.username, i.expires_at FROM group_invites i JOIN accounts a ON a.id = i.inviter
          WHERE i.invitee = $1 AND i.expires_at > now() ORDER BY i.created_at",
    )
    .bind(me.account)
    .fetch_all(&mut *tx)
    .await?;
    let requests: Vec<Uuid> =
        sqlx::query_scalar("SELECT group_id FROM group_requests WHERE account_id = $1")
            .bind(me.account)
            .fetch_all(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "groups": groups.iter().map(|(id, role, epoch, timer, approval, n)| json!({
            "id": id, "role": role, "epoch": epoch, "timer_s": timer, "approval": approval, "members": n,
        })).collect::<Vec<_>>(),
        "invites": invites.iter().map(|(id, g, from, exp)| json!({ "id": id, "group": g, "from": from, "expires_at": ms(*exp) })).collect::<Vec<_>>(),
        "requests": requests,
    })))
}

/// The roster: members with roles and their devices (so clients can reconcile the MLS
/// tree), settings, and for admins the pending requests, invites and links.
pub async fn get(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let role = require_member(&mut tx, group, me.account).await?;
    // Not elevated: the roster comes through member-read RLS and sky_group_devices().
    let (epoch, timer, approval): (i64, Option<i32>, bool) =
        sqlx::query_as("SELECT epoch, timer_s, approval FROM groups WHERE id = $1")
            .bind(group)
            .fetch_one(&mut *tx)
            .await?;
    let members: Vec<(Uuid, String, String, OffsetDateTime)> = sqlx::query_as(
        "SELECT a.id, a.username, gm.role, gm.joined_at FROM group_members gm JOIN accounts a ON a.id = gm.account_id
          WHERE gm.group_id = $1 ORDER BY gm.joined_at, a.username",
    )
    .bind(group)
    .fetch_all(&mut *tx)
    .await?;
    // Live devices of members, and whether each is a leaf of the MLS tree.
    let devices: Vec<(Uuid, Uuid, bool, bool)> = sqlx::query_as(
        "SELECT account_id, device_id, in_group, has_key_packages FROM sky_group_devices($1)
          WHERE member AND NOT revoked ORDER BY created_at",
    )
    .bind(group)
    .fetch_all(&mut *tx)
    .await?;
    // Leaves that should no longer be there (left, removed or revoked): to be removed.
    let stale: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT d.device_id, a.username FROM sky_group_devices($1) d JOIN accounts a ON a.id = d.account_id
          WHERE (d.in_group AND (d.revoked OR NOT d.member)) OR d.rejoining",
    )
    .bind(group)
    .fetch_all(&mut *tx)
    .await?;
    let mut out = json!({
        "id": group, "role": role, "epoch": epoch, "timer_s": timer, "approval": approval,
        "members": members.iter().map(|(id, name, r, at)| json!({
            "username": name, "role": r, "joined_at": ms(*at),
            "devices": devices.iter().filter(|d| d.0 == *id).map(|d| json!({ "id": d.1, "in_group": d.2, "has_key_packages": d.3 })).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "stale": stale.iter().map(|(d, name)| json!({ "device": d, "username": name })).collect::<Vec<_>>(),
    });
    if role == "admin" {
        let requests: Vec<(String, OffsetDateTime)> = sqlx::query_as(
            "SELECT a.username, r.created_at FROM group_requests r JOIN accounts a ON a.id = r.account_id
              WHERE r.group_id = $1 ORDER BY r.created_at",
        )
        .bind(group)
        .fetch_all(&mut *tx)
        .await?;
        let invites: Vec<String> = sqlx::query_scalar(
            "SELECT a.username FROM group_invites i JOIN accounts a ON a.id = i.invitee
              WHERE i.group_id = $1 AND i.expires_at > now() ORDER BY i.created_at",
        )
        .bind(group)
        .fetch_all(&mut *tx)
        .await?;
        type LinkRow = (Uuid, OffsetDateTime, i32, Option<i32>, Option<String>);
        let links: Vec<LinkRow> = sqlx::query_as(
            "SELECT id, expires_at, uses, max_uses, auth FROM group_links WHERE group_id = $1 AND expires_at > now() ORDER BY created_at",
        )
        .bind(group)
        .fetch_all(&mut *tx)
        .await?;
        out["requests"] = json!(
            requests
                .iter()
                .map(|(n, at)| json!({ "username": n, "at": ms(*at) }))
                .collect::<Vec<_>>()
        );
        out["invites"] = json!(invites);
        // Signed approvals (ADR-031), for members not yet in the MLS tree to be checked.
        let auths: Vec<(String, String)> = sqlx::query_as(
            "SELECT a.username, x.auth FROM group_auths x JOIN accounts a ON a.id = x.account_id
              WHERE x.group_id = $1 ORDER BY x.id",
        )
        .bind(group)
        .fetch_all(&mut *tx)
        .await?;
        if let Some(list) = out["members"].as_array_mut() {
            for m in list {
                let name = m["username"].as_str().unwrap_or_default().to_owned();
                m["auths"] = json!(
                    auths
                        .iter()
                        .filter(|(n, _)| *n == name)
                        .map(|(_, a)| a)
                        .collect::<Vec<_>>()
                );
            }
        }
        out["links"] =
            json!(links.iter().map(|(id, exp, uses, max, auth)| json!({ "id": id, "expires_at": ms(*exp), "uses": uses, "max_uses": max, "auth": auth })).collect::<Vec<_>>());
    }
    tx.commit().await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PatchReq {
    approval: Option<bool>,
    /// `null` turns the timer off; absent leaves it.
    #[serde(default, deserialize_with = "present")]
    timer_s: Option<Option<i32>>,
}

/// A field that was sent (even as null) becomes Some.
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<i32>>, D::Error> {
    Option::<i32>::deserialize(d).map(Some)
}

pub async fn patch(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
    Json(req): Json<PatchReq>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_admin(&mut tx, group, me.account).await?;
    db::elevate(&mut tx).await?;
    if let Some(a) = req.approval {
        sqlx::query("UPDATE groups SET approval = $2 WHERE id = $1")
            .bind(group)
            .bind(a)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(t) = req.timer_s {
        check_timer(t)?;
        sqlx::query("UPDATE groups SET timer_s = $2 WHERE id = $1")
            .bind(group)
            .bind(t)
            .execute(&mut *tx)
            .await?;
    }
    let members = member_accounts(&mut tx, group).await?;
    tx.commit().await?;
    notify(&st, &members, group);
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- invites

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InviteReq {
    usernames: Vec<String>,
}

/// Invite people. Each invite exists only if the invitee allows it (connections always;
/// strangers only with their setting on; never across a block or a group block). The
/// answer is the same either way, so it doesn't reveal anyone's settings or blocks.
pub async fn invite(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
    Json(req): Json<InviteReq>,
) -> ApiResult<Json<Value>> {
    if req.usernames.is_empty() || req.usernames.len() > 50 {
        return Err(ApiError::BadRequest("bad_usernames"));
    }
    st.limiter
        .hit(&format!("ginvite:{}", me.account), 60, HOUR)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_admin(&mut tx, group, me.account).await?;
    let mut reached = Vec::new();
    for raw in &req.usernames {
        let Some(peer) = account_by_name(&mut tx, raw).await? else {
            continue;
        };
        if peer == me.account {
            continue;
        }
        let blocked = db::blocked_between(&mut tx, me.account, peer).await?;
        db::elevate(&mut tx).await?;
        let (member, connected, strangers_ok): (bool, bool, bool) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM group_members WHERE group_id = $1 AND account_id = $2),
                    EXISTS (SELECT 1 FROM connections WHERE owner = $2 AND peer = $3),
                    (SELECT group_invites_from_strangers FROM accounts WHERE id = $2)",
        )
        .bind(group)
        .bind(peer)
        .bind(me.account)
        .fetch_one(&mut *tx)
        .await?;
        if blocked
            || member
            || !(connected || strangers_ok)
            || group_blocked(&mut tx, peer, group).await?
        {
            continue;
        }
        db::elevate(&mut tx).await?;
        sqlx::query(
            "INSERT INTO group_invites (id, group_id, invitee, inviter, expires_at)
             VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))
             ON CONFLICT (group_id, invitee) DO UPDATE SET inviter = EXCLUDED.inviter, expires_at = EXCLUDED.expires_at",
        )
        .bind(Uuid::new_v4())
        .bind(group)
        .bind(peer)
        .bind(me.account)
        .bind(INVITE_DAYS as i32)
        .execute(&mut *tx)
        .await?;
        reached.push(peer);
    }
    tx.commit().await?;
    for p in reached {
        st.hub
            .send(p, &json!({ "type": "group_invite" }).to_string());
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn revoke_invite(
    State(st): State<Shared>,
    me: Authed,
    Path((group, name)): Path<(Uuid, String)>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_admin(&mut tx, group, me.account).await?;
    if let Some(peer) = account_by_name(&mut tx, &name).await? {
        db::elevate(&mut tx).await?;
        sqlx::query("DELETE FROM group_invites WHERE group_id = $1 AND invitee = $2")
            .bind(group)
            .bind(peer)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn accept_invite(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let group: Uuid = sqlx::query_scalar(
        "SELECT group_id FROM group_invites WHERE id = $1 AND invitee = $2 AND expires_at > now()",
    )
    .bind(id)
    .bind(me.account)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    add_member(&mut tx, group, me.account).await?;
    let members = member_accounts(&mut tx, group).await?;
    tx.commit().await?;
    notify(&st, &members, group);
    Ok(Json(json!({ "group": group })))
}

pub async fn decline_invite(
    State(st): State<Shared>,
    me: Authed,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    sqlx::query("DELETE FROM group_invites WHERE id = $1 AND invitee = $2")
        .bind(id)
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- links

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkReq {
    ttl_s: i64,
    max_uses: Option<i32>,
    /// Group name/picture encrypted by the app with a key that only travels in the
    /// link's fragment; the server can't read it.
    preview: Option<String>,
    /// The link's public key, signed by the creating admin's device (ADR-031). Opaque
    /// here: admins' phones check it.
    auth: Option<String>,
}

pub async fn create_link(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
    Json(req): Json<LinkReq>,
) -> ApiResult<Json<Value>> {
    st.limiter.hit(&format!("glink:{}", me.account), 20, HOUR)?;
    if !(60..=LINK_MAX_SECS).contains(&req.ttl_s) {
        return Err(ApiError::BadRequest("bad_ttl"));
    }
    if req.max_uses.is_some_and(|m| !(1..=1000).contains(&m)) {
        return Err(ApiError::BadRequest("bad_max_uses"));
    }
    let preview = req
        .preview
        .as_deref()
        .map(|p| {
            unb64(p)
                .filter(|b| !b.is_empty() && b.len() <= PREVIEW_MAX)
                .ok_or(ApiError::BadRequest("bad_preview"))
        })
        .transpose()?;
    let auth = req.auth.as_deref().map(check_auth).transpose()?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_admin(&mut tx, group, me.account).await?;
    db::elevate(&mut tx).await?;
    let live: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM group_links WHERE group_id = $1 AND expires_at > now()",
    )
    .bind(group)
    .fetch_one(&mut *tx)
    .await?;
    if live >= 20 {
        return Err(ApiError::Conflict("too_many_links"));
    }
    let token: [u8; 24] = random_bytes();
    let id = Uuid::new_v4();
    let exp: OffsetDateTime = sqlx::query_scalar(
        "INSERT INTO group_links (id, group_id, creator, token_hash, preview, max_uses, expires_at, auth)
         VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7), $8) RETURNING expires_at",
    )
    .bind(id)
    .bind(group)
    .bind(me.account)
    .bind(sha256(&[b"sky-group-link", &token]).as_slice())
    .bind(preview)
    .bind(req.max_uses)
    .bind(req.ttl_s as f64)
    .bind(auth)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "id": id, "token": b64(&token), "expires_at": ms(exp) }),
    ))
}

pub async fn revoke_link(
    State(st): State<Shared>,
    me: Authed,
    Path((group, link)): Path<(Uuid, Uuid)>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_admin(&mut tx, group, me.account).await?;
    db::elevate(&mut tx).await?;
    sqlx::query("DELETE FROM group_links WHERE id = $1 AND group_id = $2")
        .bind(link)
        .bind(group)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TokenReq {
    token: String,
    /// On join: the joiner's proof that they hold the link (ADR-031). Opaque here.
    #[serde(default)]
    proof: Option<String>,
}

/// A signed approval is opaque to the server: printable, bounded.
fn check_auth(a: &str) -> ApiResult<&str> {
    if a.is_empty() || a.len() > AUTH_MAX || !a.bytes().all(|b| (0x20..0x7f).contains(&b)) {
        return Err(ApiError::BadRequest("bad_auth"));
    }
    Ok(a)
}

const AUTH_MAX: usize = 2048;
/// Approvals kept per person per group (the newest).
const AUTHS_KEPT: i64 = 4;

async fn store_auth(tx: &mut Tx, group: Uuid, account: Uuid, auth: &str) -> ApiResult<()> {
    db::elevate(tx).await?;
    sqlx::query("INSERT INTO group_auths (group_id, account_id, auth) VALUES ($1, $2, $3)")
        .bind(group)
        .bind(account)
        .bind(auth)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "DELETE FROM group_auths WHERE group_id = $1 AND account_id = $2 AND id NOT IN
           (SELECT id FROM group_auths WHERE group_id = $1 AND account_id = $2 ORDER BY id DESC LIMIT $3)",
    )
    .bind(group)
    .bind(account)
    .bind(AUTHS_KEPT)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuthReq {
    username: String,
    auth: String,
}

/// An admin's signed approval for someone to be in the group (ADR-031): an invite or
/// an approved request. Other admins' phones check it before adding the person.
pub async fn put_auth(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
    Json(req): Json<AuthReq>,
) -> ApiResult<Json<Value>> {
    let auth = check_auth(&req.auth)?;
    st.limiter
        .hit(&format!("gauth:{}", me.account), 120, HOUR)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_admin(&mut tx, group, me.account).await?;
    let peer = account_by_name(&mut tx, &req.username)
        .await?
        .ok_or(ApiError::NotFound)?;
    store_auth(&mut tx, group, peer, auth).await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

struct LinkRow {
    id: Uuid,
    group: Uuid,
    creator: Uuid,
    preview: Option<Vec<u8>>,
    approval: bool,
    auth: Option<String>,
}

/// A live, unexhausted link the caller may use. Expired, used up, revoked, blocked:
/// all the same 404.
async fn usable_link(tx: &mut Tx, me: Uuid, token: &str) -> ApiResult<LinkRow> {
    let raw = unb64(token)
        .filter(|t| t.len() == 24)
        .ok_or(ApiError::NotFound)?;
    db::elevate(tx).await?;
    type Row = (Uuid, Uuid, Uuid, Option<Vec<u8>>, bool, Option<String>);
    let row: Option<Row> = sqlx::query_as(
        "SELECT l.id, l.group_id, l.creator, l.preview, g.approval, l.auth FROM group_links l JOIN groups g ON g.id = l.group_id
          WHERE l.token_hash = $1 AND l.expires_at > now() AND (l.max_uses IS NULL OR l.uses < l.max_uses)",
    )
    .bind(sha256(&[b"sky-group-link", &raw]).as_slice())
    .fetch_optional(&mut **tx)
    .await?;
    let (id, group, creator, preview, approval, auth) = row.ok_or(ApiError::NotFound)?;
    if db::blocked_between(tx, me, creator).await? || group_blocked(tx, me, group).await? {
        return Err(ApiError::NotFound);
    }
    Ok(LinkRow {
        id,
        group,
        creator,
        preview,
        approval,
        auth,
    })
}

pub async fn resolve_link(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<TokenReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("glinkres:{}", me.account), 60, HOUR)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let l = usable_link(&mut tx, me.account, &req.token).await?;
    db::elevate(&mut tx).await?;
    let (from, members, member): (String, i64, bool) = sqlx::query_as(
        "SELECT (SELECT username FROM accounts WHERE id = $2),
                (SELECT count(*) FROM group_members WHERE group_id = $1),
                EXISTS (SELECT 1 FROM group_members WHERE group_id = $1 AND account_id = $3)",
    )
    .bind(l.group)
    .bind(l.creator)
    .bind(me.account)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "from": from, "members": members, "approval": l.approval, "already_member": member,
        "preview": l.preview.as_deref().map(b64),
        "auth": l.auth,
    })))
}

pub async fn join_link(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<TokenReq>,
) -> ApiResult<Json<Value>> {
    st.limiter.hit(&format!("gjoin:{}", me.account), 20, HOUR)?;
    let proof = req.proof.as_deref().map(check_auth).transpose()?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let l = usable_link(&mut tx, me.account, &req.token).await?;
    db::elevate(&mut tx).await?;
    if role_of(&mut tx, l.group, me.account).await?.is_some() {
        tx.commit().await?;
        return Ok(Json(json!({ "status": "joined", "group": l.group })));
    }
    sqlx::query("UPDATE group_links SET uses = uses + 1 WHERE id = $1")
        .bind(l.id)
        .execute(&mut *tx)
        .await?;
    if let Some(p) = proof {
        store_auth(&mut tx, l.group, me.account, p).await?;
    }
    if l.approval {
        sqlx::query("INSERT INTO group_requests (group_id, account_id, link_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
            .bind(l.group)
            .bind(me.account)
            .bind(l.id)
            .execute(&mut *tx)
            .await?;
        let admins: Vec<Uuid> = sqlx::query_scalar(
            "SELECT account_id FROM group_members WHERE group_id = $1 AND role = 'admin'",
        )
        .bind(l.group)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        notify(&st, &admins, l.group);
        return Ok(Json(json!({ "status": "requested" })));
    }
    add_member(&mut tx, l.group, me.account).await?;
    let members = member_accounts(&mut tx, l.group).await?;
    tx.commit().await?;
    notify(&st, &members, l.group);
    Ok(Json(json!({ "status": "joined", "group": l.group })))
}

pub async fn approve_request(
    State(st): State<Shared>,
    me: Authed,
    Path((group, name)): Path<(Uuid, String)>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_admin(&mut tx, group, me.account).await?;
    let peer = account_by_name(&mut tx, &name)
        .await?
        .ok_or(ApiError::NotFound)?;
    db::elevate(&mut tx).await?;
    let asked: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM group_requests WHERE group_id = $1 AND account_id = $2)",
    )
    .bind(group)
    .bind(peer)
    .fetch_one(&mut *tx)
    .await?;
    if !asked {
        return Err(ApiError::NotFound);
    }
    add_member(&mut tx, group, peer).await?;
    let members = member_accounts(&mut tx, group).await?;
    tx.commit().await?;
    notify(&st, &members, group);
    Ok(Json(json!({ "ok": true })))
}

pub async fn deny_request(
    State(st): State<Shared>,
    me: Authed,
    Path((group, name)): Path<(Uuid, String)>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_admin(&mut tx, group, me.account).await?;
    if let Some(peer) = account_by_name(&mut tx, &name).await? {
        db::elevate(&mut tx).await?;
        sqlx::query("DELETE FROM group_requests WHERE group_id = $1 AND account_id = $2")
            .bind(group)
            .bind(peer)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- membership

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RoleReq {
    role: String,
}

pub async fn set_role(
    State(st): State<Shared>,
    me: Authed,
    Path((group, name)): Path<(Uuid, String)>,
    Json(req): Json<RoleReq>,
) -> ApiResult<Json<Value>> {
    if !matches!(req.role.as_str(), "admin" | "member") {
        return Err(ApiError::BadRequest("bad_role"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_admin(&mut tx, group, me.account).await?;
    let peer = account_by_name(&mut tx, &name)
        .await?
        .ok_or(ApiError::NotFound)?;
    db::elevate(&mut tx).await?;
    if req.role == "member" {
        let admins: i64 = sqlx::query_scalar("SELECT count(*) FROM group_members WHERE group_id = $1 AND role = 'admin' AND account_id <> $2")
            .bind(group)
            .bind(peer)
            .fetch_one(&mut *tx)
            .await?;
        if admins == 0 {
            return Err(ApiError::Conflict("last_admin"));
        }
    }
    let n =
        sqlx::query("UPDATE group_members SET role = $3 WHERE group_id = $1 AND account_id = $2")
            .bind(group)
            .bind(peer)
            .bind(&req.role)
            .execute(&mut *tx)
            .await?
            .rows_affected();
    if n == 0 {
        return Err(ApiError::NotFound);
    }
    let members = member_accounts(&mut tx, group).await?;
    tx.commit().await?;
    notify(&st, &members, group);
    Ok(Json(json!({ "ok": true })))
}

/// An admin removes someone (or anyone removes themselves). Their devices stop
/// receiving at once; members' apps then commit the MLS removal so the group's keys
/// move on without them.
pub async fn remove_member(
    State(st): State<Shared>,
    me: Authed,
    Path((group, name)): Path<(Uuid, String)>,
) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let peer = account_by_name(&mut tx, &name)
        .await?
        .ok_or(ApiError::NotFound)?;
    if peer != me.account {
        require_admin(&mut tx, group, me.account).await?;
    } else {
        require_member(&mut tx, group, me.account).await?;
    }
    let mut members = member_accounts(&mut tx, group).await?;
    if !drop_member(&mut tx, group, peer).await? {
        return Err(ApiError::NotFound);
    }
    tx.commit().await?;
    members.retain(|m| *m != peer);
    notify(&st, &members, group);
    st.hub.send(peer, &frame_event(group));
    Ok(Json(json!({ "ok": true })))
}

pub async fn leave(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    leave_inner(&st, &me, group, false).await
}

/// Leave and never be invited back (block group, spec §28).
pub async fn block_group(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    leave_inner(&st, &me, group, true).await
}

async fn leave_inner(st: &Shared, me: &Authed, group: Uuid, block: bool) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    if block {
        sqlx::query("INSERT INTO group_blocks (account_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
            .bind(me.account)
            .bind(group)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM group_invites WHERE invitee = $1 AND group_id = $2")
            .bind(me.account)
            .bind(group)
            .execute(&mut *tx)
            .await?;
    } else {
        require_member(&mut tx, group, me.account).await?;
    }
    db::elevate(&mut tx).await?;
    sqlx::query("DELETE FROM group_requests WHERE group_id = $1 AND account_id = $2")
        .bind(group)
        .bind(me.account)
        .execute(&mut *tx)
        .await?;
    let mut members = member_accounts(&mut tx, group).await?;
    drop_member(&mut tx, group, me.account).await?;
    tx.commit().await?;
    members.retain(|m| *m != me.account);
    notify(st, &members, group);
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- delivery

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CommitReq {
    epoch: i64,
    commit: String,
    welcome: Option<String>,
    #[serde(default)]
    adds: Vec<Uuid>,
    #[serde(default)]
    removes: Vec<Uuid>,
}

/// Accept one MLS commit for the group's current epoch (first wins).
///
/// The commit is opaque except for its group and epoch, so the declared `adds` and
/// `removes` are checked against the roster: adds must be roster members' live devices
/// not yet in the tree (other people's only by an admin); removes only devices that
/// are no longer entitled (left, removed, revoked). Receiving apps also check the
/// commit's real contents against the roster.
pub async fn commit(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
    Json(req): Json<CommitReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("gcommit:{}", me.device), 120, HOUR)?;
    let body = unb64(&req.commit)
        .filter(|b| !b.is_empty() && b.len() <= MAX_HANDSHAKE)
        .ok_or(ApiError::BadRequest("bad_commit"))?;
    let view = sky_mls::inspect_handshake(&body).ok_or(ApiError::BadRequest("bad_commit"))?;
    if view.group_id != group.as_bytes() || !view.is_commit || view.epoch as i64 != req.epoch {
        return Err(ApiError::BadRequest("bad_commit"));
    }
    let welcome = req
        .welcome
        .as_deref()
        .map(|w| {
            unb64(w)
                .filter(|b| !b.is_empty() && b.len() <= MAX_HANDSHAKE)
                .ok_or(ApiError::BadRequest("bad_welcome"))
        })
        .transpose()?;
    if req.adds.is_empty() != welcome.is_none() || req.adds.len() > 100 || req.removes.len() > 500 {
        return Err(ApiError::BadRequest("bad_commit"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let admin = require_member(&mut tx, group, me.account).await? == "admin";
    require_leaf(&mut tx, group, &me).await?;
    // Elevated from here: a commit changes the roster's tree and fans out to everyone.
    db::elevate(&mut tx).await?;
    let epoch: i64 = sqlx::query_scalar("SELECT epoch FROM groups WHERE id = $1 FOR UPDATE")
        .bind(group)
        .fetch_one(&mut *tx)
        .await?;
    if epoch != req.epoch {
        return Err(ApiError::Conflict("stale_epoch"));
    }
    if !req.adds.is_empty() {
        let ok: Vec<(Uuid, Uuid)> = sqlx::query_as(
            "SELECT d.id, d.account_id FROM devices d
               JOIN group_members gm ON gm.group_id = $1 AND gm.account_id = d.account_id
              WHERE d.id = ANY($2) AND d.revoked_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM group_devices gd WHERE gd.group_id = $1 AND gd.device_id = d.id)",
        )
        .bind(group)
        .bind(&req.adds)
        .fetch_all(&mut *tx)
        .await?;
        let mut uniq = req.adds.clone();
        uniq.sort();
        uniq.dedup();
        if ok.len() != uniq.len()
            || uniq.len() != req.adds.len()
            || (!admin && ok.iter().any(|(_, a)| *a != me.account))
        {
            return Err(ApiError::Forbidden("bad_adds"));
        }
    }
    if !req.removes.is_empty() {
        let stale: i64 = sqlx::query_scalar(
            "SELECT count(DISTINCT gd.device_id) FROM group_devices gd JOIN devices d ON d.id = gd.device_id
              WHERE gd.group_id = $1 AND gd.device_id = ANY($2) AND gd.device_id <> $3
                AND (d.revoked_at IS NOT NULL OR gd.rejoin
                  OR NOT EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = $1 AND gm.account_id = gd.account_id))",
        )
        .bind(group)
        .bind(&req.removes)
        .bind(me.device)
        .fetch_one(&mut *tx)
        .await?;
        if stale as usize != req.removes.len() {
            return Err(ApiError::Forbidden("bad_removes"));
        }
    }
    // The commit goes to the current members' devices (not the committer); the welcome
    // only to the added ones. Handshakes live up to 7 days whatever the group timer.
    let targets: Vec<(Uuid, Uuid)> = delivery_targets(&mut tx, group)
        .await?
        .into_iter()
        .filter(|(_, d)| *d != me.device)
        .collect();
    let to: Vec<Uuid> = targets.iter().map(|(_, d)| *d).collect();
    let q = queue(&mut tx, group, "commit", epoch, &body, TTL_MAX, &to).await?;
    sqlx::query("DELETE FROM group_devices WHERE group_id = $1 AND device_id = ANY($2)")
        .bind(group)
        .bind(&req.removes)
        .execute(&mut *tx)
        .await?;
    let mut welcomed: Vec<(Uuid, Uuid)> = Vec::new();
    let mut wq = None;
    if let Some(w) = &welcome {
        sqlx::query(
            "INSERT INTO group_devices (group_id, device_id, account_id) SELECT $1, d.id, d.account_id FROM devices d WHERE d.id = ANY($2)",
        )
        .bind(group)
        .bind(&req.adds)
        .execute(&mut *tx)
        .await?;
        welcomed = sqlx::query_as("SELECT account_id, id FROM devices WHERE id = ANY($1)")
            .bind(&req.adds)
            .fetch_all(&mut *tx)
            .await?;
        wq = Some(queue(&mut tx, group, "welcome", epoch + 1, w, TTL_MAX, &req.adds).await?);
    }
    sqlx::query("UPDATE groups SET epoch = epoch + 1 WHERE id = $1")
        .bind(group)
        .execute(&mut *tx)
        .await?;
    let members = member_accounts(&mut tx, group).await?;
    tx.commit().await?;
    push_frames(
        &st,
        &targets,
        &message_frame(&q, group, "commit", epoch, &body),
        false,
    );
    if let (Some(wq), Some(w)) = (wq, &welcome) {
        push_frames(
            &st,
            &welcomed,
            &message_frame(&wq, group, "welcome", epoch + 1, w),
            true,
        );
    }
    notify(&st, &members, group);
    Ok(Json(json!({ "epoch": epoch + 1, "id": q.id })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MessageReq {
    body: String,
    #[serde(default = "yes")]
    urgent: bool,
}

fn yes() -> bool {
    true
}

/// An MLS application message for the current epoch, to every other leaf.
pub async fn post_message(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
    Json(req): Json<MessageReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("gsend:{}", me.account), 120, MINUTE)?;
    let body = unb64(&req.body)
        .filter(|b| !b.is_empty() && b.len() <= MAX_APP_MESSAGE + 4096)
        .ok_or(ApiError::BadRequest("bad_body"))?;
    let (gid, msg_epoch) =
        sky_mls::inspect_application(&body).ok_or(ApiError::BadRequest("bad_body"))?;
    if gid != group.as_bytes() {
        return Err(ApiError::BadRequest("bad_body"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_leaf(&mut tx, group, &me).await?;
    // Elevated from here: delivery rows are written for other members' devices.
    db::elevate(&mut tx).await?;
    let (epoch, timer): (i64, Option<i32>) =
        sqlx::query_as("SELECT epoch, timer_s FROM groups WHERE id = $1 FOR SHARE")
            .bind(group)
            .fetch_one(&mut *tx)
            .await?;
    if msg_epoch as i64 != epoch {
        return Err(ApiError::Conflict("stale_epoch"));
    }
    let targets: Vec<(Uuid, Uuid)> = delivery_targets(&mut tx, group)
        .await?
        .into_iter()
        .filter(|(_, d)| *d != me.device)
        .collect();
    let to: Vec<Uuid> = targets.iter().map(|(_, d)| *d).collect();
    let ttl = timer.map_or(TTL_MAX, i64::from);
    let q = queue(&mut tx, group, "app", epoch, &body, ttl, &to).await?;
    tx.commit().await?;
    push_frames(
        &st,
        &targets,
        &message_frame(&q, group, "app", epoch, &body),
        req.urgent,
    );
    Ok(Json(
        json!({ "id": q.id, "sent_at": ms(q.sent), "expires_at": ms(q.expires) }),
    ))
}

/// Everything queued for this device, in order, across its groups.
pub async fn inbox(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    // Not elevated: a device reads its own deliveries under RLS (migration 0013).
    let mut tx = db::begin_as(&st.db, me.account).await?;
    type Row = (
        Uuid,
        Uuid,
        String,
        i64,
        Vec<u8>,
        OffsetDateTime,
        OffsetDateTime,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT m.id, m.group_id, m.kind, m.epoch, m.body, m.created_at, m.expires_at
           FROM group_deliveries d JOIN group_messages m ON m.id = d.message_id
          WHERE d.device_id = $1 AND m.expires_at > now()
          ORDER BY m.seq LIMIT 500",
    )
    .bind(me.device)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let list: Vec<Value> = rows
        .iter()
        .map(|(id, g, kind, epoch, body, s, e)| {
            json!({ "id": id, "group": g, "kind": kind, "epoch": epoch, "body": b64(body), "sent_at": ms(*s), "expires_at": ms(*e) })
        })
        .collect();
    Ok(Json(json!({ "messages": list })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AckReq {
    ids: Vec<Uuid>,
}

pub async fn ack(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<AckReq>,
) -> ApiResult<Json<Value>> {
    if req.ids.is_empty() || req.ids.len() > 500 {
        return Err(ApiError::BadRequest("bad_ids"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let mine: Vec<Uuid> = sqlx::query_scalar("DELETE FROM group_deliveries WHERE device_id = $1 AND message_id = ANY($2) RETURNING message_id")
        .bind(me.device)
        .bind(&req.ids)
        .fetch_all(&mut *tx)
        .await?;
    // Removing a message once nobody still needs it has to see other devices'
    // deliveries: the one elevated step, after our own rows went.
    db::elevate(&mut tx).await?;
    sqlx::query(
        "DELETE FROM group_messages m WHERE m.id = ANY($1)
            AND NOT EXISTS (SELECT 1 FROM group_deliveries d WHERE d.message_id = m.id)",
    )
    .bind(&mine)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "deleted": mine.len() })))
}

// ---------------------------------------------------------------- reports

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReportReq {
    kind: String,
    /// Group id, or a username.
    target: String,
    reason: String,
    /// Messages the reporter chose to include, as they decrypted them.
    evidence: Option<String>,
}

const REASONS: [&str; 6] = [
    "spam",
    "abuse",
    "harassment",
    "illegal",
    "impersonation",
    "other",
];

pub async fn report(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<ReportReq>,
) -> ApiResult<Json<Value>> {
    st.limiter.hit(&format!("report:{}", me.account), 20, DAY)?;
    if !REASONS.contains(&req.reason.as_str())
        || req
            .evidence
            .as_ref()
            .is_some_and(|e| e.chars().count() > 12_000)
    {
        return Err(ApiError::BadRequest("bad_report"));
    }
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let target = match req.kind.as_str() {
        // A group I'm in, was invited to, or asked to join; otherwise nothing to report.
        "group" => {
            let g: Uuid = req
                .target
                .parse()
                .map_err(|_| ApiError::BadRequest("bad_report"))?;
            db::elevate(&mut tx).await?;
            let known: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM group_members WHERE group_id = $1 AND account_id = $2)
                     OR EXISTS (SELECT 1 FROM group_invites WHERE group_id = $1 AND invitee = $2)
                     OR EXISTS (SELECT 1 FROM group_blocks WHERE group_id = $1 AND account_id = $2)",
            )
            .bind(g)
            .bind(me.account)
            .fetch_one(&mut *tx)
            .await?;
            if !known {
                return Err(ApiError::NotFound);
            }
            g
        }
        "account" => account_by_name(&mut tx, &req.target)
            .await?
            .filter(|a| *a != me.account)
            .ok_or(ApiError::NotFound)?,
        _ => return Err(ApiError::BadRequest("bad_report")),
    };
    db::elevate(&mut tx).await?;
    sqlx::query("INSERT INTO reports (id, reporter, target_kind, target_id, reason, evidence) VALUES ($1, $2, $3, $4, $5, $6)")
        .bind(Uuid::new_v4())
        .bind(me.account)
        .bind(&req.kind)
        .bind(target)
        .bind(&req.reason)
        .bind(&req.evidence)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

/// This device lost its MLS state for the group (ADR-035): mark its leaf for removal
/// and re-adding. Only for my own device, only while I'm a member and it's a leaf.
pub async fn rejoin(
    State(st): State<Shared>,
    me: Authed,
    Path(group): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    st.limiter.hit(
        &format!("grejoin:{}", me.device),
        10,
        Duration::from_secs(3600),
    )?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    require_member(&mut tx, group, me.account).await?;
    db::elevate(&mut tx).await?;
    let n = sqlx::query(
        "UPDATE group_devices SET rejoin = true WHERE group_id = $1 AND device_id = $2",
    )
    .bind(group)
    .bind(me.device)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if n == 0 {
        return Err(ApiError::Conflict("not_in_group"));
    }
    let members = member_accounts(&mut tx, group).await?;
    tx.commit().await?;
    notify(&st, &members, group);
    Ok(Json(json!({ "ok": true })))
}
