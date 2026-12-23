//! Push notifications (Phase 8): Firebase Cloud Messaging (Android) and APNs (iOS).
//!
//! What Google and Apple see: that a push went to a device token, when, and its size.
//! Never content or names. Every payload is encrypted (NaCl secretbox, XSalsa20-Poly1305)
//! with a key the device made and registered with its token, so even the push type and
//! the sender of a VIBE are only readable on the phone (the Threema / Wire approach).
//! iOS also gets a short generic alert ("New VIBE" / "New message"), because iOS shows
//! alerts itself; it contains no sender or content.
//!
//! Sends run in the background: an API call never waits for Google or Apple. A token the
//! provider reports as gone is deleted. Tokens are never logged.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crypto_secretbox::aead::{Aead, KeyInit};
use crypto_secretbox::{Nonce, XSalsa20Poly1305};
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::crypto::{b64, random_bytes};
use crate::db;

/// What the phone learns once it decrypts a push.
#[derive(Debug, Clone)]
pub enum Payload {
    /// Something is waiting: open SKY to fetch and decrypt it. No sender, no count.
    Message,
    /// A VIBE: who (username), which pattern, and a one-time token to confirm delivery.
    Vibe {
        id: Uuid,
        from: String,
        pattern: String,
        ack: String,
        at_ms: i64,
    },
    /// Auto-delete is on and this account will be deleted on `on` (a date) unless it's
    /// used before then. Only the account's own phones get it.
    AutoDelete { on: String },
}

impl Payload {
    fn json(&self) -> Value {
        match self {
            Payload::Message => json!({ "t": "msg" }),
            Payload::Vibe {
                id,
                from,
                pattern,
                ack,
                at_ms,
            } => {
                json!({ "t": "vibe", "id": id, "from": from, "p": pattern, "ack": ack, "at": at_ms })
            }
            Payload::AutoDelete { on } => json!({ "t": "autodel", "on": on }),
        }
    }
    fn alert(&self) -> &'static str {
        match self {
            Payload::Message => "New message",
            Payload::Vibe { .. } => "New VIBE",
            // The lock screen doesn't say what the reminder is about.
            Payload::AutoDelete { .. } => "Reminder from SKY",
        }
    }
}

/// `nonce || secretbox(json)`, base64url: opens with tweetnacl's `secretbox.open`.
pub fn seal(key: &[u8; 32], payload: &Value) -> String {
    let nonce: [u8; 24] = random_bytes();
    let ct = XSalsa20Poly1305::new(key.into())
        .encrypt(&Nonce::from(nonce), payload.to_string().as_bytes())
        .expect("secretbox encrypt");
    let mut out = nonce.to_vec();
    out.extend_from_slice(&ct);
    b64(&out)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Platform {
    Fcm,
    Apns,
}

impl Platform {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "fcm" => Some(Self::Fcm),
            "apns" => Some(Self::Apns),
            _ => None,
        }
    }
}

/// A cached bearer token (Google OAuth access token, or APNs provider JWT).
#[derive(Default)]
struct Cached(Mutex<Option<(String, Instant)>>);

impl Cached {
    fn get(&self) -> Option<String> {
        let g = self.0.lock().unwrap_or_else(|p| p.into_inner());
        g.as_ref()
            .filter(|(_, until)| Instant::now() < *until)
            .map(|(t, _)| t.clone())
    }
    fn set(&self, token: String, valid: Duration) {
        *self.0.lock().unwrap_or_else(|p| p.into_inner()) = Some((token, Instant::now() + valid));
    }
}

pub struct Fcm {
    project: String,
    client_email: String,
    key: EncodingKey,
    token_uri: String,
    api_base: String,
    access: Cached,
}

impl Fcm {
    /// From a Firebase service-account JSON file's contents. `api_base` overrides
    /// https://fcm.googleapis.com (tests); `token_uri` comes from the file.
    pub fn from_service_account(json: &str, api_base: Option<String>) -> Result<Self, String> {
        let v: Value = serde_json::from_str(json).map_err(|_| "service account: not JSON")?;
        let field = |k: &str| {
            v[k].as_str()
                .map(str::to_owned)
                .ok_or(format!("service account: no {k}"))
        };
        let key = EncodingKey::from_rsa_pem(field("private_key")?.as_bytes())
            .map_err(|_| "service account: bad private_key")?;
        Ok(Fcm {
            project: field("project_id")?,
            client_email: field("client_email")?,
            key,
            token_uri: field("token_uri")?,
            api_base: api_base.unwrap_or_else(|| "https://fcm.googleapis.com".into()),
            access: Cached::default(),
        })
    }

