//! Accounts, sessions and recovery. Every state-changing identity call is bound
//! to a single-use server challenge and an Ed25519 signature from the device key,
//! so a captured request cannot be replayed and the server never holds a private key.

use std::net::SocketAddr;
use std::time::Duration;

use axum::Json;
use axum::extract::{ConnectInfo, Path, State};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::auth::{self, Authed};
use crate::crypto::{self, b64, sha256, unb64_fixed};
use crate::db::{self, Tx};
use crate::error::{ApiError, ApiResult};
use crate::{CHALLENGE_TTL, REFRESH_IDLE_TTL, Shared, client_ip, client_range, username};

const HOUR: Duration = Duration::from_secs(3600);
const MINUTE: Duration = Duration::from_secs(60);

/// Sign-ups per IP per hour. Schools, campuses and mobile carriers put many real
/// people behind one public IP, so this only stops bulk sign-ups from one machine.
/// Stronger abuse signals (device attestation) arrive in Phase 11.
pub const REGISTER_PER_IP_HOUR: u32 = 30;
/// Registrations per hour from one IPv4 /24 or IPv6 /48 (a school or carrier network
/// shares one; generous, but it caps address rotation).
pub const REGISTER_PER_RANGE_HOUR: u32 = 120;

/// Client-side Argon2id parameters for the Registration Lock PIN (OWASP minimum).
pub const PIN_KDF: (u32, u32, u32) = (19_456, 2, 1);

pub fn proof_message(parts: &[&str]) -> String {
    let mut s = String::from("SKY-v1");
    for p in parts {
        s.push('|');
        s.push_str(p);
    }
    s
}

#[derive(Deserialize)]
pub struct ChallengeReq {
    purpose: String,
}

pub async fn challenge(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Json(req): Json<ChallengeReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("challenge:{}", client_ip(&ci)), 60, MINUTE)?;
    st.limiter.hit(
        &format!("challenge-range:{}", client_range(&ci)),
        600,
        MINUTE,
    )?;
    if !matches!(
        req.purpose.as_str(),
        "register" | "login" | "refresh" | "recover" | "delete" | "revoke"
    ) {
        return Err(ApiError::BadRequest("bad_purpose"));
    }
    let id = Uuid::new_v4();
    let nonce = crypto::random_bytes::<32>();
    sqlx::query("INSERT INTO challenges (id, nonce, purpose, expires_at) VALUES ($1, $2, $3, now() + make_interval(secs => $4))")
        .bind(id)
        .bind(&nonce[..])
        .bind(&req.purpose)
        .bind(CHALLENGE_TTL.as_secs() as f64)
        .execute(&st.db)
        .await?;
    Ok(Json(
        json!({ "challenge_id": id, "nonce": b64(&nonce), "expires_in": CHALLENGE_TTL.as_secs() }),
    ))
}

/// Burn a challenge and return its nonce (base64url). Fails if unknown, used,
/// expired or issued for another purpose.
pub async fn consume_challenge(tx: &mut Tx, id: Uuid, purpose: &str) -> ApiResult<String> {
    let nonce: Option<Vec<u8>> = sqlx::query_scalar(
        "UPDATE challenges SET used_at = now()
          WHERE id = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
          RETURNING nonce",
    )
    .bind(id)
    .bind(purpose)
    .fetch_optional(&mut **tx)
    .await?;
    nonce
        .map(|n| b64(&n))
        .ok_or(ApiError::BadRequest("bad_challenge"))
}

pub fn sig(s: &str) -> ApiResult<[u8; 64]> {
    unb64_fixed(s).ok_or(ApiError::BadRequest("bad_signature"))
}

fn key32(s: &str, code: &'static str) -> ApiResult<[u8; 32]> {
    unb64_fixed(s).ok_or(ApiError::BadRequest(code))
}

async fn argon2_hash(secret: Vec<u8>) -> ApiResult<String> {
    tokio::task::spawn_blocking(move || crypto::argon2_hash(&secret))
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?
        .map_err(ApiError::Internal)
}

pub async fn argon2_verify(secret: Vec<u8>, phc: String) -> ApiResult<bool> {
    tokio::task::spawn_blocking(move || crypto::argon2_verify(&secret, &phc))
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))
}

