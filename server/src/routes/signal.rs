//! Signal protocol key directory (Phase 4, ADR-017).
//!
//! Each device publishes PUBLIC keys only: its Signal identity key (bound to the
//! device's Ed25519 key by a signature checked here), a signed EC prekey, a "last
//! resort" ML-KEM (Kyber) prekey, and batches of one-time EC and ML-KEM prekeys.
//! A connection fetching a bundle claims one one-time key of each kind, and that key
//! is deleted at once, so it's never handed out twice.
//!
//! The server doesn't verify the prekey signatures (they're XEd25519, checked by
//! libsignal on the phone when it builds a session). It can't forge them either:
//! it never holds an identity private key.

use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::Shared;
use crate::auth::Authed;
use crate::crypto::{self, b64, unb64};
use crate::db::{self, Tx};
use crate::error::{ApiError, ApiResult};
use crate::routes::identity::proof_message;
use crate::routes::messaging::peer_or_self;

const MINUTE: Duration = Duration::from_secs(60);
const EC_LEN: usize = 33;
const KYBER_LEN: usize = 1569;
const SIG_LEN: usize = 64;
/// Most one-time keys of each kind a device may have stored at once.
pub const MAX_ONE_TIME: i64 = 200;
/// Most one-time keys of each kind in one upload.
const MAX_BATCH: usize = 100;
/// Request size limit for an upload: a full batch of both kinds, base64, plus room.
pub const MAX_UPLOAD: usize = 320 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeyIn {
    id: i32,
    public_key: String,
    signature: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UploadReq {
    registration_id: i32,
    identity_key: String,
    /// Ed25519 signature by this device's key over `SKY-v1|signal-id|<device>|<identity_key>`.
    identity_signature: String,
    signed_prekey: Option<KeyIn>,
    kyber_last_resort: Option<KeyIn>,
    #[serde(default)]
    prekeys: Vec<KeyIn>,
    #[serde(default)]
    kyber_prekeys: Vec<KeyIn>,
}

struct Key {
    id: i32,
    public_key: Vec<u8>,
    signature: Option<Vec<u8>>,
}

fn key(k: &KeyIn, len: usize, signed: bool) -> ApiResult<Key> {
    let public_key = unb64(&k.public_key).ok_or(ApiError::BadRequest("bad_key"))?;
    let type_byte = if len == EC_LEN { 0x05 } else { 0x08 };
    if public_key.len() != len || public_key[0] != type_byte || !(1..=16_777_215).contains(&k.id) {
        return Err(ApiError::BadRequest("bad_key"));
    }
    let signature = match (&k.signature, signed) {
        (Some(s), true) => {
            let s = unb64(s).ok_or(ApiError::BadRequest("bad_key"))?;
            if s.len() != SIG_LEN {
                return Err(ApiError::BadRequest("bad_key"));
            }
            Some(s)
        }
        (None, false) => None,
        _ => return Err(ApiError::BadRequest("bad_key")),
    };
    Ok(Key {
        id: k.id,
        public_key,
        signature,
    })
}

async fn insert(tx: &mut Tx, device: Uuid, kind: &str, k: &Key) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO signal_prekeys (device_id, kind, key_id, public_key, signature)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
    )
    .bind(device)
    .bind(kind)
    .bind(k.id)
    .bind(&k.public_key)
    .bind(k.signature.as_deref())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn replace(tx: &mut Tx, device: Uuid, kind: &str, k: &Key) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM signal_prekeys WHERE device_id = $1 AND kind = $2")
        .bind(device)
        .bind(kind)
        .execute(&mut **tx)
        .await?;
    insert(tx, device, kind, k).await
}

async fn counts(tx: &mut Tx, device: Uuid) -> Result<(i64, i64), sqlx::Error> {
    sqlx::query_as(
        "SELECT count(*) FILTER (WHERE kind = 'ec'), count(*) FILTER (WHERE kind = 'kyber')
           FROM signal_prekeys WHERE device_id = $1",
    )
    .bind(device)
    .fetch_one(&mut **tx)
    .await
}