    async fn access_token(&self, http: &reqwest::Client) -> Result<String, String> {
        if let Some(t) = self.access.get() {
            return Ok(t);
        }
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        let claims = json!({
            "iss": self.client_email,
            "scope": "https://www.googleapis.com/auth/firebase.messaging",
            "aud": self.token_uri,
            "iat": now,
            "exp": now + 3600,
        });
        let jwt = jsonwebtoken::encode(&Header::new(Algorithm::RS256), &claims, &self.key)
            .map_err(|e| format!("fcm jwt: {e}"))?;
        // The JWT is base64url and dots: safe in a form body as is.
        let body = format!(
            "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion={jwt}"
        );
        let r = http
            .post(&self.token_uri)
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body)
            .send()
            .await
            .map_err(|e| format!("fcm oauth: {}", e.without_url()))?;
        if !r.status().is_success() {
            return Err(format!("fcm oauth: {}", r.status()));
        }
        let v: Value = r.json().await.map_err(|_| "fcm oauth: bad answer")?;
        let token = v["access_token"]
            .as_str()
            .ok_or("fcm oauth: no token")?
            .to_owned();
        let secs = v["expires_in"]
            .as_u64()
            .unwrap_or(3600)
            .saturating_sub(300)
            .max(60);
        self.access.set(token.clone(), Duration::from_secs(secs));
        Ok(token)
    }

    async fn send(&self, http: &reqwest::Client, token: &str, sealed: &str) -> Outcome {
        let bearer = match self.access_token(http).await {
            Ok(t) => t,
            Err(e) => return Outcome::Failed(e),
        };
        // Data-only, high priority: the app decrypts it and shows the notification on
        // the right channel itself, so the system respects that channel's vibration,
        // Do Not Disturb and silent mode. Same shape and TTL for every kind of push.
        let body = json!({ "message": {
            "token": token,
            "data": { "c": sealed },
            "android": { "priority": "HIGH", "ttl": "3600s" },
        }});
        let url = format!(
            "{}/v1/projects/{}/messages:send",
            self.api_base, self.project
        );
        match http.post(url).bearer_auth(bearer).json(&body).send().await {
            Ok(r) if r.status().is_success() => Outcome::Sent,
            Ok(r) => {
                let status = r.status();
                let text = r.text().await.unwrap_or_default();
                if status == 404
                    || text.contains("UNREGISTERED")
                    || (status == 400 && text.contains("registration token"))
                {
                    Outcome::Gone
                } else {
                    Outcome::Failed(format!("fcm {status}"))
                }
            }
            Err(e) => Outcome::Failed(format!("fcm: {}", e.without_url())),
        }
    }
}

pub struct Apns {
    team_id: String,
    key_id: String,
    key: EncodingKey,
    topic: String,
    base: String,
    jwt: Cached,
}

impl Apns {
    /// `p8` is the .p8 key from Apple (PEM). `base` is https://api.push.apple.com,
    /// https://api.sandbox.push.apple.com, or a test server.
    pub fn new(
        p8: &str,
        key_id: String,
        team_id: String,
        topic: String,
        base: String,
    ) -> Result<Self, String> {
        let key = EncodingKey::from_ec_pem(p8.as_bytes()).map_err(|_| "apns: bad .p8 key")?;
        Ok(Apns {
            team_id,
            key_id,
            key,
            topic,
            base,
            jwt: Cached::default(),
        })
    }

    fn provider_token(&self) -> Result<String, String> {
        if let Some(t) = self.jwt.get() {
            return Ok(t);
        }
        let mut h = Header::new(Algorithm::ES256);
        h.kid = Some(self.key_id.clone());
        let claims =
            json!({ "iss": self.team_id, "iat": time::OffsetDateTime::now_utc().unix_timestamp() });
        let t =
            jsonwebtoken::encode(&h, &claims, &self.key).map_err(|e| format!("apns jwt: {e}"))?;
        // Apple wants a new one at least hourly, and not more often than every 20 minutes.
        self.jwt.set(t.clone(), Duration::from_secs(45 * 60));
        Ok(t)
    }