pub async fn availability(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Path(raw): Path<String>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("avail:{}", client_ip(&ci)), 60, MINUTE)?;
    let name = match username::validate(&raw) {
        Ok(n) => n,
        Err(reason) => return Ok(Json(json!({ "available": false, "reason": reason }))),
    };
    let taken: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM accounts WHERE username = $1)")
            .bind(&name)
            .fetch_one(&st.db)
            .await?;
    Ok(Json(if taken {
        json!({ "username": name, "available": false, "reason": "taken" })
    } else {
        json!({ "username": name, "available": true })
    }))
}

#[derive(Deserialize)]
pub struct LockReq {
    pub salt: String,
    pub verifier: String,
}

impl LockReq {
    /// Decode and server-hash a Registration Lock. Returns (salt, PHC hash).
    pub async fn prepare(&self) -> ApiResult<(Vec<u8>, String)> {
        let salt: [u8; 16] = unb64_fixed(&self.salt).ok_or(ApiError::BadRequest("bad_lock"))?;
        let verifier: [u8; 32] =
            unb64_fixed(&self.verifier).ok_or(ApiError::BadRequest("bad_lock"))?;
        Ok((salt.to_vec(), argon2_hash(verifier.to_vec()).await?))
    }
}

#[derive(Deserialize)]
pub struct RegisterReq {
    challenge_id: Uuid,
    username: String,
    public_key: String,
    signature: String,
    recovery_verifier: String,
    registration_lock: Option<LockReq>,
}

pub async fn register(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Json(req): Json<RegisterReq>,
) -> ApiResult<Json<Value>> {
    st.limiter.hit(
        &format!("register:{}", client_ip(&ci)),
        REGISTER_PER_IP_HOUR,
        HOUR,
    )?;
    // Rotating through one network's addresses doesn't escape the limit.
    st.limiter.hit(
        &format!("register-range:{}", client_range(&ci)),
        REGISTER_PER_RANGE_HOUR,
        HOUR,
    )?;
    let name = username::validate(&req.username).map_err(ApiError::BadRequest)?;
    let pk = key32(&req.public_key, "bad_public_key")?;
    let signature = sig(&req.signature)?;
    let recovery = key32(&req.recovery_verifier, "bad_recovery_verifier")?;

    let mut tx = db::begin_anon(&st.db).await?;
    let nonce = consume_challenge(&mut tx, req.challenge_id, "register").await?;
    let msg = proof_message(&["register", &nonce, &name, &req.public_key]);
    if !crypto::verify_ed25519(&pk, msg.as_bytes(), &signature) {
        return Err(ApiError::BadRequest("bad_signature"));
    }
    // Only after the signature checks out: the server-side Argon2id is costly, and an
    // unsigned request must not be able to make the server do that work.
    let lock = match &req.registration_lock {
        Some(l) => Some(l.prepare().await?),
        None => None,
    };
    db::elevate(&mut tx).await?;
    let account = Uuid::new_v4();
    let sky_id = crypto::sky_id(&pk);
    let inserted = sqlx::query(
        "INSERT INTO accounts (id, username, sky_id, recovery_hash, reglock_salt, reglock_hash)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
    )
    .bind(account)
    .bind(&name)
    .bind(&sky_id)
    .bind(&sha256(&[&recovery])[..])
    .bind(lock.as_ref().map(|l| l.0.clone()))
    .bind(lock.as_ref().map(|l| l.1.clone()))
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() == 0 {
        // Username taken, or this key already registered (same SKY ID).
        return Err(ApiError::Conflict("username_taken"));
    }
    let device = Uuid::new_v4();
    sqlx::query("INSERT INTO devices (id, account_id, public_key) VALUES ($1, $2, $3)")
        .bind(device)
        .bind(account)
        .bind(&pk[..])
        .execute(&mut *tx)
        .await
        .map_err(|e| match e {
            sqlx::Error::Database(d) if d.is_unique_violation() => {
                ApiError::Conflict("device_exists")
            }
            e => e.into(),
        })?;
    let (_, tokens) = auth::open_session(&mut tx, account, device).await?;
    tx.commit().await?;
    let mut body = auth::token_json(&tokens);
    body["username"] = json!(name);
    body["sky_id"] = json!(sky_id);
    body["device_id"] = json!(device);
    Ok(Json(body))
}

#[derive(Deserialize)]
pub struct SessionReq {
    device_id: Uuid,
    challenge_id: Uuid,
    signature: String,
}