/// Publish or top up this device's keys. The first upload must include the signed
/// prekey and the last-resort Kyber key. The identity key can't change afterwards:
/// a new identity means a new device (restore), which peers see as a key change.
pub async fn upload(
    State(st): State<Shared>,
    me: Authed,
    Json(req): Json<UploadReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("keyup:{}", me.device), 30, MINUTE)?;
    if !(1..=16_380).contains(&req.registration_id) {
        return Err(ApiError::BadRequest("bad_registration_id"));
    }
    let identity = unb64(&req.identity_key).ok_or(ApiError::BadRequest("bad_key"))?;
    if identity.len() != EC_LEN || identity[0] != 0x05 {
        return Err(ApiError::BadRequest("bad_key"));
    }
    let id_sig: [u8; SIG_LEN] = crypto::unb64_fixed(&req.identity_signature)
        .ok_or(ApiError::BadRequest("bad_signature"))?;
    if req.prekeys.len() > MAX_BATCH || req.kyber_prekeys.len() > MAX_BATCH {
        return Err(ApiError::BadRequest("too_many_keys"));
    }
    let signed = req
        .signed_prekey
        .as_ref()
        .map(|k| key(k, EC_LEN, true))
        .transpose()?;
    let last = req
        .kyber_last_resort
        .as_ref()
        .map(|k| key(k, KYBER_LEN, true))
        .transpose()?;
    let ec: Vec<Key> = req
        .prekeys
        .iter()
        .map(|k| key(k, EC_LEN, false))
        .collect::<ApiResult<_>>()?;
    let ky: Vec<Key> = req
        .kyber_prekeys
        .iter()
        .map(|k| key(k, KYBER_LEN, true))
        .collect::<ApiResult<_>>()?;

    let mut tx = db::begin_as(&st.db, me.account).await?;
    type Dev = (Vec<u8>, Option<Vec<u8>>, Option<i32>);
    let (device_key, stored_identity, signal_id): Dev = sqlx::query_as(
        "SELECT public_key, signal_identity_key, signal_device_id FROM devices WHERE id = $1 FOR UPDATE",
    )
    .bind(me.device)
    .fetch_one(&mut *tx)
    .await?;
    let device_key: [u8; 32] = device_key
        .try_into()
        .map_err(|_| ApiError::Internal("key length".into()))?;
    let msg = proof_message(&["signal-id", &me.device.to_string(), &req.identity_key]);
    if !crypto::verify_ed25519(&device_key, msg.as_bytes(), &id_sig) {
        return Err(ApiError::BadRequest("bad_signature"));
    }

    let first = stored_identity.is_none();
    if let Some(existing) = &stored_identity {
        if !crypto::ct_eq(existing, &identity) {
            return Err(ApiError::Conflict("identity_mismatch"));
        }
    } else if signed.is_none() || last.is_none() {
        return Err(ApiError::BadRequest("incomplete_keys"));
    } else {
        // Linked devices share the account's identity (as in Signal): a device can't
        // register a different one while others are live.
        let others: Vec<Vec<u8>> = sqlx::query_scalar(
            "SELECT signal_identity_key FROM devices
              WHERE account_id = $1 AND id <> $2 AND revoked_at IS NULL AND signal_identity_key IS NOT NULL",
        )
        .bind(me.account)
        .bind(me.device)
        .fetch_all(&mut *tx)
        .await?;
        if others.iter().any(|k| !crypto::ct_eq(k, &identity)) {
            return Err(ApiError::Conflict("identity_mismatch"));
        }
    }

    let signal_device_id = match signal_id {
        Some(id) => id,
        None => {
            // Small per-account numbers, as libsignal addresses need. Revoked devices
            // keep theirs, so a restored phone never reuses an old address.
            let next: i32 = sqlx::query_scalar(
                "SELECT coalesce(max(signal_device_id), 0) + 1 FROM devices WHERE account_id = $1",
            )
            .bind(me.account)
            .fetch_one(&mut *tx)
            .await?;
            if next > 127 {
                return Err(ApiError::Conflict("too_many_devices"));
            }
            next
        }
    };
    if first {
        sqlx::query(
            "UPDATE devices SET signal_device_id = $2, registration_id = $3,
                    signal_identity_key = $4, signal_identity_sig = $5 WHERE id = $1",
        )
        .bind(me.device)
        .bind(signal_device_id)
        .bind(req.registration_id)
        .bind(&identity)
        .bind(&id_sig[..])
        .execute(&mut *tx)
        .await?;
    }

    if let Some(k) = &signed {
        replace(&mut tx, me.device, "signed", k).await?;
    }
    if let Some(k) = &last {
        replace(&mut tx, me.device, "kyber_last", k).await?;
    }
    for k in &ec {
        insert(&mut tx, me.device, "ec", k).await?;
    }
    for k in &ky {
        insert(&mut tx, me.device, "kyber", k).await?;
    }
    let (n_ec, n_ky) = counts(&mut tx, me.device).await?;
    if n_ec > MAX_ONE_TIME || n_ky > MAX_ONE_TIME {
        return Err(ApiError::BadRequest("too_many_keys"));
    }
    if first {
        // The account's identity key goes into the key transparency log (ADR-024).
        // Re-queuing an unchanged key is harmless: the publisher skips it.
        let key: [u8; sky_kt::IDENTITY_LEN] = identity[..]
            .try_into()
            .map_err(|_| ApiError::BadRequest("bad_key"))?;
        let username = super::messaging::my_username(&mut tx, me.account).await?;
        crate::kt::enqueue(&mut tx, &username, &crate::kt::Entry::Identity(key)).await?;
    }
    tx.commit().await?;
    Ok(Json(
        json!({ "device_id": signal_device_id, "prekeys": n_ec, "kyber_prekeys": n_ky }),
    ))
}