    async fn send(
        &self,
        http: &reqwest::Client,
        token: &str,
        sealed: &str,
        payload: &Payload,
    ) -> Outcome {
        if !token.chars().all(|c| c.is_ascii_hexdigit()) {
            return Outcome::Gone;
        }
        let jwt = match self.provider_token() {
            Ok(t) => t,
            Err(e) => return Outcome::Failed(e),
        };
        // A plain alert with the system sound: iOS decides whether it vibrates
        // (silent switch, Focus, the person's settings). No custom patterns on iOS.
        let body = json!({
            "aps": {
                "alert": { "title": "SKY", "body": payload.alert() },
                "sound": "default",
                "mutable-content": 1,
            },
            "c": sealed,
        });
        let exp = time::OffsetDateTime::now_utc().unix_timestamp() + 3600;
        let r = http
            .post(format!("{}/3/device/{token}", self.base))
            .bearer_auth(jwt)
            .header("apns-topic", &self.topic)
            .header("apns-push-type", "alert")
            .header("apns-priority", "10")
            .header("apns-expiration", exp.to_string())
            .json(&body)
            .send()
            .await;
        match r {
            Ok(r) if r.status().is_success() => Outcome::Sent,
            Ok(r) => {
                let status = r.status();
                let text = r.text().await.unwrap_or_default();
                if status == 410 || text.contains("BadDeviceToken") || text.contains("Unregistered")
                {
                    Outcome::Gone
                } else {
                    Outcome::Failed(format!("apns {status}"))
                }
            }
            Err(e) => Outcome::Failed(format!("apns: {}", e.without_url())),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Sent,
    Gone,
    Failed(String),
}

/// The push service: whichever providers are configured, plus the message-wake limiter.
pub struct Push {
    pub fcm: Option<Fcm>,
    pub apns: Option<Apns>,
    http: reqwest::Client,
    /// Last "new message" wake per device: at most one per `WAKE_GAP`.
    woken: Mutex<HashMap<Uuid, Instant>>,
}

/// One "new message" push per device per this long: a burst of messages wakes it once.
pub const WAKE_GAP: Duration = Duration::from_secs(30);

impl Push {
    pub fn new(fcm: Option<Fcm>, apns: Option<Apns>) -> Self {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .expect("http client");
        Push {
            fcm,
            apns,
            http,
            woken: Mutex::new(HashMap::new()),
        }
    }

    pub fn none() -> Self {
        Self::new(None, None)
    }

    pub fn configured(&self, p: Platform) -> bool {
        match p {
            Platform::Fcm => self.fcm.is_some(),
            Platform::Apns => self.apns.is_some(),
        }
    }

    /// True the first time in `WAKE_GAP` for this device.
    fn may_wake(&self, device: Uuid) -> bool {
        let now = Instant::now();
        let mut m = self.woken.lock().unwrap_or_else(|p| p.into_inner());
        if m.len() > 100_000 {
            m.retain(|_, t| now.duration_since(*t) < WAKE_GAP);
        }
        match m.get(&device) {
            Some(t) if now.duration_since(*t) < WAKE_GAP => false,
            _ => {
                m.insert(device, now);
                true
            }
        }
    }
}

type Target = (Uuid, String, String, Vec<u8>);

async fn targets(
    db: &PgPool,
    account: Uuid,
    only: Option<&[Uuid]>,
) -> Result<Vec<Target>, sqlx::Error> {
    let mut tx = db::begin_system(db).await?;
    let rows: Vec<Target> = sqlx::query_as(
        "SELECT id, push_platform, push_token, push_key FROM devices
          WHERE account_id = $1 AND revoked_at IS NULL AND push_token IS NOT NULL
            AND ($2::uuid[] IS NULL OR id = ANY($2))",
    )
    .bind(account)
    .bind(only.map(|d| d.to_vec()))
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(rows)
}

async fn forget(db: &PgPool, device: Uuid) {
    if let Ok(mut tx) = db::begin_system(db).await {
        let _ = sqlx::query(
            "UPDATE devices SET push_platform = NULL, push_token = NULL, push_key = NULL WHERE id = $1",
        )
        .bind(device)
        .execute(&mut *tx)
        .await;
        let _ = tx.commit().await;
    }
}

/// Push `payload` to the account's devices (all, or `only` these), in the background.
pub fn notify(st: &crate::Shared, account: Uuid, only: Option<Vec<Uuid>>, payload: Payload) {
    if st.push.fcm.is_none() && st.push.apns.is_none() {
        return;
    }
    let st = st.clone();
    tokio::spawn(async move {
        let list = match targets(&st.db, account, only.as_deref()).await {
            Ok(l) => l,
            Err(e) => return tracing::warn!(error = %e, "push: device lookup failed"),
        };
        let json = payload.json();
        for (device, platform, token, key) in list {
            let Ok(key) = <[u8; 32]>::try_from(key.as_slice()) else {
                continue;
            };
            let sealed = seal(&key, &json);
            let out = match Platform::parse(&platform) {
                Some(Platform::Fcm) => match &st.push.fcm {
                    Some(f) => f.send(&st.push.http, &token, &sealed).await,
                    None => continue,
                },
                Some(Platform::Apns) => match &st.push.apns {
                    Some(a) => a.send(&st.push.http, &token, &sealed, &payload).await,
                    None => continue,
                },
                None => continue,
            };
            match out {
                Outcome::Sent => {}
                Outcome::Gone => forget(&st.db, device).await,
                Outcome::Failed(e) => tracing::warn!(%device, error = %e, "push failed"),
            }
        }
    });
}

/// "Something is waiting": for the target devices that have no live socket, at most
/// once per `WAKE_GAP` each. Receipts, typing and syncs are sent non-urgent and never wake.
pub fn wake(st: &crate::Shared, account: Uuid, devices: &[Uuid]) {
    let offline: Vec<Uuid> = devices
        .iter()
        .copied()
        .filter(|d| !st.hub.device_online(account, *d) && st.push.may_wake(*d))
        .collect();
    if !offline.is_empty() {
        notify(st, account, Some(offline), Payload::Message);
    }
}

/// Accounts whose auto-delete deadline is 7 days away or less and that haven't been
/// reminded for that deadline yet: claims them (so a reminder goes once per deadline,
/// whichever instance runs this) and returns (account, deadline as YYYY-MM-DD).
pub async fn claim_auto_delete_reminders(db: &PgPool) -> Result<Vec<(Uuid, String)>, sqlx::Error> {
    let mut tx = db::begin_system(db).await?;
    let due: Vec<(Uuid, String)> = sqlx::query_as(
        "UPDATE accounts SET delete_reminded = delete_after
          WHERE delete_after IS NOT NULL
            AND delete_after BETWEEN current_date AND current_date + 7
            AND delete_reminded IS DISTINCT FROM delete_after
          RETURNING id, delete_after::text",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(due)
}

/// Send the reminders `claim_auto_delete_reminders` finds (encrypted, own devices only).
pub async fn send_auto_delete_reminders(st: &crate::Shared) -> Result<usize, sqlx::Error> {
    let due = claim_auto_delete_reminders(&st.db).await?;
    for (account, on) in &due {
        notify(st, *account, None, Payload::AutoDelete { on: on.clone() });
    }
    Ok(due.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealed_payload_opens_with_the_device_key_only() {
        let key = [7u8; 32];
        let s = seal(&key, &json!({ "t": "msg" }));
        let raw = crate::crypto::unb64(&s).unwrap();
        let (nonce, ct) = raw.split_at(24);
        let nonce: [u8; 24] = nonce.try_into().unwrap();
        let open = |k: &[u8; 32]| XSalsa20Poly1305::new(k.into()).decrypt(&Nonce::from(nonce), ct);
        assert_eq!(open(&key).unwrap(), br#"{"t":"msg"}"#);
        assert!(open(&[8u8; 32]).is_err());
        assert_ne!(
            seal(&key, &json!({ "t": "msg" })),
            s,
            "fresh nonce each time"
        );
    }

    /// Interop: this box was made by tweetnacl's `secretbox` in the app's runtime
    /// (key = 32 × 0x01, nonce = 24 × 0x02, message `{"t":"msg"}`).
    #[test]
    fn matches_tweetnacl_secretbox() {
        let ct = XSalsa20Poly1305::new((&[1u8; 32]).into())
            .encrypt(&Nonce::from([2u8; 24]), br#"{"t":"msg"}"#.as_ref())
            .unwrap();
        assert_eq!(b64(&ct), TWEETNACL_VECTOR);
    }
    const TWEETNACL_VECTOR: &str = "e-JogPmQIlBU3LsUNSX9sYZHqt9EGL8-B1_K";

    #[test]
    fn payloads_name_nobody_outside_the_box() {
        let v = Payload::Vibe {
            id: Uuid::nil(),
            from: "alice".into(),
            pattern: "heartbeat".into(),
            ack: "x".into(),
            at_ms: 1,
        };
        assert!(!v.alert().contains("alice"));
        assert_eq!(Payload::Message.alert(), "New message");
        let r = Payload::AutoDelete {
            on: "2027-01-05".into(),
        };
        assert_eq!(r.json(), json!({ "t": "autodel", "on": "2027-01-05" }));
        assert_eq!(
            r.alert(),
            "Reminder from SKY",
            "the lock screen says nothing more"
        );
    }
}