/// Sign in again with the device key (e.g. after the refresh token was lost).
pub async fn session(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Json(req): Json<SessionReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("session:{}", client_ip(&ci)), 30, MINUTE)?;
    let signature = sig(&req.signature)?;
    let mut tx = db::begin_system(&st.db).await?;
    let nonce = consume_challenge(&mut tx, req.challenge_id, "login").await?;
    let row: Option<(Uuid, Vec<u8>)> = sqlx::query_as(
        "SELECT account_id, public_key FROM devices WHERE id = $1 AND revoked_at IS NULL",
    )
    .bind(req.device_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (account, pk) = row.ok_or(ApiError::Unauthorized)?;
    let pk: [u8; 32] = pk
        .try_into()
        .map_err(|_| ApiError::Internal("key length".into()))?;
    let msg = proof_message(&["login", &nonce, &req.device_id.to_string()]);
    if !crypto::verify_ed25519(&pk, msg.as_bytes(), &signature) {
        tx.commit().await?; // keep the challenge burned
        return Err(ApiError::Unauthorized);
    }
    let (_, tokens) = auth::open_session(&mut tx, account, req.device_id).await?;
    crate::touch_activity(&mut tx, account).await?;
    tx.commit().await?;
    Ok(Json(auth::token_json(&tokens)))
}

#[derive(Deserialize)]
pub struct RefreshReq {
    refresh_token: String,
    challenge_id: Uuid,
    signature: String,
}

/// Rotate a refresh token. The device must also sign the challenge, so a stolen
/// refresh token alone is useless. Presenting an already-rotated token is treated
/// as theft: the whole session is revoked.
pub async fn refresh(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Json(req): Json<RefreshReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("refresh:{}", client_ip(&ci)), 60, MINUTE)?;
    let signature = sig(&req.signature)?;
    let hash = sha256(&[req.refresh_token.as_bytes()]);
    let mut tx = db::begin_system(&st.db).await?;
    let nonce = consume_challenge(&mut tx, req.challenge_id, "refresh").await?;

    let live: Option<(Uuid, bool, bool, Vec<u8>, Uuid)> = sqlx::query_as(
        "SELECT s.id, s.revoked_at IS NOT NULL OR d.revoked_at IS NOT NULL,
                s.refreshed_at < now() - make_interval(secs => $2), d.public_key, d.account_id
           FROM sessions s JOIN devices d ON d.id = s.device_id
          WHERE s.refresh_hash = $1
          FOR UPDATE OF s",
    )
    .bind(&hash[..])
    .bind(REFRESH_IDLE_TTL.as_secs() as f64)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((session, revoked, idle, pk, account)) = live else {
        let reused: Option<Uuid> =
            sqlx::query_scalar("SELECT session_id FROM refresh_history WHERE refresh_hash = $1")
                .bind(&hash[..])
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(session) = reused {
            revoke_session(&mut tx, session, "refresh_reuse").await?;
            tracing::warn!(%session, "refresh token reuse: session revoked");
        }
        tx.commit().await?;
        if let Some(session) = reused {
            st.hub.drop_sessions(&[session]);
        }
        return Err(ApiError::Unauthorized);
    };
    if revoked {
        tx.commit().await?;
        return Err(ApiError::Unauthorized);
    }
    if idle {
        revoke_session(&mut tx, session, "idle").await?;
        tx.commit().await?;
        st.hub.drop_sessions(&[session]);
        return Err(ApiError::Unauthorized);
    }
    let pk: [u8; 32] = pk
        .try_into()
        .map_err(|_| ApiError::Internal("key length".into()))?;
    let msg = proof_message(&["refresh", &nonce, &b64(&hash)]);
    if !crypto::verify_ed25519(&pk, msg.as_bytes(), &signature) {
        tx.commit().await?;
        return Err(ApiError::Unauthorized);
    }

    let (new_refresh, new_hash) = auth::new_token("sky_rt_");
    sqlx::query("INSERT INTO refresh_history (refresh_hash, session_id) VALUES ($1, $2)")
        .bind(&hash[..])
        .bind(session)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE sessions SET refresh_hash = $1, refreshed_at = now() WHERE id = $2")
        .bind(&new_hash[..])
        .bind(session)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM access_tokens WHERE session_id = $1")
        .bind(session)
        .execute(&mut *tx)
        .await?;
    let access = auth::issue_access(&mut tx, session).await?;
    crate::touch_activity(&mut tx, account).await?;
    tx.commit().await?;
    Ok(Json(auth::token_json(&auth::Tokens {
        access,
        refresh: new_refresh,
    })))
}