/// How many one-time keys this device has left on the server, to know when to top up.
pub async fn count(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let (n_ec, n_ky) = counts(&mut tx, me.device).await?;
    let has_signed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM signal_prekeys WHERE device_id = $1 AND kind = 'signed')",
    )
    .bind(me.device)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "prekeys": n_ec, "kyber_prekeys": n_ky, "registered": has_signed }),
    ))
}

fn key_json(id: i32, pk: &[u8], sig: Option<&[u8]>) -> Value {
    match sig {
        Some(s) => json!({ "id": id, "public_key": b64(pk), "signature": b64(s) }),
        None => json!({ "id": id, "public_key": b64(pk) }),
    }
}

/// Claim and delete one key of `kind` (one-time keys are never handed out twice).
async fn claim(
    tx: &mut Tx,
    device: Uuid,
    kind: &str,
) -> Result<Option<(i32, Vec<u8>, Option<Vec<u8>>)>, sqlx::Error> {
    sqlx::query_as(
        "DELETE FROM signal_prekeys WHERE (device_id, kind, key_id) = (
            SELECT device_id, kind, key_id FROM signal_prekeys
             WHERE device_id = $1 AND kind = $2 ORDER BY key_id LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING key_id, public_key, signature",
    )
    .bind(device)
    .bind(kind)
    .fetch_optional(&mut **tx)
    .await
}

async fn current(
    tx: &mut Tx,
    device: Uuid,
    kind: &str,
) -> Result<Option<(i32, Vec<u8>, Option<Vec<u8>>)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT key_id, public_key, signature FROM signal_prekeys WHERE device_id = $1 AND kind = $2",
    )
    .bind(device)
    .bind(kind)
    .fetch_optional(&mut **tx)
    .await
}

/// Bundles for every device of a connection (or my own other devices), to start
/// Signal sessions with them.
pub async fn bundles(
    State(st): State<Shared>,
    me: Authed,
    Path(raw): Path<String>,
) -> ApiResult<Json<Value>> {
    // Each fetch uses up one-time keys, so it's kept well below what draining needs.
    st.limiter
        .hit(&format!("bundle:{}", me.account), 30, MINUTE)?;
    let mut tx = db::begin_as(&st.db, me.account).await?;
    let (peer, to_self) = peer_or_self(&mut tx, me.account, &raw).await?;
    let except = to_self.then_some(me.device);
    db::elevate(&mut tx).await?; // the peer's rows
    type Dev = (Uuid, i32, i32, Vec<u8>, Vec<u8>, Vec<u8>);
    let devices: Vec<Dev> = sqlx::query_as(
        "SELECT id, signal_device_id, registration_id, signal_identity_key, signal_identity_sig, public_key
           FROM devices
          WHERE account_id = $1 AND revoked_at IS NULL AND signal_identity_key IS NOT NULL
            AND id IS DISTINCT FROM $2
          ORDER BY signal_device_id",
    )
    .bind(peer)
    .bind(except)
    .fetch_all(&mut *tx)
    .await?;
    let mut out = Vec::new();
    for (dev, sid, reg, identity, id_sig, device_key) in devices {
        let Some(signed) = current(&mut tx, dev, "signed").await? else {
            continue;
        };
        let kyber = match claim(&mut tx, dev, "kyber").await? {
            Some(k) => Some(k),
            None => current(&mut tx, dev, "kyber_last").await?,
        };
        let Some(kyber) = kyber else { continue };
        let ec = claim(&mut tx, dev, "ec").await?;
        let mut d = json!({
            "device_id": sid,
            "registration_id": reg,
            "identity_key": b64(&identity),
            "identity_signature": b64(&id_sig),
            "device_key": b64(&device_key),
            "device_uuid": dev,
            "signed_prekey": key_json(signed.0, &signed.1, signed.2.as_deref()),
            "kyber_prekey": key_json(kyber.0, &kyber.1, kyber.2.as_deref()),
        });
        if let Some((id, pk, _)) = ec {
            d["prekey"] = key_json(id, &pk, None);
        }
        out.push(d);
    }
    tx.commit().await?;
    if out.is_empty() {
        return Err(ApiError::Conflict("no_keys"));
    }
    Ok(Json(json!({ "devices": out })))
}