/// Record a wrong Registration Lock PIN: the account's next PIN attempt (restore or
/// changing the lock) must wait 2^failures seconds, capped at a day.
/// Measured from the wall clock, not the transaction's start (`now()`): the Argon2
/// check runs inside the transaction, and on a slow machine would eat the backoff.
pub async fn pin_failure(tx: &mut Tx, account: Uuid, failures: i32) -> Result<(), sqlx::Error> {
    tracing::info!(target: "audit", failures, "wrong recovery PIN");
    let delay = 2f64.powi(failures.min(17)).min(86_400.0);
    sqlx::query(
        "UPDATE accounts SET recovery_failures = recovery_failures + 1,
                recovery_next_at = clock_timestamp() + make_interval(secs => $2) WHERE id = $1",
    )
    .bind(account)
    .bind(delay)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn revoke_session(tx: &mut Tx, session: Uuid, reason: &str) -> Result<(), sqlx::Error> {
    tracing::info!(target: "audit", reason, "session revoked");
    sqlx::query("UPDATE sessions SET revoked_at = coalesce(revoked_at, now()), revoke_reason = coalesce(revoke_reason, $2) WHERE id = $1")
        .bind(session)
        .bind(reason)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM access_tokens WHERE session_id = $1")
        .bind(session)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Sign out: this device wipes its keys, so it's revoked too. Otherwise people would
/// keep encrypting for a device that can never read again.
pub async fn logout(State(st): State<Shared>, me: Authed) -> ApiResult<Json<Value>> {
    let mut tx = db::begin_system(&st.db).await?;
    revoke_session(&mut tx, me.session, "logout").await?;
    let mut sessions = super::devices::revoke_device(&mut tx, me.device, "signed_out").await?;
    crate::kt::enqueue_devices(&mut tx, me.account).await?;
    tx.commit().await?;
    sessions.push(me.session);
    st.hub.drop_sessions(&sessions);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct ParamsReq {
    username: String,
}

/// What a recovering client needs before it can build a recovery request.
/// An unknown username and an account without Registration Lock look the same.
pub async fn recovery_params(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Json(req): Json<ParamsReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("recparams:{}", client_ip(&ci)), 30, HOUR)?;
    let name = username::normalize(&req.username);
    let salt: Option<Option<Vec<u8>>> =
        sqlx::query_scalar("SELECT reglock_salt FROM accounts WHERE username = $1")
            .bind(&name)
            .fetch_optional(&st.db)
            .await?;
    Ok(Json(match salt.flatten() {
        Some(s) => json!({
            "registration_lock": true,
            "salt": b64(&s),
            "kdf": { "alg": "argon2id", "m": PIN_KDF.0, "t": PIN_KDF.1, "p": PIN_KDF.2 },
        }),
        None => json!({ "registration_lock": false }),
    }))
}

#[derive(Deserialize)]
pub struct RecoverReq {
    challenge_id: Uuid,
    username: String,
    recovery_verifier: String,
    new_public_key: String,
    signature: String,
    registration_lock_verifier: Option<String>,
}

/// Move an account to a new device. Requires the recovery key and, when set, the
/// Registration Lock PIN. Failures back off exponentially per account (1 s, 2 s,
/// 4 s … capped at 24 h) on top of the per-IP limit. Success revokes every old
/// device and session.
pub async fn recover(
    State(st): State<Shared>,
    ci: ConnectInfo<SocketAddr>,
    Json(req): Json<RecoverReq>,
) -> ApiResult<Json<Value>> {
    st.limiter
        .hit(&format!("recover:{}", client_ip(&ci)), 10, HOUR)?;
    st.limiter
        .hit(&format!("recover-range:{}", client_range(&ci)), 40, HOUR)?;
    let name = username::normalize(&req.username);
    let new_pk = key32(&req.new_public_key, "bad_public_key")?;
    let signature = sig(&req.signature)?;
    let verifier = key32(&req.recovery_verifier, "bad_recovery_verifier")?;
    let lock_verifier: Option<[u8; 32]> = match &req.registration_lock_verifier {
        Some(v) => Some(key32(v, "bad_lock")?),
        None => None,
    };

    let mut tx = db::begin_system(&st.db).await?;
    let nonce = consume_challenge(&mut tx, req.challenge_id, "recover").await?;
    let msg = proof_message(&["recover", &nonce, &name, &req.new_public_key]);
    if !crypto::verify_ed25519(&new_pk, msg.as_bytes(), &signature) {
        tx.commit().await?;
        return Err(ApiError::BadRequest("bad_signature"));
    }

    type Row = (Uuid, String, Vec<u8>, Option<String>, i32, Option<f64>);
    let row: Option<Row> = sqlx::query_as(
        "SELECT id, sky_id, recovery_hash, reglock_hash, recovery_failures,
                extract(epoch FROM recovery_next_at - clock_timestamp())::float8
           FROM accounts WHERE username = $1 FOR UPDATE",
    )
    .bind(&name)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((account, sky_id, recovery_hash, lock_hash, failures, wait)) = row else {
        tx.commit().await?;
        return Err(ApiError::Forbidden("recovery_failed"));
    };
    if let Some(w) = wait.filter(|w| *w > 0.0) {
        tx.commit().await?;
        return Err(ApiError::RateLimited {
            retry_after_secs: w.ceil() as u64,
        });
    }

    // A wrong recovery key never touches the account's backoff. The key has 160 bits,
    // so guessing it is hopeless anyway (and the per-IP limit still applies), and
    // counting those failures would let any stranger who knows a username lock the
    // real owner out of recovery. Only a right key with a wrong PIN, i.e. someone
    // guessing the PIN, backs off.
    let key_ok = crypto::ct_eq(&sha256(&[&verifier]), &recovery_hash);
    if !key_ok {
        tx.commit().await?;
        return Err(ApiError::Forbidden("recovery_failed"));
    }
    let lock_ok = match (&lock_hash, lock_verifier) {
        (None, _) => true,
        (Some(phc), Some(v)) => argon2_verify(v.to_vec(), phc.clone()).await?,
        (Some(_), None) => false,
    };
    if !lock_ok {
        pin_failure(&mut tx, account, failures).await?;
        tx.commit().await?;
        return Err(ApiError::Forbidden("recovery_failed"));
    }

    sqlx::query("UPDATE accounts SET recovery_failures = 0, recovery_next_at = NULL WHERE id = $1")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    let sessions: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM sessions WHERE account_id = $1 AND revoked_at IS NULL")
            .bind(account)
            .fetch_all(&mut *tx)
            .await?;
    for s in &sessions {
        revoke_session(&mut tx, *s, "recovered").await?;
    }
    sqlx::query(
        "UPDATE devices SET revoked_at = now(), push_platform = NULL, push_token = NULL, push_key = NULL
          WHERE account_id = $1 AND revoked_at IS NULL",
    )
    .bind(account)
    .execute(&mut *tx)
    .await?;
    // The lost devices leave every group's delivery at once.
    sqlx::query(
        "DELETE FROM group_deliveries WHERE device_id IN (SELECT id FROM devices WHERE account_id = $1)",
    )
    .bind(account)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM mls_key_packages WHERE account_id = $1")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    // A QR token or pairing code shown by the lost device must stop working too.
    sqlx::query("DELETE FROM qr_tokens WHERE account_id = $1")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM pairing_codes WHERE account_id = $1")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    let device = Uuid::new_v4();
    sqlx::query("INSERT INTO devices (id, account_id, public_key) VALUES ($1, $2, $3)")
        .bind(device)
        .bind(account)
        .bind(&new_pk[..])
        .execute(&mut *tx)
        .await
        .map_err(|e| match e {
            sqlx::Error::Database(d) if d.is_unique_violation() => {
                ApiError::Conflict("device_exists")
            }
            e => e.into(),
        })?;
    let (_, tokens) = auth::open_session(&mut tx, account, device).await?;
    let frame = super::devices::record_event(&mut tx, account, "recovered", None).await?;
    // The lost devices' MLS keys leave the public log (ADR-030).
    crate::kt::enqueue_devices(&mut tx, account).await?;
    tx.commit().await?;
    st.hub.drop_sessions(&sessions);
    super::devices::announce(&st, account, &frame);
    let mut body = auth::token_json(&tokens);
    body["username"] = json!(name);
    body["sky_id"] = json!(sky_id);
    body["device_id"] = json!(device);
    Ok(Json(body))
}
