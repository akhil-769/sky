//! End-to-end tests: real HTTP against a real Postgres, as the unprivileged
//! `sky_app` role, so row-level security is exercised exactly as in production.
//!
//! Needs the dev database: `scripts/dev-db.sh start` (or set TEST_DATABASE_URL and
//! TEST_MIGRATE_URL).

use std::net::SocketAddr;

use ed25519_dalek::{Signer, SigningKey};
use rand_core::{OsRng, RngCore};
use reqwest::StatusCode;
use serde_json::{Value, json};
use sky_server::AppState;
use sky_server::crypto::{b64, sha256};
fn unb64(s: &str) -> Vec<u8> {
    sky_server::crypto::unb64(s).expect("base64")
}
use sqlx::postgres::PgPoolOptions;

fn app_url() -> String {
    std::env::var("TEST_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://sky_app@127.0.0.1:54329/sky".into())
}
fn owner_url() -> String {
    std::env::var("TEST_MIGRATE_URL")
        .unwrap_or_else(|_| "postgres://sky_owner@127.0.0.1:54329/sky".into())
}

struct Srv {
    base: String,
    http: reqwest::Client,
    db: sqlx::PgPool,
    state: sky_server::Shared,
}

async fn server() -> Srv {
    server_with(vec![]).await
}

async fn server_with(proxies: Vec<std::net::IpAddr>) -> Srv {
    server_full(proxies, None).await
}

async fn server_full(
    proxies: Vec<std::net::IpAddr>,
    gifs: Option<sky_server::routes::gifs::Gifs>,
) -> Srv {
    server_push(proxies, gifs, sky_server::push::Push::none()).await
}

async fn server_push(
    proxies: Vec<std::net::IpAddr>,
    gifs: Option<sky_server::routes::gifs::Gifs>,
    push: sky_server::push::Push,
) -> Srv {
    // Server errors show in failing tests' output (RUST_LOG=error by default), and
    // everything SKY, sqlx and the HTTP stack log at any level is also captured, so
    // `logs_never_contain_secrets` can check it.
    {
        use tracing_subscriber::{Layer, layer::SubscriberExt, util::SubscriberInitExt};
        let shown = tracing_subscriber::fmt::layer()
            .with_test_writer()
            .with_filter(
                tracing_subscriber::EnvFilter::try_from_default_env()
                    .unwrap_or_else(|_| "error".into()),
            );
        let captured = tracing_subscriber::fmt::layer()
            .with_ansi(false)
            .with_writer(|| LogCapture)
            .with_filter(tracing_subscriber::EnvFilter::new(
                "sky_server=trace,sqlx=trace,tower_http=trace,axum=trace,hyper=debug,reqwest=debug",
            ));
        let _ = tracing_subscriber::registry()
            .with(shown)
            .with(captured)
            .try_init();
    }
    let owner = PgPoolOptions::new()
        .max_connections(1)
        .connect(&owner_url())
        .await
        .expect("owner db (run scripts/dev-db.sh start)");
    sqlx::migrate!("./migrations").run(&owner).await.unwrap();
    owner.close().await;
    // 5 connections for the test suite; SKY_TEST_POOL matches production (20, 5 s
    // acquire timeout, src/main.rs) for the load test.
    let pool: Option<u32> = std::env::var("SKY_TEST_POOL")
        .ok()
        .and_then(|v| v.parse().ok());
    let db = PgPoolOptions::new()
        .max_connections(pool.unwrap_or(5))
        .acquire_timeout(std::time::Duration::from_secs(if pool.is_some() {
            5
        } else {
            30
        }))
        .connect(&app_url())
        .await
        .unwrap();
    let mut secret = [0u8; 32];
    OsRng.fill_bytes(&mut secret);
    let state = AppState::with_push(
        db.clone(),
        secret,
        sky_server::sealed::Issuer::ephemeral(),
        gifs,
        push,
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let kept = state.clone();
    tokio::spawn(async move {
        axum::serve(
            listener,
            sky_server::with_trusted_proxies(sky_server::app(state), proxies)
                .into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    Srv {
        base: format!("http://{addr}"),
        http: reqwest::Client::new(),
        db,
        state: kept,
    }
}

fn uname(prefix: &str) -> String {
    let mut b = [0u8; 4];
    OsRng.fill_bytes(&mut b);
    format!("{prefix}{}", u32::from_le_bytes(b))
}

impl Srv {
    async fn call(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut rb = self
            .http
            .request(method.parse().unwrap(), format!("{}{path}", self.base));
        if let Some(t) = token {
            rb = rb.bearer_auth(t);
        }
        if let Some(b) = body {
            rb = rb.json(&b);
        }
        let res = rb.send().await.unwrap();
        let status = res.status();
        let v = res.json::<Value>().await.unwrap_or(Value::Null);
        (status, v)
    }
    async fn post(&self, path: &str, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        self.call("POST", path, token, Some(body)).await
    }
    async fn get(&self, path: &str, token: &str) -> (StatusCode, Value) {
        self.call("GET", path, Some(token), None).await
    }
    async fn challenge(&self, purpose: &str) -> (String, String) {
        let (s, v) = self
            .post("/v1/auth/challenge", None, json!({ "purpose": purpose }))
            .await;
        assert_eq!(s, 200, "{v}");
        (
            v["challenge_id"].as_str().unwrap().into(),
            v["nonce"].as_str().unwrap().into(),
        )
    }
}

fn new_key() -> SigningKey {
    let mut seed = [0u8; 32];
    OsRng.fill_bytes(&mut seed);
    SigningKey::from_bytes(&seed)
}

fn msg(parts: &[&str]) -> Vec<u8> {
    format!("SKY-v1|{}", parts.join("|")).into_bytes()
}

/// Everything the server logged during this test run (see `server_push`).
static LOGS: std::sync::Mutex<Vec<u8>> = std::sync::Mutex::new(Vec::new());
struct LogCapture;
impl std::io::Write for LogCapture {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        LOGS.lock()
            .unwrap_or_else(|p| p.into_inner())
            .extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

struct User {
    name: String,
    key: SigningKey,
    recovery: [u8; 32],
    device: String,
    access: String,
    refresh: String,
    sky_id: String,
}

async fn register_with(srv: &Srv, name: &str, lock: Option<Value>) -> User {
    let key = new_key();
    let pk = b64(key.verifying_key().as_bytes());
    let mut recovery = [0u8; 32];
    OsRng.fill_bytes(&mut recovery);
    let (cid, nonce) = srv.challenge("register").await;
    let sig = b64(&key.sign(&msg(&["register", &nonce, name, &pk])).to_bytes());
    let mut body = json!({
        "challenge_id": cid, "username": name, "public_key": pk, "signature": sig,
        "recovery_verifier": b64(&recovery),
    });
    if let Some(l) = lock {
        body["registration_lock"] = l;
    }
    let (s, v) = srv.post("/v1/accounts", None, body).await;
    assert_eq!(s, 200, "register {name}: {v}");
    User {
        name: name.into(),
        key,
        recovery,
        device: v["device_id"].as_str().unwrap().into(),
        access: v["access_token"].as_str().unwrap().into(),
        refresh: v["refresh_token"].as_str().unwrap().into(),
        sky_id: v["sky_id"].as_str().unwrap().into(),
    }
}

async fn register(srv: &Srv, prefix: &str) -> User {
    register_with(srv, &uname(prefix), None).await
}

async fn refresh(srv: &Srv, key: &SigningKey, token: &str) -> (StatusCode, Value) {
    let (cid, nonce) = srv.challenge("refresh").await;
    let h = b64(&sha256(&[token.as_bytes()]));
    let sig = b64(&key.sign(&msg(&["refresh", &nonce, &h])).to_bytes());
    srv.post(
        "/v1/auth/refresh",
        None,
        json!({ "refresh_token": token, "challenge_id": cid, "signature": sig }),
    )
    .await
}

#[tokio::test]
async fn register_availability_and_me() {
    let srv = server().await;
    let name = uname("ava");
    let (s, v) = srv
        .call(
            "GET",
            &format!("/v1/usernames/{name}/availability"),
            None,
            None,
        )
        .await;
    assert_eq!((s, v["available"].clone()), (StatusCode::OK, json!(true)));
    let (_, v) = srv
        .call("GET", "/v1/usernames/ad.min/availability", None, None)
        .await;
    assert_eq!(v["reason"], "reserved");

    let u = register_with(&srv, &name, None).await;
    assert_eq!(
        u.sky_id,
        sky_server::crypto::sky_id(u.key.verifying_key().as_bytes())
    );
    let (_, v) = srv
        .call(
            "GET",
            &format!("/v1/usernames/{}/availability", name.to_uppercase()),
            None,
            None,
        )
        .await;
    assert_eq!(v["reason"], "taken");

    let (s, me) = srv.get("/v1/me", &u.access).await;
    assert_eq!(s, 200);
    assert_eq!(me["username"], json!(name));
    assert_eq!(me["discoverable"], json!(true));
    assert_eq!(me["registration_lock"], json!(false));
    // No presence anywhere in the profile.
    assert!(me.get("last_seen").is_none() && me.get("online").is_none());

    let (s, v) = srv
        .call(
            "PATCH",
            "/v1/me",
            Some(&u.access),
            Some(json!({ "display_name": "Mira ✶", "discoverable": false })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["display_name"], "Mira ✶");
    assert_eq!(v["discoverable"], false);
    let (s, _) = srv
        .call(
            "PATCH",
            "/v1/me",
            Some(&u.access),
            Some(json!({ "is_admin": true })),
        )
        .await;
    assert_eq!(s, 422, "unknown fields are refused");
}

#[tokio::test]
async fn registration_rejects_forgery_and_replay() {
    let srv = server().await;
    let key = new_key();
    let other = new_key();
    let pk = b64(key.verifying_key().as_bytes());
    let name = uname("rep");
    let body = |cid: &str, sig: String, name: &str| {
        json!({
            "challenge_id": cid, "username": name, "public_key": pk, "signature": sig,
            "recovery_verifier": b64(&[1u8; 32]),
        })
    };

    // Signed by a different key than the one being registered.
    let (cid, nonce) = srv.challenge("register").await;
    let bad = b64(&other
        .sign(&msg(&["register", &nonce, &name, &pk]))
        .to_bytes());
    assert_eq!(
        srv.post("/v1/accounts", None, body(&cid, bad, &name))
            .await
            .0,
        400
    );

    // Signature over a different username cannot be reused for another.
    let (cid, nonce) = srv.challenge("register").await;
    let sig = b64(&key
        .sign(&msg(&["register", &nonce, "someone", &pk]))
        .to_bytes());
    assert_eq!(
        srv.post("/v1/accounts", None, body(&cid, sig, &name))
            .await
            .0,
        400
    );

    // Challenge from another purpose.
    let (cid, nonce) = srv.challenge("login").await;
    let sig = b64(&key.sign(&msg(&["register", &nonce, &name, &pk])).to_bytes());
    assert_eq!(
        srv.post("/v1/accounts", None, body(&cid, sig, &name))
            .await
            .0,
        400
    );

    // Valid once; the same signed request replayed fails.
    let (cid, nonce) = srv.challenge("register").await;
    let sig = b64(&key.sign(&msg(&["register", &nonce, &name, &pk])).to_bytes());
    assert_eq!(
        srv.post("/v1/accounts", None, body(&cid, sig.clone(), &name))
            .await
            .0,
        200
    );
    let (s, v) = srv.post("/v1/accounts", None, body(&cid, sig, &name)).await;
    assert_eq!(
        (s, v["error"].clone()),
        (StatusCode::BAD_REQUEST, json!("bad_challenge"))
    );

    // Invalid and reserved usernames.
    for n in ["ab", "1abc", "a__b", "support", "Ünï"] {
        let (cid, nonce) = srv.challenge("register").await;
        let k = new_key();
        let p = b64(k.verifying_key().as_bytes());
        let sig = b64(&k.sign(&msg(&["register", &nonce, n, &p])).to_bytes());
        let (s, _) = srv
            .post("/v1/accounts", None, json!({ "challenge_id": cid, "username": n, "public_key": p, "signature": sig, "recovery_verifier": b64(&[1u8; 32]) }))
            .await;
        assert_eq!(s, 400, "{n}");
    }
}

#[tokio::test]
async fn refresh_rotates_and_reuse_revokes_session() {
    let srv = server().await;
    let u = register(&srv, "rot").await;

    let (s, v) = refresh(&srv, &u.key, &u.refresh).await;
    assert_eq!(s, 200, "{v}");
    let access2 = v["access_token"].as_str().unwrap().to_owned();
    let refresh2 = v["refresh_token"].as_str().unwrap().to_owned();
    assert_ne!(refresh2, u.refresh);
    assert_eq!(
        srv.get("/v1/me", &u.access).await.0,
        401,
        "old access token dies on rotation"
    );
    assert_eq!(srv.get("/v1/me", &access2).await.0, 200);

    // A stolen refresh token without the device key is useless.
    let thief = new_key();
    assert_eq!(refresh(&srv, &thief, &refresh2).await.0, 401);
    assert_eq!(
        srv.get("/v1/me", &access2).await.0,
        200,
        "a failed signature does not rotate or revoke"
    );

    // Replaying the already-rotated token = theft signal: whole session revoked.
    assert_eq!(refresh(&srv, &u.key, &u.refresh).await.0, 401);
    assert_eq!(srv.get("/v1/me", &access2).await.0, 401);
    assert_eq!(refresh(&srv, &u.key, &refresh2).await.0, 401);

    // The device can still open a fresh session with its key.
    let (cid, nonce) = srv.challenge("login").await;
    let sig = b64(&u.key.sign(&msg(&["login", &nonce, &u.device])).to_bytes());
    let (s, v) = srv
        .post(
            "/v1/auth/session",
            None,
            json!({ "device_id": u.device, "challenge_id": cid, "signature": sig }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    let access3 = v["access_token"].as_str().unwrap().to_owned();
    assert_eq!(srv.get("/v1/me", &access3).await.0, 200);

    assert_eq!(
        srv.post("/v1/auth/logout", Some(&access3), json!({}))
            .await
            .0,
        200
    );
    assert_eq!(srv.get("/v1/me", &access3).await.0, 401);
}

#[tokio::test]
async fn auth_is_required_and_garbage_is_refused() {
    let srv = server().await;
    assert_eq!(srv.call("GET", "/v1/me", None, None).await.0, 401);
    assert_eq!(srv.get("/v1/me", "sky_at_nope").await.0, 401);
    assert_eq!(srv.get("/v1/connections", "Bearer").await.0, 401);
    let big = "x".repeat(20 * 1024);
    let (s, _) = srv
        .post("/v1/auth/challenge", None, json!({ "purpose": big }))
        .await;
    assert_eq!(s, 413);
    assert_eq!(srv.call("GET", "/v1/nope", None, None).await.0, 404);
}

#[tokio::test]
async fn directory_hides_undiscoverable_and_blocked() {
    let srv = server().await;
    let a = register(&srv, "dira").await;
    let b = register(&srv, "dirb").await;
    srv.call(
        "PATCH",
        "/v1/me",
        Some(&b.access),
        Some(json!({ "display_name": "Bee", "bio": "hi" })),
    )
    .await;

    let (s, v) = srv
        .get(&format!("/v1/directory/{}", b.name), &a.access)
        .await;
    assert_eq!(s, 200);
    assert_eq!(v["sky_id"], json!(b.sky_id));
    assert_eq!(
        v["display_name"],
        Value::Null,
        "strangers don't see display name by default"
    );
    assert_eq!(v["connected"], json!(false));

    srv.call(
        "PATCH",
        "/v1/me",
        Some(&b.access),
        Some(json!({ "strangers_see": { "displayName": true, "avatar": true, "bio": false } })),
    )
    .await;
    let (_, v) = srv
        .get(&format!("/v1/directory/{}", b.name), &a.access)
        .await;
    assert_eq!(v["display_name"], "Bee");
    assert_eq!(v["bio"], Value::Null);

    srv.call(
        "PATCH",
        "/v1/me",
        Some(&b.access),
        Some(json!({ "discoverable": false })),
    )
    .await;
    let hidden = srv
        .get(&format!("/v1/directory/{}", b.name), &a.access)
        .await;
    let missing = srv
        .get(&format!("/v1/directory/{}", uname("ghost")), &a.access)
        .await;
    assert_eq!(
        hidden, missing,
        "hidden and nonexistent are indistinguishable"
    );
    srv.call(
        "PATCH",
        "/v1/me",
        Some(&b.access),
        Some(json!({ "discoverable": true })),
    )
    .await;

    // B blocks A: A can no longer find B, and B is not told anything.
    assert_eq!(
        srv.post("/v1/blocks", Some(&b.access), json!({ "username": a.name }))
            .await
            .0,
        200
    );
    assert_eq!(
        srv.get(&format!("/v1/directory/{}", a.name), &b.access)
            .await,
        missing
    );
    assert_eq!(
        srv.post(
            "/v1/requests",
            Some(&a.access),
            json!({ "username": b.name })
        )
        .await,
        missing
    );
    let (_, v) = srv.get("/v1/blocks", &b.access).await;
    assert_eq!(v["blocks"][0]["username"], json!(a.name));
    let (_, v) = srv.get("/v1/blocks", &a.access).await;
    assert_eq!(v["blocks"], json!([]), "A cannot see B's block list");
    assert_eq!(
        srv.call(
            "DELETE",
            &format!("/v1/blocks/{}", a.name),
            Some(&b.access),
            None
        )
        .await
        .0,
        200
    );
    assert_eq!(
        srv.get(&format!("/v1/directory/{}", a.name), &b.access)
            .await
            .0,
        200
    );
}

#[tokio::test]
async fn requests_accept_reject_and_mutual() {
    let srv = server().await;
    let a = register(&srv, "reqa").await;
    let b = register(&srv, "reqb").await;
    let c = register(&srv, "reqc").await;

    let (s, v) = srv
        .post(
            "/v1/requests",
            Some(&a.access),
            json!({ "username": b.name }),
        )
        .await;
    assert_eq!((s, v["status"].clone()), (StatusCode::OK, json!("sent")));
    let (_, inbox) = srv.get("/v1/requests", &b.access).await;
    assert_eq!(inbox["incoming"][0]["profile"]["username"], json!(a.name));
    let id = inbox["incoming"][0]["id"].as_str().unwrap().to_owned();
    // C cannot accept or see a request between A and B.
    assert_eq!(
        srv.post(
            &format!("/v1/requests/{id}/accept"),
            Some(&c.access),
            json!({})
        )
        .await
        .0,
        404
    );
    assert_eq!(
        srv.get("/v1/requests", &c.access).await.1["incoming"],
        json!([])
    );
    assert_eq!(
        srv.post(
            &format!("/v1/requests/{id}/accept"),
            Some(&b.access),
            json!({})
        )
        .await
        .0,
        200
    );

    let (_, v) = srv.get("/v1/connections", &a.access).await;
    assert_eq!(v["connections"][0]["username"], json!(b.name));
    let (_, v) = srv.get("/v1/connections", &b.access).await;
    assert_eq!(v["connections"][0]["username"], json!(a.name));

    // Mutual: C asks A, then A asks C → connected without an accept step.
    srv.post(
        "/v1/requests",
        Some(&c.access),
        json!({ "username": a.name }),
    )
    .await;
    let (_, v) = srv
        .post(
            "/v1/requests",
            Some(&a.access),
            json!({ "username": c.name }),
        )
        .await;
    assert_eq!(v["status"], "connected");
    assert_eq!(
        srv.get("/v1/requests", &a.access).await.1["incoming"],
        json!([])
    );

    // Reject: B removes A, A asks again, B rejects.
    assert_eq!(
        srv.call(
            "DELETE",
            &format!("/v1/connections/{}", a.name),
            Some(&b.access),
            None
        )
        .await
        .0,
        200
    );
    assert_eq!(
        srv.get("/v1/connections", &a.access).await.1["connections"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    srv.post(
        "/v1/requests",
        Some(&a.access),
        json!({ "username": b.name }),
    )
    .await;
    let id = srv.get("/v1/requests", &b.access).await.1["incoming"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        srv.call(
            "DELETE",
            &format!("/v1/requests/{id}"),
            Some(&b.access),
            None
        )
        .await
        .0,
        200
    );
    assert_eq!(
        srv.get("/v1/requests", &a.access).await.1["outgoing"],
        json!([])
    );

    // Blocking tears down an existing connection.
    srv.post("/v1/blocks", Some(&c.access), json!({ "username": a.name }))
        .await;
    assert_eq!(
        srv.get("/v1/connections", &a.access).await.1["connections"],
        json!([])
    );
}

#[tokio::test]
async fn qr_tokens_request_and_rotate() {
    let srv = server().await;
    let a = register(&srv, "qra").await;
    let b = register(&srv, "qrb").await;
    srv.call(
        "PATCH",
        "/v1/me",
        Some(&a.access),
        Some(json!({ "discoverable": false })),
    )
    .await;

    let (_, v) = srv.post("/v1/qr", Some(&a.access), json!({})).await;
    let token = v["token"].as_str().unwrap().to_owned();
    assert_eq!(v["link"], json!(format!("sky://add/{token}")));
    assert_eq!(
        srv.post("/v1/qr/resolve", Some(&a.access), json!({ "token": token }))
            .await
            .0,
        400,
        "own code"
    );

    // Works even though A is hidden from search: B holds A's code.
    let (s, v) = srv
        .post(
            "/v1/qr/resolve",
            Some(&b.access),
            json!({ "token": format!("sky://add/{token}") }),
        )
        .await;
    assert_eq!((s, v["username"].clone()), (StatusCode::OK, json!(a.name)));
    let (_, v) = srv
        .post("/v1/qr/redeem", Some(&b.access), json!({ "token": token }))
        .await;
    assert_eq!(v["status"], "sent");
    assert_eq!(
        srv.get("/v1/requests", &a.access).await.1["incoming"][0]["via"],
        "qr"
    );

    // Rotating kills the old token.
    srv.post("/v1/qr", Some(&a.access), json!({})).await;
    assert_eq!(
        srv.post("/v1/qr/resolve", Some(&b.access), json!({ "token": token }))
            .await
            .0,
        404
    );
}

#[tokio::test]
async fn pairing_codes_connect_once_and_throttle_guessing() {
    let srv = server().await;
    let a = register(&srv, "pra").await;
    let b = register(&srv, "prb").await;
    let c = register(&srv, "prc").await;

    let (_, v) = srv.post("/v1/pairing", Some(&a.access), json!({})).await;
    let code = v["code"].as_str().unwrap().to_owned();
    assert_eq!(code.len(), 9);
    assert_eq!(v["expires_in"], 300);
    assert_eq!(
        srv.post(
            "/v1/pairing/redeem",
            Some(&a.access),
            json!({ "code": code })
        )
        .await
        .0,
        404,
        "own code"
    );

    let (s, v) = srv
        .post(
            "/v1/pairing/redeem",
            Some(&b.access),
            json!({ "code": code.to_lowercase().replace('-', " ") }),
        )
        .await;
    assert_eq!(
        (s, v["status"].clone()),
        (StatusCode::OK, json!("connected")),
        "{v}"
    );
    assert_eq!(
        srv.get("/v1/connections", &a.access).await.1["connections"][0]["username"],
        json!(b.name)
    );
    assert_eq!(
        srv.post(
            "/v1/pairing/redeem",
            Some(&c.access),
            json!({ "code": code })
        )
        .await
        .0,
        404,
        "single use"
    );

    // Guessing: 5 misses per device per 10 minutes (the reuse above was miss #1),
    // then 429 even for a right code.
    let (_, v) = srv.post("/v1/pairing", Some(&a.access), json!({})).await;
    let fresh = v["code"].as_str().unwrap().to_owned();
    for _ in 0..3 {
        assert_eq!(
            srv.post(
                "/v1/pairing/redeem",
                Some(&c.access),
                json!({ "code": "0000-0000" })
            )
            .await
            .0,
            404
        );
    }
    let (s, v) = srv
        .post(
            "/v1/pairing/redeem",
            Some(&c.access),
            json!({ "code": "0000-0000" }),
        )
        .await;
    assert_eq!(s, 404, "{v}");
    let (s, v) = srv
        .post(
            "/v1/pairing/redeem",
            Some(&c.access),
            json!({ "code": fresh }),
        )
        .await;
    assert_eq!(s, 429, "{v}");
    assert!(v["retry_after"].as_u64().unwrap() > 0);
}

async fn recover(
    srv: &Srv,
    name: &str,
    recovery: &[u8; 32],
    lock: Option<String>,
) -> (StatusCode, Value, SigningKey) {
    let key = new_key();
    let pk = b64(key.verifying_key().as_bytes());
    let (cid, nonce) = srv.challenge("recover").await;
    let sig = b64(&key.sign(&msg(&["recover", &nonce, name, &pk])).to_bytes());
    let mut body = json!({
        "challenge_id": cid, "username": name, "recovery_verifier": b64(recovery),
        "new_public_key": pk, "signature": sig,
    });
    if let Some(l) = lock {
        body["registration_lock_verifier"] = json!(l);
    }
    let (s, v) = srv.post("/v1/recovery", None, body).await;
    (s, v, key)
}

#[tokio::test]
async fn recovery_with_registration_lock_and_backoff() {
    let srv = server().await;
    let salt = b64(&[9u8; 16]);
    let pin_verifier = b64(&[42u8; 32]); // stands in for the client's Argon2id(PIN, salt)
    let name = uname("rec");
    let u = register_with(
        &srv,
        &name,
        Some(json!({ "salt": salt, "verifier": pin_verifier })),
    )
    .await;
    assert_eq!(
        srv.get("/v1/me", &u.access).await.1["registration_lock"],
        true
    );

    let (_, p) = srv
        .post("/v1/recovery/params", None, json!({ "username": name }))
        .await;
    assert_eq!(p["registration_lock"], true);
    assert_eq!(p["salt"], json!(salt));
    assert_eq!(p["kdf"]["alg"], "argon2id");
    let (_, none) = srv
        .post(
            "/v1/recovery/params",
            None,
            json!({ "username": uname("nobody") }),
        )
        .await;
    assert_eq!(none, json!({ "registration_lock": false }));

    // Right recovery key but no PIN → refused, and the account backs off.
    let (s, v, _) = recover(&srv, &name, &u.recovery, None).await;
    assert_eq!(
        (s, v["error"].clone()),
        (StatusCode::FORBIDDEN, json!("recovery_failed"))
    );
    let (s, v, _) = recover(&srv, &name, &u.recovery, Some(pin_verifier.clone())).await;
    assert_eq!(
        s, 429,
        "inside the backoff window even correct answers wait: {v}"
    );
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;

    // Wrong recovery key → refused, but it never touches the backoff (no lockout by strangers).
    let (s, _, _) = recover(&srv, &name, &[0u8; 32], Some(pin_verifier.clone())).await;
    assert_eq!(s, 403);
    let failures: i32 =
        sqlx::query_scalar("SELECT recovery_failures FROM accounts WHERE username = $1")
            .bind(&name)
            .fetch_one(&srv.db)
            .await
            .unwrap();
    assert_eq!(failures, 1, "a wrong recovery key isn't counted");

    // Right recovery key, wrong PIN → refused; delay doubles.
    let (s, _, _) = recover(&srv, &name, &u.recovery, Some(b64(&[7u8; 32]))).await;
    assert_eq!(s, 403);
    let wait: f64 = sqlx::query_scalar("SELECT extract(epoch FROM recovery_next_at - now())::float8 FROM accounts WHERE username = $1")
        .bind(&name)
        .fetch_one(&srv.db)
        .await
        .unwrap();
    assert!(
        wait > 1.0 && wait <= 2.0,
        "second failure waits ~2s, got {wait}"
    );
    tokio::time::sleep(std::time::Duration::from_millis(2100)).await;

    // Both right → new device, old device and sessions revoked.
    let (s, v, new_key) = recover(&srv, &name, &u.recovery, Some(pin_verifier)).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["sky_id"], json!(u.sky_id), "SKY ID survives recovery");
    assert_eq!(srv.get("/v1/me", &u.access).await.0, 401);
    assert_eq!(refresh(&srv, &u.key, &u.refresh).await.0, 401);
    let fresh = v["access_token"].as_str().unwrap();
    assert_eq!(srv.get("/v1/me", fresh).await.0, 200);
    let (s, _) = refresh(&srv, &new_key, v["refresh_token"].as_str().unwrap()).await;
    assert_eq!(s, 200);
    let failures: i32 =
        sqlx::query_scalar("SELECT recovery_failures FROM accounts WHERE username = $1")
            .bind(&name)
            .fetch_one(&srv.db)
            .await
            .unwrap();
    assert_eq!(failures, 0);
}

#[tokio::test]
async fn account_deletion_removes_everything() {
    let srv = server().await;
    let a = register(&srv, "dela").await;
    let b = register(&srv, "delb").await;
    srv.post(
        "/v1/requests",
        Some(&a.access),
        json!({ "username": b.name }),
    )
    .await;
    // A bearer token alone can't delete: it needs a fresh device signature.
    assert_ne!(
        srv.call("DELETE", "/v1/me", Some(&a.access), None).await.0,
        200
    );
    let (cid, nonce) = srv.challenge("delete").await;
    let forged = b64(&new_key()
        .sign(&msg(&["delete", &nonce, &a.device]))
        .to_bytes());
    let (s, v) = srv
        .call(
            "DELETE",
            "/v1/me",
            Some(&a.access),
            Some(json!({ "challenge_id": cid, "signature": forged })),
        )
        .await;
    assert_eq!(
        (s, v["error"].clone()),
        (StatusCode::BAD_REQUEST, json!("bad_signature"))
    );
    assert_eq!(srv.get("/v1/me", &a.access).await.0, 200, "still there");
    assert_eq!(delete_account(&srv, &a).await, 200);
    assert_eq!(srv.get("/v1/me", &a.access).await.0, 401);
    assert_eq!(
        srv.get("/v1/requests", &b.access).await.1["incoming"],
        json!([])
    );
    let (_, v) = srv
        .call(
            "GET",
            &format!("/v1/usernames/{}/availability", a.name),
            None,
            None,
        )
        .await;
    assert_eq!(v["available"], true);
}

#[tokio::test]
async fn cors_allows_only_configured_origins() {
    let db = PgPoolOptions::new()
        .max_connections(1)
        .connect(&app_url())
        .await
        .unwrap();
    let state = AppState::new(db, [0u8; 32]);
    let router = sky_server::with_cors(sky_server::app(state), "http://localhost:8081");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let http = reqwest::Client::new();
    let preflight = |origin: &'static str| {
        http.request(reqwest::Method::OPTIONS, format!("{base}/v1/me"))
            .header("Origin", origin)
            .header("Access-Control-Request-Method", "GET")
            .header("Access-Control-Request-Headers", "authorization,x-sky-app")
            .send()
    };
    let ok = preflight("http://localhost:8081").await.unwrap();
    assert_eq!(
        ok.headers().get("access-control-allow-origin").unwrap(),
        "http://localhost:8081"
    );
    // The app sends its version with every request: the browser build needs that allowed.
    let allowed = ok.headers().get("access-control-allow-headers").unwrap();
    assert!(allowed.to_str().unwrap().contains("x-sky-app"));
    assert!(
        ok.headers()
            .get("access-control-allow-credentials")
            .is_none()
    );
    let evil = preflight("https://evil.example").await.unwrap();
    assert!(evil.headers().get("access-control-allow-origin").is_none());
}

/// The database itself refuses cross-account access, even if a handler forgot a
/// WHERE clause: this talks to Postgres directly as the runtime role.
#[tokio::test]
async fn row_level_security_is_a_real_second_layer() {
    let srv = server().await;
    let a = register(&srv, "rlsa").await;
    let b = register(&srv, "rlsb").await;
    let id_of = |n: String| {
        let db = srv.db.clone();
        async move {
            sqlx::query_scalar::<_, uuid::Uuid>("SELECT id FROM accounts WHERE username = $1")
                .bind(n)
                .fetch_one(&db)
                .await
                .unwrap()
        }
    };
    let (ida, idb) = (id_of(a.name.clone()).await, id_of(b.name.clone()).await);

    let role: (bool, bool) =
        sqlx::query_as("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
            .fetch_one(&srv.db)
            .await
            .unwrap();
    assert_eq!(role, (false, false), "runtime role must not bypass RLS");

    let mut tx = sky_server::db::begin_as(&srv.db, ida).await.unwrap();
    let devices: i64 = sqlx::query_scalar("SELECT count(*) FROM devices WHERE account_id = $1")
        .bind(idb)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(devices, 0, "A cannot read B's devices");
    let own: i64 = sqlx::query_scalar("SELECT count(*) FROM devices")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(own, 1, "A sees exactly their own device");
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions WHERE account_id = $1")
        .bind(idb)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(sessions, 0);
    let n = sqlx::query("UPDATE accounts SET discoverable = false WHERE id = $1")
        .bind(idb)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(n, 0, "A cannot change B's account");
    let n = sqlx::query("DELETE FROM accounts WHERE id = $1")
        .bind(idb)
        .execute(&mut *tx)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(n, 0, "A cannot delete B's account");
    let err = sqlx::query("INSERT INTO connections (owner, peer) VALUES ($1, $2)")
        .bind(idb)
        .bind(ida)
        .execute(&mut *tx)
        .await;
    assert!(err.is_err(), "A cannot forge B's side of a connection");
    tx.rollback().await.unwrap();

    // No identity set at all → no per-user rows visible.
    let mut tx = srv.db.begin().await.unwrap();
    let all: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(all, 0);
    let ddl = sqlx::query("DROP TABLE blocks").execute(&mut *tx).await;
    assert!(ddl.is_err(), "runtime role has no DDL");
    tx.rollback().await.unwrap();

    // Secrets at rest are hashes, never the tokens themselves.
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    let hit: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions WHERE refresh_hash = $1")
        .bind(a.refresh.as_bytes())
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(hit, 0);
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn registration_is_limited_per_ip_but_allows_a_shared_network() {
    let srv = server().await;
    let limit = sky_server::routes::identity::REGISTER_PER_IP_HOUR;
    for _ in 0..limit {
        register(&srv, "net").await;
    }
    let key = new_key();
    let pk = b64(key.verifying_key().as_bytes());
    let name = uname("net");
    let (cid, nonce) = srv.challenge("register").await;
    let sig = b64(&key.sign(&msg(&["register", &nonce, &name, &pk])).to_bytes());
    let (s, v) = srv
        .post("/v1/accounts", None, json!({ "challenge_id": cid, "username": name, "public_key": pk, "signature": sig, "recovery_verifier": b64(&[1u8; 32]) }))
        .await;
    assert_eq!(s, 429, "{v}");
    assert!(v["retry_after"].as_u64().unwrap() > 0);
}

// ---- Phase 3: messaging ---------------------------------------------------------

use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message as WsMsg;

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Two connected users, each with Signal keys published (Signal device 1).
async fn pair(srv: &Srv) -> (User, User) {
    let (a, b) = pair_bare(srv).await;
    for u in [&a, &b] {
        let (s, v) = srv
            .call(
                "PUT",
                "/v1/keys",
                Some(&u.access),
                Some(signal_upload(u, &ec_key(7), 1)),
            )
            .await;
        assert_eq!(s, 200, "{v}");
    }
    (a, b)
}

/// Two connected users without Signal keys.
async fn pair_bare(srv: &Srv) -> (User, User) {
    let a = register(srv, "ma").await;
    let b = register(srv, "mb").await;
    srv.post(
        "/v1/requests",
        Some(&a.access),
        json!({ "username": b.name }),
    )
    .await;
    let id = srv.get("/v1/requests", &b.access).await.1["incoming"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        srv.post(
            &format!("/v1/requests/{id}/accept"),
            Some(&b.access),
            json!({})
        )
        .await
        .0,
        200
    );
    (a, b)
}

async fn ws(srv: &Srv, token: &str) -> Ws {
    let url = srv.base.replace("http://", "ws://") + "/v1/ws";
    let (mut s, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    s.send(WsMsg::Text(
        json!({ "type": "auth", "token": token }).to_string().into(),
    ))
    .await
    .unwrap();
    assert_eq!(next(&mut s).await.unwrap()["type"], "ready");
    s
}

async fn next(s: &mut Ws) -> Option<Value> {
    loop {
        match tokio::time::timeout(std::time::Duration::from_millis(1500), s.next()).await {
            Ok(Some(Ok(WsMsg::Text(t)))) => return serde_json::from_str(t.as_str()).ok(),
            Ok(Some(Ok(_))) => continue,
            _ => return None,
        }
    }
}

async fn send(
    srv: &Srv,
    from: &User,
    to: &str,
    kind: &str,
    body: &[u8],
    ttl: i64,
) -> (StatusCode, Value) {
    srv.post(
        "/v1/messages",
        Some(&from.access),
        json!({ "to": to, "kind": kind, "body": b64(body), "ttl": ttl, "devices": [1] }),
    )
    .await
}

async fn grant(srv: &Srv, who: &User, peer: &str, receipts: bool, typing: bool, active: bool) {
    let (s, v) = srv
        .call(
            "PUT",
            &format!("/v1/ghost/{peer}"),
            Some(&who.access),
            Some(json!({ "receipts": receipts, "typing": typing, "active": active })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
}

fn ec_key(n: u8) -> String {
    let mut k = [n; 33];
    k[0] = 0x05;
    b64(&k)
}
fn kyber_key(n: u8) -> String {
    let mut k = vec![n; 1569];
    k[0] = 0x08;
    b64(&k)
}
fn fake_sig(n: u8) -> String {
    b64(&[n; 64])
}

/// A device's Signal keys. The server checks shapes and the identity binding; the
/// XEd25519 prekey signatures are verified by libsignal on the phone.
fn signal_upload(u: &User, identity: &str, one_time: u8) -> Value {
    let sig = b64(&u
        .key
        .sign(&msg(&["signal-id", &u.device, identity]))
        .to_bytes());
    json!({
        "registration_id": 1234,
        "identity_key": identity,
        "identity_signature": sig,
        "signed_prekey": { "id": 1, "public_key": ec_key(2), "signature": fake_sig(3) },
        "kyber_last_resort": { "id": 1, "public_key": kyber_key(4), "signature": fake_sig(5) },
        "prekeys": (1..=one_time).map(|i| json!({ "id": i, "public_key": ec_key(10 + i) })).collect::<Vec<_>>(),
        "kyber_prekeys": (1..=one_time).map(|i| json!({ "id": 100 + i as i32, "public_key": kyber_key(20 + i), "signature": fake_sig(6) })).collect::<Vec<_>>(),
    })
}

#[tokio::test]
async fn signal_keys_are_bound_to_the_device_and_only_for_connections() {
    let srv = server().await;
    let (a, b) = pair_bare(&srv).await;
    let stranger = register(&srv, "kst").await;
    let identity = ec_key(1);

    // The identity key must be signed by this device's key.
    let mut forged = signal_upload(&a, &identity, 2);
    forged["identity_signature"] = json!(b64(&new_key()
        .sign(&msg(&["signal-id", &a.device, &identity]))
        .to_bytes()));
    assert_eq!(
        srv.call("PUT", "/v1/keys", Some(&a.access), Some(forged))
            .await
            .0,
        400
    );
    // Wrong shapes are refused.
    let mut bad = signal_upload(&a, &identity, 0);
    bad["kyber_last_resort"]["public_key"] = json!(ec_key(4));
    assert_eq!(
        srv.call("PUT", "/v1/keys", Some(&a.access), Some(bad))
            .await
            .0,
        400
    );
    // The first upload must be complete.
    let mut partial = signal_upload(&a, &identity, 1);
    partial.as_object_mut().unwrap().remove("signed_prekey");
    assert_eq!(
        srv.call("PUT", "/v1/keys", Some(&a.access), Some(partial))
            .await
            .1["error"],
        "incomplete_keys"
    );

    let (s, v) = srv
        .call(
            "PUT",
            "/v1/keys",
            Some(&a.access),
            Some(signal_upload(&a, &identity, 2)),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["device_id"], 1);
    assert_eq!(
        (v["prekeys"].clone(), v["kyber_prekeys"].clone()),
        (json!(2), json!(2))
    );

    // The identity can't be swapped later (a new identity means a new device).
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/keys",
            Some(&a.access),
            Some(signal_upload(&a, &ec_key(9), 0)),
        )
        .await;
    assert_eq!(
        (s, v["error"].clone()),
        (StatusCode::CONFLICT, json!("identity_mismatch"))
    );

    // Strangers get nothing; connections get a bundle.
    assert_eq!(
        srv.get(&format!("/v1/keys/{}", a.name), &stranger.access)
            .await
            .0,
        404
    );
    assert_eq!(
        srv.get(&format!("/v1/keys/{}", b.name), &a.access).await.1["error"],
        "no_keys"
    );
    let (s, v) = srv.get(&format!("/v1/keys/{}", a.name), &b.access).await;
    assert_eq!(s, 200, "{v}");
    let d = &v["devices"][0];
    assert_eq!(d["identity_key"], json!(identity));
    assert_eq!(
        d["device_key"],
        json!(b64(a.key.verifying_key().as_bytes()))
    );
    assert_eq!(d["registration_id"], 1234);
    // B can check the identity binding without trusting the server.
    let sigb: [u8; 64] =
        sky_server::crypto::unb64_fixed(d["identity_signature"].as_str().unwrap()).unwrap();
    assert!(sky_server::crypto::verify_ed25519(
        a.key.verifying_key().as_bytes(),
        &msg(&["signal-id", &a.device, &identity]),
        &sigb
    ));
}

#[tokio::test]
async fn one_time_prekeys_are_never_handed_out_twice() {
    let srv = server().await;
    let (a, b) = pair_bare(&srv).await;
    srv.call(
        "PUT",
        "/v1/keys",
        Some(&a.access),
        Some(signal_upload(&a, &ec_key(1), 2)),
    )
    .await;
    let mut seen = vec![];
    for _ in 0..2 {
        let (_, v) = srv.get(&format!("/v1/keys/{}", a.name), &b.access).await;
        let d = &v["devices"][0];
        seen.push((d["prekey"]["id"].clone(), d["kyber_prekey"]["id"].clone()));
    }
    assert_eq!(seen, vec![(json!(1), json!(101)), (json!(2), json!(102))]);
    // Run out: no EC one-time key, and the last-resort Kyber key instead.
    let (_, v) = srv.get(&format!("/v1/keys/{}", a.name), &b.access).await;
    let d = &v["devices"][0];
    assert!(d.get("prekey").is_none(), "{d}");
    assert_eq!(d["kyber_prekey"]["id"], 1);
    assert_eq!(
        srv.get("/v1/keys/count", &a.access).await.1,
        json!({ "prekeys": 0, "kyber_prekeys": 0, "registered": true })
    );
    // Top up without resending the identity's other keys.
    let mut top = signal_upload(&a, &ec_key(1), 3);
    top.as_object_mut().unwrap().remove("signed_prekey");
    top.as_object_mut().unwrap().remove("kyber_last_resort");
    let (s, v) = srv
        .call("PUT", "/v1/keys", Some(&a.access), Some(top))
        .await;
    assert_eq!((s, v["prekeys"].clone()), (StatusCode::OK, json!(3)));
    // RLS: B can't read A's stored prekeys directly.
    let idb = sqlx::query_scalar::<_, uuid::Uuid>("SELECT id FROM accounts WHERE username = $1")
        .bind(&b.name)
        .fetch_one(&srv.db)
        .await
        .unwrap();
    let mut tx = sky_server::db::begin_as(&srv.db, idb).await.unwrap();
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM signal_prekeys")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n, 0);
}

#[tokio::test]
async fn relay_delivers_live_then_forgets_on_ack() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let stranger = register(&srv, "rst").await;
    let mut wa = ws(&srv, &a.access).await;
    let mut wb = ws(&srv, &b.access).await;

    assert_eq!(
        send(&srv, &stranger, &b.name, "message", b"x", 60).await.0,
        404,
        "strangers can't message"
    );
    let (s, v) = send(&srv, &a, &b.name, "message", b"ciphertext-1", 3600).await;
    assert_eq!(s, 200, "{v}");
    let id = v["id"].as_str().unwrap().to_owned();

    let f = next(&mut wb).await.expect("pushed live");
    assert_eq!(
        (f["type"].clone(), f["from"].clone(), f["kind"].clone()),
        (json!("envelope"), json!(a.name), json!("message"))
    );
    assert_eq!(f["body"], json!(b64(b"ciphertext-1")));
    assert!(f["expires_at"].as_i64().unwrap() - f["sent_at"].as_i64().unwrap() >= 3_599_000);

    // Still queued until acknowledged; the sender can't read it back.
    assert_eq!(
        srv.get("/v1/messages", &b.access).await.1["envelopes"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        srv.get("/v1/messages", &a.access).await.1["envelopes"],
        json!([])
    );

    wb.send(WsMsg::Text(
        json!({ "type": "ack", "ids": [id] }).to_string().into(),
    ))
    .await
    .unwrap();
    let d = next(&mut wa).await.expect("delivered signal");
    assert_eq!(
        (d["type"].clone(), d["id"].clone()),
        (json!("delivered"), json!(id))
    );
    assert_eq!(
        srv.get("/v1/messages", &b.access).await.1["envelopes"],
        json!([]),
        "gone after ack"
    );

    // Offline recipient: stays queued, fetched later, acked over REST.
    drop(wb);
    send(&srv, &a, &b.name, "message", b"later", 3600).await;
    let (_, v) = srv.get("/v1/messages", &b.access).await;
    let later = v["envelopes"][0]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        srv.post(
            "/v1/messages/ack",
            Some(&b.access),
            json!({ "ids": [later] })
        )
        .await
        .1["deleted"],
        1
    );
}

#[tokio::test]
async fn relay_rejects_bad_sizes_ttls_and_unauthenticated_sockets() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    assert_eq!(
        send(&srv, &a, &b.name, "message", b"x", 4).await.0,
        400,
        "below 5 s"
    );
    assert_eq!(
        send(&srv, &a, &b.name, "message", b"x", 7 * 24 * 3600 + 1)
            .await
            .0,
        400,
        "above 7 days"
    );
    assert_eq!(
        send(&srv, &a, &b.name, "message", &vec![0u8; 64 * 1024 + 1], 60)
            .await
            .0,
        400
    );
    assert_eq!(
        send(&srv, &a, &b.name, "message", &vec![0u8; 64 * 1024], 60)
            .await
            .0,
        200
    );
    assert_eq!(send(&srv, &a, &b.name, "plaintext", b"x", 60).await.0, 400);

    let url = srv.base.replace("http://", "ws://") + "/v1/ws";
    let (mut s, _) = tokio_tungstenite::connect_async(url.clone()).await.unwrap();
    s.send(WsMsg::Text(
        json!({ "type": "auth", "token": "sky_at_forged" })
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    assert_eq!(next(&mut s).await.unwrap()["error"], "unauthorized");
    let (mut s, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    s.send(WsMsg::Text(json!({ "type": "ping" }).to_string().into()))
        .await
        .unwrap();
    assert_eq!(next(&mut s).await.unwrap()["error"], "auth_required");
}

#[tokio::test]
async fn expired_envelopes_are_never_delivered_and_are_purged() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    send(&srv, &a, &b.name, "message", b"fleeting", 5).await;
    assert_eq!(
        srv.get("/v1/messages", &b.access).await.1["envelopes"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    tokio::time::sleep(std::time::Duration::from_millis(5200)).await;
    assert_eq!(
        srv.get("/v1/messages", &b.access).await.1["envelopes"],
        json!([])
    );
    sky_server::sweep(&srv.db).await.unwrap();
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM envelopes WHERE expires_at <= now()")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(left, 0, "purged from the database, not just hidden");
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn ghost_mode_receipts_and_typing_need_both_sides() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let mut wa = ws(&srv, &a.access).await;
    let mut wb = ws(&srv, &b.access).await;

    // Defaults: nothing allowed. A receipt is silently dropped, typing isn't forwarded.
    let (s, v) = send(&srv, &b, &a.name, "receipt", b"r1", 3600).await;
    assert_eq!((s, v.get("id").is_none()), (StatusCode::OK, true));
    wb.send(WsMsg::Text(
        json!({ "type": "typing", "to": a.name, "on": true })
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    assert!(next(&mut wa).await.is_none(), "nothing reaches A");

    // Only one side allows it: still nothing.
    grant(&srv, &b, &a.name, true, true, false).await;
    send(&srv, &b, &a.name, "receipt", b"r2", 3600).await;
    wb.send(WsMsg::Text(
        json!({ "type": "typing", "to": a.name, "on": true })
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    assert!(next(&mut wa).await.is_none());

    // Both sides: receipts and typing flow.
    grant(&srv, &a, &b.name, true, true, false).await;
    send(&srv, &b, &a.name, "receipt", b"r3", 3600).await;
    let r = next(&mut wa).await.unwrap();
    assert_eq!(
        (r["kind"].clone(), r["body"].clone()),
        (json!("receipt"), json!(b64(b"r3")))
    );
    wb.send(WsMsg::Text(
        json!({ "type": "typing", "to": a.name, "on": true })
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    let t = next(&mut wa).await.unwrap();
    assert_eq!(
        (t["type"].clone(), t["from"].clone(), t["on"].clone()),
        (json!("typing"), json!(b.name), json!(true))
    );
    assert_eq!(
        srv.get("/v1/messages", &a.access).await.1["envelopes"]
            .as_array()
            .unwrap()
            .len(),
        1,
        "only the allowed receipt was stored"
    );

    // Removing the connection wipes the grants.
    srv.call(
        "DELETE",
        &format!("/v1/connections/{}", a.name),
        Some(&b.access),
        None,
    )
    .await;
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM ghost_grants g JOIN accounts a ON a.id = g.owner WHERE a.username = ANY($1)")
        .bind(vec![a.name.clone(), b.name.clone()])
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n, 0);
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn active_status_only_for_close_circle_and_only_while_connected() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    assert_eq!(
        srv.get("/v1/active", &a.access).await.1["active"],
        json!([])
    );
    let wb = ws(&srv, &b.access).await;
    assert_eq!(
        srv.get("/v1/active", &a.access).await.1["active"],
        json!([]),
        "online but A isn't in B's Close Circle"
    );
    grant(&srv, &b, &a.name, false, false, true).await;
    assert_eq!(
        srv.get("/v1/active", &a.access).await.1["active"],
        json!([b.name])
    );
    assert_eq!(
        srv.get("/v1/active", &b.access).await.1["active"],
        json!([]),
        "not reciprocal: A didn't add B"
    );
    drop(wb);
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(
        srv.get("/v1/active", &a.access).await.1["active"],
        json!([]),
        "gone the moment B leaves"
    );
}

#[tokio::test]
async fn encrypted_blobs_reach_only_the_two_parties() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let c = register(&srv, "bc").await;
    let put = |to: String, data: Vec<u8>| {
        srv.http
            .post(format!("{}/v1/blobs?to={to}&ttl=3600", srv.base))
            .bearer_auth(&a.access)
            .body(data)
            .send()
    };
    let r = put(b.name.clone(), b"opaque-voice".to_vec()).await.unwrap();
    assert_eq!(r.status(), 200);
    let id = r.json::<Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    for (who, code) in [(&b, 200), (&a, 200), (&c, 404)] {
        let (s, _) = open_blob(&srv, who, &id).await;
        assert_eq!(s, code);
        if code == 200 {
            let r = fetch_blob(&srv, who, &id).await;
            assert_eq!(r.status(), 200);
            assert_eq!(r.headers()["cache-control"], "no-store");
            assert_eq!(&r.bytes().await.unwrap()[..], b"opaque-voice");
        }
    }
    assert_eq!(
        put(c.name.clone(), b"x".to_vec()).await.unwrap().status(),
        404,
        "strangers can't receive"
    );
    assert_eq!(
        put(b.name.clone(), vec![0u8; 16 * 1024 * 1024 + 1])
            .await
            .unwrap()
            .status(),
        413
    );
}

#[tokio::test]
async fn recovery_closes_the_old_phones_socket() {
    let srv = server().await;
    let (a, _b) = pair(&srv).await;
    let mut old = ws(&srv, &a.access).await;
    let (s, _, _) = recover(&srv, &a.name, &a.recovery, None).await;
    assert_eq!(s, 200);
    assert_eq!(next(&mut old).await.unwrap()["type"], "revoked");
}

#[tokio::test]
async fn rls_keeps_envelopes_from_their_own_sender() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    send(&srv, &a, &b.name, "message", b"secret-ish", 3600).await;
    let id_of = |n: String| {
        let db = srv.db.clone();
        async move {
            sqlx::query_scalar::<_, uuid::Uuid>("SELECT id FROM accounts WHERE username = $1")
                .bind(n)
                .fetch_one(&db)
                .await
                .unwrap()
        }
    };
    let (ida, idb) = (id_of(a.name.clone()).await, id_of(b.name.clone()).await);
    let mut tx = sky_server::db::begin_as(&srv.db, ida).await.unwrap();
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM envelopes")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(seen, 0, "sender can't read what it queued");
    let forged = sqlx::query("INSERT INTO envelopes (id, recipient, sender, kind, body, expires_at) VALUES ($1, $2, $2, 'message', 'x', now())")
        .bind(uuid::Uuid::new_v4())
        .bind(ida)
        .execute(&mut *tx)
        .await;
    assert!(forged.is_ok(), "own row is fine");
    let spoof = sqlx::query("INSERT INTO envelopes (id, recipient, sender, kind, body, expires_at) VALUES ($1, $2, $3, 'message', 'x', now())")
        .bind(uuid::Uuid::new_v4())
        .bind(ida)
        .bind(idb)
        .execute(&mut *tx)
        .await;
    assert!(spoof.is_err(), "can't send as someone else");
    tx.rollback().await.unwrap();
}

async fn delete_account(srv: &Srv, u: &User) -> StatusCode {
    let (cid, nonce) = srv.challenge("delete").await;
    let sig = b64(&u.key.sign(&msg(&["delete", &nonce, &u.device])).to_bytes());
    srv.call(
        "DELETE",
        "/v1/me",
        Some(&u.access),
        Some(json!({ "challenge_id": cid, "signature": sig })),
    )
    .await
    .0
}

#[tokio::test]
async fn strangers_cannot_lock_the_owner_out_of_recovery() {
    let srv = server().await;
    let salt = b64(&[3u8; 16]);
    let pin = b64(&[5u8; 32]);
    let name = uname("lockout");
    let u = register_with(&srv, &name, Some(json!({ "salt": salt, "verifier": pin }))).await;
    // A stranger who only knows the username hammers recovery with made-up keys.
    for i in 0..8u8 {
        let (s, _, _) = recover(&srv, &name, &[i; 32], Some(pin.clone())).await;
        assert!(s == 403 || s == 429, "{s}");
    }
    // The real owner can still restore immediately.
    let (s, v, _) = recover(&srv, &name, &u.recovery, Some(pin)).await;
    assert_eq!(s, 200, "{v}");
}

#[tokio::test]
async fn registration_lock_changes_need_the_current_pin() {
    let srv = server().await;
    let pin = b64(&[11u8; 32]);
    let name = uname("lockchg");
    let u = register_with(
        &srv,
        &name,
        Some(json!({ "salt": b64(&[1u8; 16]), "verifier": pin })),
    )
    .await;
    let path = "/v1/me/registration-lock";

    // No PIN, or the wrong one: refused, and the lock stays on.
    let (s, v) = srv
        .call("DELETE", path, Some(&u.access), Some(json!({})))
        .await;
    assert_eq!(
        (s, v["error"].clone()),
        (StatusCode::BAD_REQUEST, json!("pin_required"))
    );
    let (s, _) = srv
        .call(
            "PUT",
            path,
            Some(&u.access),
            Some(json!({ "salt": b64(&[2u8; 16]), "verifier": b64(&[12u8; 32]) })),
        )
        .await;
    assert_eq!(s, 400, "changing without the current PIN is refused");
    let (s, v) = srv
        .call(
            "DELETE",
            path,
            Some(&u.access),
            Some(json!({ "current_verifier": b64(&[0u8; 32]) })),
        )
        .await;
    assert_eq!(
        (s, v["error"].clone()),
        (StatusCode::FORBIDDEN, json!("wrong_pin"))
    );
    assert_eq!(
        srv.get("/v1/me", &u.access).await.1["registration_lock"],
        true
    );

    // Wrong PINs share the restore backoff: even the right PIN waits now.
    let (s, _) = srv
        .call(
            "DELETE",
            path,
            Some(&u.access),
            Some(json!({ "current_verifier": pin })),
        )
        .await;
    assert_eq!(s, 429);
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;

    // Right PIN → change works; then the new PIN is needed to turn it off.
    let new_pin = b64(&[12u8; 32]);
    let (s, v) = srv
        .call(
            "PUT",
            path,
            Some(&u.access),
            Some(json!({ "salt": b64(&[2u8; 16]), "verifier": new_pin, "current_verifier": pin })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    let (s, _) = srv
        .call(
            "DELETE",
            path,
            Some(&u.access),
            Some(json!({ "current_verifier": new_pin })),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(
        srv.get("/v1/me", &u.access).await.1["registration_lock"],
        false
    );

    // With no lock, setting one needs no PIN.
    let (s, _) = srv
        .call(
            "PUT",
            path,
            Some(&u.access),
            Some(json!({ "salt": b64(&[4u8; 16]), "verifier": pin })),
        )
        .await;
    assert_eq!(s, 200);
}

async fn params_from(srv: &Srv, forwarded: &str) -> StatusCode {
    srv.http
        .post(format!("{}/v1/recovery/params", srv.base))
        .header("x-forwarded-for", forwarded)
        .json(&json!({ "username": "nobody_here" }))
        .send()
        .await
        .unwrap()
        .status()
}

#[tokio::test]
async fn rate_limits_use_the_real_client_behind_a_trusted_proxy() {
    // Behind Caddy on 127.0.0.1: each client gets its own budget (30/hour here).
    let srv = server_with(vec!["127.0.0.1".parse().unwrap()]).await;
    for _ in 0..30 {
        assert_eq!(params_from(&srv, "203.0.113.7").await, 200);
    }
    assert_eq!(params_from(&srv, "203.0.113.7").await, 429);
    assert_eq!(
        params_from(&srv, "203.0.113.8").await,
        200,
        "another client is unaffected"
    );
    // Only the entry the proxy appended (the last) counts; a client-supplied one is ignored.
    assert_eq!(params_from(&srv, "198.51.100.1, 203.0.113.7").await, 429);

    // Without a trusted proxy, X-Forwarded-For is ignored entirely (can't be spoofed).
    let srv = server().await;
    for i in 0..30 {
        assert_eq!(params_from(&srv, &format!("192.0.2.{i}")).await, 200);
    }
    assert_eq!(params_from(&srv, "192.0.2.200").await, 429);
}

#[tokio::test]
async fn sends_must_name_the_recipients_live_devices() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let post = |devices: Value| {
        srv.post(
            "/v1/messages",
            Some(&a.access),
            json!({ "to": b.name, "kind": "message", "body": b64(b"x"), "ttl": 60, "devices": devices }),
        )
    };
    let (s, v) = post(json!([2])).await;
    assert_eq!(
        (s, v["error"].clone(), v["devices"].clone()),
        (StatusCode::CONFLICT, json!("device_mismatch"), json!([1]))
    );
    assert_eq!(
        post(json!([1, 1])).await.0,
        StatusCode::CONFLICT,
        "duplicates are refused"
    );
    assert_eq!(post(json!([])).await.0, StatusCode::CONFLICT);
    assert_eq!(post(json!([1])).await.0, StatusCode::OK);

    // After B restores on a new phone, the old device is gone and the new one is 2.
    let (s, v, new_key) = recover(&srv, &b.name, &b.recovery, None).await;
    assert_eq!(s, 200, "{v}");
    let b2 = User {
        name: b.name.clone(),
        key: new_key,
        recovery: b.recovery,
        device: v["device_id"].as_str().unwrap().into(),
        access: v["access_token"].as_str().unwrap().into(),
        refresh: v["refresh_token"].as_str().unwrap().into(),
        sky_id: b.sky_id.clone(),
    };
    assert_eq!(
        post(json!([1])).await.1["error"],
        "no_keys",
        "new phone hasn't published keys yet"
    );
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/keys",
            Some(&b2.access),
            Some(signal_upload(&b2, &ec_key(8), 1)),
        )
        .await;
    assert_eq!(
        (s, v["device_id"].clone()),
        (StatusCode::OK, json!(2)),
        "{v}"
    );
    let (s, v) = post(json!([1])).await;
    assert_eq!(
        (s, v["devices"].clone()),
        (StatusCode::CONFLICT, json!([2]))
    );
    assert_eq!(post(json!([2])).await.0, StatusCode::OK);
}

#[tokio::test]
async fn a_full_batch_of_prekeys_fits_in_one_upload() {
    let srv = server().await;
    let (a, _) = pair_bare(&srv).await;
    let mut body = signal_upload(&a, &ec_key(1), 100);
    assert!(body.to_string().len() > 200 * 1024, "realistic size");
    let (s, v) = srv
        .call("PUT", "/v1/keys", Some(&a.access), Some(body.clone()))
        .await;
    assert_eq!(
        (s, v["kyber_prekeys"].clone()),
        (StatusCode::OK, json!(100)),
        "{v}"
    );
    // One more than a batch is refused.
    body["prekeys"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "id": 999, "public_key": ec_key(9) }));
    assert_eq!(
        srv.call("PUT", "/v1/keys", Some(&a.access), Some(body))
            .await
            .1["error"],
        "too_many_keys"
    );
}

// ---- Phase 4: linked devices --------------------------------------------------------

/// Link a new device to `u`'s account through the QR flow; returns it signed in.
async fn link_device(srv: &Srv, u: &User, name: &str) -> User {
    let key = new_key();
    let pk = b64(key.verifying_key().as_bytes());
    let (s, v) = srv
        .post(
            "/v1/links",
            None,
            json!({ "device_public_key": pk, "name": name }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    let link = v["link_id"].as_str().unwrap().to_owned();
    let poll = v["poll_token"].as_str().unwrap().to_owned();
    let (s, v) = srv
        .call("GET", &format!("/v1/links/{link}?token={poll}"), None, None)
        .await;
    assert_eq!((s.as_u16(), v["status"].as_str()), (200, Some("pending")));
    // The approving device sees the name first, only with the QR's device key.
    let (s, v) = srv
        .get(&format!("/v1/links/{link}/info?d={pk}"), &u.access)
        .await;
    assert_eq!((s.as_u16(), v["name"].as_str()), (200, Some(name)));
    let other = b64(new_key().verifying_key().as_bytes());
    let (s, _) = srv
        .get(&format!("/v1/links/{link}/info?d={other}"), &u.access)
        .await;
    assert_eq!(s, 404);
    let sig = b64(&u.key.sign(&msg(&["link", &link, &pk])).to_bytes());
    let (s, v) = srv
        .post(
            &format!("/v1/links/{link}/approve"),
            Some(&u.access),
            json!({ "device_public_key": pk, "signature": sig, "sealed": b64(b"opaque-sealed-payload") }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    let (s, v) = srv
        .call("GET", &format!("/v1/links/{link}?token={poll}"), None, None)
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["status"], "approved");
    assert_eq!(v["sealed"], b64(b"opaque-sealed-payload"));
    let device = v["device_id"].as_str().unwrap().to_owned();
    // Handed over once: the link is gone now.
    assert_eq!(
        srv.call("GET", &format!("/v1/links/{link}?token={poll}"), None, None)
            .await
            .0,
        404
    );
    let (cid, nonce) = srv.challenge("login").await;
    let sig = b64(&key.sign(&msg(&["login", &nonce, &device])).to_bytes());
    let (s, v) = srv
        .post(
            "/v1/auth/session",
            None,
            json!({ "device_id": device, "challenge_id": cid, "signature": sig }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    User {
        name: u.name.clone(),
        key,
        recovery: u.recovery,
        device,
        access: v["access_token"].as_str().unwrap().into(),
        refresh: v["refresh_token"].as_str().unwrap().into(),
        sky_id: u.sky_id.clone(),
    }
}

#[tokio::test]
async fn linking_needs_the_existing_device_and_the_qr_key() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let mut wa = ws(&srv, &a.access).await;
    let a2 = link_device(&srv, &a, "Work tablet").await;
    // Every device of the account hears about it.
    let ev = next(&mut wa).await.unwrap();
    assert_eq!(
        (
            ev["type"].as_str(),
            ev["kind"].as_str(),
            ev["device_name"].as_str()
        ),
        (Some("security"), Some("device_linked"), Some("Work tablet"))
    );
    let (_, v) = srv.get("/v1/devices", &a2.access).await;
    let devs = v["devices"].as_array().unwrap();
    assert_eq!(devs.len(), 2);
    assert!(
        devs.iter()
            .any(|d| d["current"] == true && d["name"] == "Work tablet" && d["linked"] == true)
    );
    let (_, v) = srv.get("/v1/security-events", &a.access).await;
    assert_eq!(v["events"][0]["kind"], "device_linked");

    // Someone else can't approve with a different key, or with a forged signature.
    let key = new_key();
    let pk = b64(key.verifying_key().as_bytes());
    let v = srv
        .post(
            "/v1/links",
            None,
            json!({ "device_public_key": pk, "name": "x" }),
        )
        .await
        .1;
    let link = v["link_id"].as_str().unwrap().to_owned();
    let other = b64(new_key().verifying_key().as_bytes());
    let sig = b64(&a.key.sign(&msg(&["link", &link, &other])).to_bytes());
    let (s, v) = srv
        .post(
            &format!("/v1/links/{link}/approve"),
            Some(&a.access),
            json!({ "device_public_key": other, "signature": sig, "sealed": b64(b"x") }),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (400, Some("key_mismatch"))
    );
    let sig = b64(&b.key.sign(&msg(&["link", &link, &pk])).to_bytes());
    let (s, _) = srv
        .post(
            &format!("/v1/links/{link}/approve"),
            Some(&a.access),
            json!({ "device_public_key": pk, "signature": sig, "sealed": b64(b"x") }),
        )
        .await;
    assert_eq!(s, 400, "signed by someone else's key");
    // A wrong poll token reveals nothing.
    assert_eq!(
        srv.call("GET", &format!("/v1/links/{link}?token=nope"), None, None)
            .await
            .0,
        404
    );
}

#[tokio::test]
async fn linked_devices_share_the_identity_and_each_get_every_message() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let b2 = link_device(&srv, &b, "Laptop").await;
    // A different Signal identity on a linked device is refused.
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/keys",
            Some(&b2.access),
            Some(signal_upload(&b2, &ec_key(9), 1)),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (409, Some("identity_mismatch"))
    );
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/keys",
            Some(&b2.access),
            Some(signal_upload(&b2, &ec_key(7), 1)),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["device_id"], 2);

    // A's old device list is stale now.
    let (s, v) = send(&srv, &a, &b.name, "message", b"x", 60).await;
    assert_eq!((s.as_u16(), v["devices"].clone()), (409, json!([1, 2])));
    let mut w1 = ws(&srv, &b.access).await;
    let mut w2 = ws(&srv, &b2.access).await;
    let (s, v) = srv.post("/v1/messages", Some(&a.access),
        json!({ "to": b.name, "kind": "message", "body": b64(b"both"), "ttl": 60, "devices": [1, 2] })).await;
    assert_eq!(s, 200, "{v}");
    let id = v["id"].as_str().unwrap().to_owned();
    assert_eq!(next(&mut w1).await.unwrap()["id"], id.as_str());
    assert_eq!(next(&mut w2).await.unwrap()["id"], id.as_str());
    // Phone 1 acks; phone 2 still has it until it acks too.
    srv.post("/v1/messages/ack", Some(&b.access), json!({ "ids": [id] }))
        .await;
    assert_eq!(
        srv.get("/v1/messages", &b.access).await.1["envelopes"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        srv.get("/v1/messages", &b2.access).await.1["envelopes"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    srv.post("/v1/messages/ack", Some(&b2.access), json!({ "ids": [id] }))
        .await;
    assert_eq!(
        srv.get("/v1/messages", &b2.access).await.1["envelopes"]
            .as_array()
            .unwrap()
            .len(),
        0
    );

    // Syncing to my own other device: allowed, never to the sending device itself.
    let (_, v) = srv.get(&format!("/v1/keys/{}", b.name), &b.access).await;
    let ids: Vec<i64> = v["devices"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["device_id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, vec![2]);
    let (s, v) = srv.post("/v1/messages", Some(&b.access),
        json!({ "to": b.name, "kind": "message", "body": b64(b"sent transcript"), "ttl": 60, "devices": [2] })).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(
        next(&mut w2).await.unwrap()["body"],
        b64(b"sent transcript")
    );
    assert_eq!(
        srv.get("/v1/messages", &b.access).await.1["envelopes"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    // Receipts to myself are pointless and dropped.
    let (s, v) = srv.post("/v1/messages", Some(&b.access),
        json!({ "to": b.name, "kind": "receipt", "body": b64(b"r"), "ttl": 60, "devices": [2] })).await;
    assert_eq!((s.as_u16(), v.get("id").is_none()), (200, true));
}

#[tokio::test]
async fn revoking_a_device_needs_a_fresh_signature_and_cuts_it_off() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let b2 = link_device(&srv, &b, "Old phone").await;
    srv.call(
        "PUT",
        "/v1/keys",
        Some(&b2.access),
        Some(signal_upload(&b2, &ec_key(7), 1)),
    )
    .await;
    let mut w2 = ws(&srv, &b2.access).await;
    let mut w1 = ws(&srv, &b.access).await;
    // A message waiting only for the old phone.
    srv.post(
        "/v1/messages",
        Some(&a.access),
        json!({ "to": b.name, "kind": "message", "body": b64(b"q"), "ttl": 60, "devices": [1, 2] }),
    )
    .await;
    let id = next(&mut w1).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    srv.post("/v1/messages/ack", Some(&b.access), json!({ "ids": [id] }))
        .await;

    let (cid, nonce) = srv.challenge("revoke").await;
    let bad = b64(&b.key.sign(&msg(&["revoke", &nonce, &b.device])).to_bytes());
    let (s, _) = srv
        .call(
            "DELETE",
            &format!("/v1/devices/{}", b2.device),
            Some(&b.access),
            Some(json!({ "challenge_id": cid, "signature": bad })),
        )
        .await;
    assert_eq!(s, 400, "signature over another device");
    let (cid, nonce) = srv.challenge("revoke").await;
    let sig = b64(&b.key.sign(&msg(&["revoke", &nonce, &b2.device])).to_bytes());
    let (s, v) = srv
        .call(
            "DELETE",
            &format!("/v1/devices/{}", b2.device),
            Some(&b.access),
            Some(json!({ "challenge_id": cid, "signature": sig })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(next(&mut w1).await.unwrap()["kind"], "device_revoked");
    // The old phone may still read frames already queued (the earlier envelope, the
    // "revoked" notice), then its socket closes.
    let mut closed = false;
    for _ in 0..5 {
        match next(&mut w2).await {
            None => {
                closed = true;
                break;
            }
            Some(f) => assert_ne!(f["type"], "security", "a revoked device hears nothing new"),
        }
    }
    assert!(closed, "the revoked device's socket is closed");
    assert_eq!(srv.get("/v1/me", &b2.access).await.0, 401);
    assert_eq!(
        srv.get("/v1/devices", &b.access).await.1["devices"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    // Its keys are gone and senders must drop it.
    let (s, v) = send(&srv, &a, &b.name, "message", b"x", 60).await;
    assert_eq!(s, 200, "{v}");
    // The envelope only it still needed is gone too.
    let mut c = <sqlx::PgConnection as sqlx::Connection>::connect(&owner_url())
        .await
        .unwrap();
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM envelopes WHERE id = $1::uuid")
        .bind(&id)
        .fetch_one(&mut c)
        .await
        .unwrap();
    assert_eq!(n, 0);
}

#[tokio::test]
async fn signing_out_revokes_the_device() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let b2 = link_device(&srv, &b, "Spare").await;
    srv.call(
        "PUT",
        "/v1/keys",
        Some(&b2.access),
        Some(signal_upload(&b2, &ec_key(7), 1)),
    )
    .await;
    assert_eq!(
        srv.post("/v1/auth/logout", Some(&b2.access), json!({}))
            .await
            .0,
        200
    );
    // Nobody keeps encrypting for a device that wiped its keys.
    let (s, v) = send(&srv, &a, &b.name, "message", b"x", 60).await;
    assert_eq!(s, 200, "{v}");
    let (cid, nonce) = srv.challenge("login").await;
    let sig = b64(&b2.key.sign(&msg(&["login", &nonce, &b2.device])).to_bytes());
    let (s, _) = srv
        .post(
            "/v1/auth/session",
            None,
            json!({ "device_id": b2.device, "challenge_id": cid, "signature": sig }),
        )
        .await;
    assert_eq!(s, 401);
}

#[tokio::test]
async fn at_most_five_devices() {
    let srv = server().await;
    let u = register(&srv, "five").await;
    for i in 0..4 {
        link_device(&srv, &u, &format!("d{i}")).await;
    }
    let key = new_key();
    let pk = b64(key.verifying_key().as_bytes());
    let v = srv
        .post(
            "/v1/links",
            None,
            json!({ "device_public_key": pk, "name": "sixth" }),
        )
        .await
        .1;
    let link = v["link_id"].as_str().unwrap().to_owned();
    let sig = b64(&u.key.sign(&msg(&["link", &link, &pk])).to_bytes());
    let (s, v) = srv
        .post(
            &format!("/v1/links/{link}/approve"),
            Some(&u.access),
            json!({ "device_public_key": pk, "signature": sig, "sealed": b64(b"x") }),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (409, Some("too_many_devices"))
    );
}

#[tokio::test]
async fn sender_certificates_name_the_device_and_validate_against_the_root() {
    use libsignal_protocol::{PublicKey, SenderCertificate, Timestamp};
    let srv = server().await;
    let (a, _b) = pair(&srv).await;
    let (s, v) = srv.get("/v1/certificate", &a.access).await;
    assert_eq!(s, 200, "{v}");
    let cert = SenderCertificate::deserialize(&unb64(v["certificate"].as_str().unwrap())).unwrap();
    let root = PublicKey::deserialize(&unb64(v["trust_root"].as_str().unwrap())).unwrap();
    let exp = v["expires_at"].as_u64().unwrap();
    assert!(
        cert.validate(&root, Timestamp::from_epoch_millis(exp - 1000))
            .unwrap()
    );
    assert!(
        !cert
            .validate(&root, Timestamp::from_epoch_millis(exp + 1))
            .unwrap()
    );
    assert_eq!(cert.sender_uuid().unwrap(), a.name);
    assert_eq!(u32::from(cert.sender_device_id().unwrap()), 1);
    assert_eq!(b64(&cert.key().unwrap().serialize()), ec_key(7));

    // No Signal keys yet: nothing to certify.
    let c = register(&srv, "nc").await;
    assert_eq!(srv.get("/v1/certificate", &c.access).await.0, 409);
    let (s, _) = srv.call("GET", "/v1/certificate", None, None).await;
    assert_eq!(s, 401);
}

async fn sealed(srv: &Srv, key: Option<&[u8]>, to: &str, devices: Value) -> (StatusCode, Value) {
    let mut r = srv
        .http
        .post(format!("{}/v1/messages/sealed", srv.base))
        .json(&json!({ "to": to, "body": b64(b"sealed"), "ttl": 60, "devices": devices }));
    if let Some(k) = key {
        r = r.header("Unidentified-Access-Key", b64(k));
    }
    let res = r.send().await.unwrap();
    let s = res.status();
    (s, res.json().await.unwrap_or(Value::Null))
}

#[tokio::test]
async fn sealed_sends_need_the_recipients_access_key_and_carry_no_sender() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let key = [7u8; 16];
    // No access key set yet: refused like any wrong key.
    assert_eq!(sealed(&srv, Some(&key), &b.name, json!([1])).await.0, 401);
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/access-key",
            Some(&b.access),
            Some(json!({ "key": b64(&key) })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    let (s, _) = srv
        .call(
            "PUT",
            "/v1/access-key",
            Some(&b.access),
            Some(json!({ "key": b64(&[1u8; 8]) })),
        )
        .await;
    assert_eq!(s, 400);

    assert_eq!(sealed(&srv, None, &b.name, json!([1])).await.0, 401);
    assert_eq!(
        sealed(&srv, Some(&[8u8; 16]), &b.name, json!([1])).await.0,
        401
    );
    assert_eq!(
        sealed(&srv, Some(&key), "nobody.here", json!([1])).await.0,
        401
    );
    let (s, v) = sealed(&srv, Some(&key), &b.name, json!([1, 2])).await;
    assert_eq!((s.as_u16(), v["devices"].clone()), (409, json!([1])));

    let mut wb = ws(&srv, &b.access).await;
    let mut wa = ws(&srv, &a.access).await;
    let (s, v) = sealed(&srv, Some(&key), &b.name, json!([1])).await;
    assert_eq!(s, 200, "{v}");
    let id = v["id"].as_str().unwrap().to_owned();
    let f = next(&mut wb).await.unwrap();
    assert_eq!(
        (f["id"].as_str(), f["from"].clone()),
        (Some(id.as_str()), Value::Null)
    );
    let inbox = srv.get("/v1/messages", &b.access).await.1;
    assert_eq!(inbox["envelopes"][0]["from"], Value::Null);
    // The database row has no sender either (read in an elevated session, past RLS).
    let mut owner = <sqlx::PgConnection as sqlx::Connection>::connect(&owner_url())
        .await
        .unwrap();
    sqlx::query("SELECT set_config('sky.system', 'on', false)")
        .execute(&mut owner)
        .await
        .unwrap();
    let sender: Option<Option<uuid::Uuid>> =
        sqlx::query_scalar("SELECT sender FROM envelopes WHERE id = $1::uuid")
            .bind(&id)
            .fetch_optional(&mut owner)
            .await
            .unwrap();
    assert_eq!(sender, Some(None));
    // Acking a sealed envelope tells nobody.
    srv.post("/v1/messages/ack", Some(&b.access), json!({ "ids": [id] }))
        .await;
    assert!(next(&mut wa).await.is_none());

    // Rotating the key cuts off everyone holding the old one.
    srv.call(
        "PUT",
        "/v1/access-key",
        Some(&b.access),
        Some(json!({ "key": b64(&[9u8; 16]) })),
    )
    .await;
    assert_eq!(sealed(&srv, Some(&key), &b.name, json!([1])).await.0, 401);
    assert_eq!(
        sealed(&srv, Some(&[9u8; 16]), &b.name, json!([1])).await.0,
        200
    );
}

async fn open_blob(srv: &Srv, who: &User, id: &str) -> (StatusCode, Value) {
    srv.post(
        &format!("/v1/blobs/{id}/open"),
        Some(&who.access),
        json!({}),
    )
    .await
}

/// Open (uses a view) and fetch with the ticket.
async fn fetch_blob(srv: &Srv, who: &User, id: &str) -> reqwest::Response {
    let (s, v) = open_blob(srv, who, id).await;
    assert_eq!(s, 200, "{v}");
    fetch_with(
        srv,
        who,
        id,
        v["ticket"].as_str().unwrap(),
        v["ticket_expires"].as_i64().unwrap(),
    )
    .await
}

async fn fetch_with(srv: &Srv, who: &User, id: &str, t: &str, e: i64) -> reqwest::Response {
    srv.http
        .get(format!(
            "{}/v1/blobs/{id}?t={}&e={e}",
            srv.base,
            urlencode(t)
        ))
        .bearer_auth(&who.access)
        .send()
        .await
        .unwrap()
}

fn urlencode(s: &str) -> String {
    s.replace('+', "%2B")
        .replace('/', "%2F")
        .replace('=', "%3D")
}

async fn put_blob(srv: &Srv, from: &User, to: &str, views: Option<i16>) -> String {
    let q = views.map(|v| format!("&views={v}")).unwrap_or_default();
    let r = srv
        .http
        .post(format!("{}/v1/blobs?to={to}&ttl=3600{q}", srv.base))
        .bearer_auth(&from.access)
        .body(b"sealed-photo".to_vec())
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    r.json::<Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[tokio::test]
async fn view_limits_are_counted_by_the_server_and_the_last_view_deletes() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;

    // View once: the sender can't open it; the recipient gets exactly one look.
    let id = put_blob(&srv, &a, &b.name, Some(1)).await;
    assert_eq!(open_blob(&srv, &a, &id).await.0, 403);
    let (s, v) = open_blob(&srv, &b, &id).await;
    assert_eq!((s.as_u16(), v["views_left"].as_i64()), (200, Some(0)));
    let (t, e) = (
        v["ticket"].as_str().unwrap().to_owned(),
        v["ticket_expires"].as_i64().unwrap(),
    );
    // No view left to open again, even before the bytes are fetched.
    let (s, v) = open_blob(&srv, &b, &id).await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (409, Some("no_views_left"))
    );
    // The ticket only works for its blob, its account and its time.
    assert_eq!(fetch_with(&srv, &a, &id, &t, e).await.status(), 403);
    assert_eq!(fetch_with(&srv, &b, &id, &t, e + 1).await.status(), 403);
    let r = srv
        .http
        .get(format!("{}/v1/blobs/{id}", srv.base))
        .bearer_auth(&b.access)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 400, "no ticket, no bytes");
    let r = fetch_with(&srv, &b, &id, &t, e).await;
    assert_eq!(r.status(), 200);
    assert_eq!(&r.bytes().await.unwrap()[..], b"sealed-photo");
    // Served once, then gone from the server.
    assert_eq!(fetch_with(&srv, &b, &id, &t, e).await.status(), 404);
    assert_eq!(open_blob(&srv, &b, &id).await.0, 404);

    // Twice: two opens, then nothing.
    let id = put_blob(&srv, &a, &b.name, Some(2)).await;
    assert_eq!(fetch_blob(&srv, &b, &id).await.status(), 200);
    assert_eq!(fetch_blob(&srv, &b, &id).await.status(), 200);
    assert_eq!(open_blob(&srv, &b, &id).await.0, 404);

    // Unlimited: both sides, as often as they like, until expiry.
    let id = put_blob(&srv, &a, &b.name, None).await;
    for who in [&a, &b, &b, &a] {
        assert_eq!(fetch_blob(&srv, who, &id).await.status(), 200);
    }

    // Only 1, 2, 3, 5 or unlimited.
    let r = srv
        .http
        .post(format!(
            "{}/v1/blobs?to={}&ttl=60&views=4",
            srv.base, b.name
        ))
        .bearer_auth(&a.access)
        .body(b"x".to_vec())
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 400);

    // A forged or expired ticket is refused.
    let id = put_blob(&srv, &a, &b.name, None).await;
    let past = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64)
        - 1000;
    assert_eq!(
        fetch_with(&srv, &b, &id, &b64(&[0u8; 32]), past + 30_000)
            .await
            .status(),
        403
    );
    assert_eq!(
        fetch_with(&srv, &b, &id, &b64(&[0u8; 32]), past)
            .await
            .status(),
        403
    );
}

#[tokio::test]
async fn used_up_blobs_whose_ticket_was_never_redeemed_are_swept() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let id = put_blob(&srv, &a, &b.name, Some(1)).await;
    assert_eq!(open_blob(&srv, &b, &id).await.0, 200); // view used, bytes never fetched
    let mut owner = <sqlx::PgConnection as sqlx::Connection>::connect(&owner_url())
        .await
        .unwrap();
    sqlx::query("SELECT set_config('sky.system', 'on', false)")
        .execute(&mut owner)
        .await
        .unwrap();
    sqlx::query("UPDATE blobs SET opened_at = now() - interval '3 minutes' WHERE id = $1::uuid")
        .bind(&id)
        .execute(&mut owner)
        .await
        .unwrap();
    sky_server::sweep(&srv.db).await.unwrap();
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM blobs WHERE id = $1::uuid")
        .bind(&id)
        .fetch_one(&mut owner)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn the_sender_can_take_media_back_and_nobody_else_can() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let id = put_blob(&srv, &a, &b.name, None).await;
    let del = |who: &User| {
        srv.http
            .delete(format!("{}/v1/blobs/{id}", srv.base))
            .bearer_auth(&who.access)
            .send()
    };
    assert_eq!(
        del(&b).await.unwrap().status(),
        404,
        "the recipient can't delete"
    );
    assert_eq!(fetch_blob(&srv, &b, &id).await.status(), 200);
    assert_eq!(del(&a).await.unwrap().status(), 204);
    assert_eq!(open_blob(&srv, &b, &id).await.0, 404, "revoked");
    assert_eq!(del(&a).await.unwrap().status(), 404);
}

// ---- GIFs (proxied provider) ----

/// A stand-in for GIPHY: search/trending JSON and media, including hostile entries.
async fn mock_gif_provider() -> String {
    use axum::{Router, extract::Query, http::header, response::IntoResponse, routing::get};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = listener.local_addr().unwrap().to_string();
    let h = host.clone();
    let listing = move |Query(q): Query<std::collections::HashMap<String, String>>| {
        let h = h.clone();
        async move {
            assert_eq!(
                q.get("api_key").map(String::as_str),
                Some("test-key"),
                "the key is sent"
            );
            assert!(
                !q.keys().any(|k| k.contains("user") || k == "random_id"),
                "nothing about the user"
            );
            let img = |url: String, size: &str| json!({ "url": url, "width": "200", "height": "150", "size": size });
            axum::Json(json!({ "data": [
                { "id": "good1", "title": q.get("q").cloned().unwrap_or_else(|| "trending".into()),
                  "images": { "fixed_width": img(format!("http://{h}/media/good.gif"), "1000"), "fixed_width_small": img(format!("http://{h}/media/small.gif"), "500") } },
                { "id": "evil", "title": "x", "images": { "fixed_width": img("http://169.254.169.254/latest".into(), "10") } },
                { "id": "huge", "title": "x", "images": { "fixed_width": img(format!("http://{h}/media/huge.gif"), "99999999") } },
                { "id": "../x", "title": "x", "images": { "fixed_width": img(format!("http://{h}/media/good.gif"), "10") } },
                // Listed as small, but the media itself misbehaves:
                { "id": "redir", "title": "x", "images": { "fixed_width": img(format!("http://{h}/media/redirect"), "10") } },
                { "id": "html", "title": "x", "images": { "fixed_width": img(format!("http://{h}/media/html"), "10") } },
                { "id": "big", "title": "x", "images": { "fixed_width": img(format!("http://{h}/media/big.gif"), "10") } },
            ] }))
        }
    };
    let app = Router::new()
        .route("/v1/gifs/search", get(listing.clone()))
        .route("/v1/gifs/trending", get(listing))
        .route(
            "/media/good.gif",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/gif")],
                    b"GIF89a-good".to_vec(),
                )
            }),
        )
        .route(
            "/media/small.gif",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/gif")],
                    b"GIF89a-small".to_vec(),
                )
            }),
        )
        .route(
            "/media/html",
            get(|| async { ([(header::CONTENT_TYPE, "text/html")], "<script>") }),
        )
        .route(
            "/media/redirect",
            get(|| async {
                (
                    axum::http::StatusCode::FOUND,
                    [(header::LOCATION, "http://169.254.169.254/")],
                )
                    .into_response()
            }),
        )
        .route(
            "/media/big.gif",
            get(|| async { ([(header::CONTENT_TYPE, "image/gif")], vec![0u8; 1_900_000]) }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    host
}

#[tokio::test]
async fn gif_search_is_proxied_and_media_links_are_signed_and_fenced() {
    use sky_server::routes::gifs::Gifs;
    let host = mock_gif_provider().await;
    let srv = server_full(
        vec![],
        Some(Gifs::custom(
            format!("http://{host}"),
            "test-key".into(),
            vec![host.clone()],
            true,
        )),
    )
    .await;
    let a = register(&srv, "gf").await;
    let get = |path: String| {
        srv.http
            .get(format!("{}{path}", srv.base))
            .bearer_auth(&a.access)
            .send()
    };

    // Search: only well-formed results from the provider's media host survive.
    let r = get("/v1/gifs?q=happy%20cat".into()).await.unwrap();
    assert_eq!(r.status(), 200);
    let v: Value = r.json().await.unwrap();
    assert_eq!(v["attribution"], "Powered by GIPHY");
    let results = v["results"].as_array().unwrap();
    let ids: Vec<&str> = results.iter().map(|r| r["id"].as_str().unwrap()).collect();
    assert_eq!(
        ids,
        ["good1", "redir", "html", "big"],
        "off-host, oversized and odd ids are dropped"
    );
    assert_eq!(results[0]["title"], "happy cat");
    let full = results[0]["full"].as_str().unwrap().to_owned();
    assert!(
        !full.contains("giphy") && !full.contains(&host),
        "the URL is opaque to the app: {full}"
    );
    // Trending without a query.
    assert_eq!(get("/v1/gifs".into()).await.unwrap().status(), 200);
    assert_eq!(
        get(format!("/v1/gifs?q={}", "x".repeat(51)))
            .await
            .unwrap()
            .status(),
        400
    );

    // Media: signed links work; forged, re-pointed or off-host ones don't.
    let media = |t: String| get(format!("/v1/gifs/media?t={}", urlencode(&t)));
    let r = media(full.clone()).await.unwrap();
    assert_eq!(r.status(), 200);
    assert_eq!(r.headers()["content-type"], "image/gif");
    assert_eq!(r.headers()["cache-control"], "no-store");
    assert_eq!(&r.bytes().await.unwrap()[..], b"GIF89a-good");
    let (_, mac) = full.split_once('.').unwrap();
    let forged = format!(
        "{}.{mac}",
        b64(format!("http://{host}/media/small.gif").as_bytes())
    );
    assert_eq!(media(forged).await.unwrap().status(), 403);
    assert_eq!(media("junk".into()).await.unwrap().status(), 403);
    // Signed but misbehaving media fails closed: no redirect is followed, no non-image is
    // passed on, nothing over the size cap.
    for (i, why) in [(1, "redirect"), (2, "not an image"), (3, "too big")] {
        let t = results[i]["full"].as_str().unwrap().to_owned();
        assert_eq!(media(t).await.unwrap().status(), 503, "{why}");
    }
    let unauth = srv
        .http
        .get(format!("{}/v1/gifs?q=x", srv.base))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), 401);
}

#[tokio::test]
async fn gifs_answer_not_configured_without_a_provider_key() {
    let srv = server().await;
    let a = register(&srv, "gn").await;
    let r = srv
        .http
        .get(format!("{}/v1/gifs?q=x", srv.base))
        .bearer_auth(&a.access)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 503);
    assert_eq!(
        r.json::<Value>().await.unwrap()["error"],
        "gifs_not_configured"
    );
}

#[tokio::test]
async fn attachments_up_to_16_mib_within_a_per_account_quota() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let put = |data: Vec<u8>| {
        srv.http
            .post(format!("{}/v1/blobs?to={}&ttl=3600", srv.base, b.name))
            .bearer_auth(&a.access)
            .body(data)
            .send()
    };
    // A whole document fits.
    assert_eq!(
        put(vec![7u8; 16 * 1024 * 1024]).await.unwrap().status(),
        200
    );
    // Lower the quota for this server: what A already holds counts against it.
    srv.state.blob_quota.store(
        16 * 1024 * 1024 + 1000,
        std::sync::atomic::Ordering::Relaxed,
    );
    assert_eq!(put(vec![1u8; 900]).await.unwrap().status(), 200);
    let full = put(vec![1u8; 200]).await.unwrap();
    assert_eq!(full.status(), 409);
    assert_eq!(full.json::<Value>().await.unwrap()["error"], "storage_full");
    // B's quota is B's own.
    let r = srv
        .http
        .post(format!("{}/v1/blobs?to={}&ttl=3600", srv.base, a.name))
        .bearer_auth(&b.access)
        .body(vec![2u8; 200])
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
}

#[tokio::test]
async fn auto_delete_after_inactivity_is_opt_in_private_and_enforced() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let (_, v) = srv.get("/v1/me", &a.access).await;
    assert_eq!(v["auto_delete_days"], 0, "off by default");
    assert_eq!(
        v["delete_after"],
        Value::Null,
        "no activity date kept when off"
    );

    for bad in [1, 31, 364, -30] {
        let (s, _) = srv
            .call(
                "PATCH",
                "/v1/me",
                Some(&a.access),
                Some(json!({ "auto_delete_days": bad })),
            )
            .await;
        assert_eq!(s, 400, "{bad}");
    }
    let (s, v) = srv
        .call(
            "PATCH",
            "/v1/me",
            Some(&a.access),
            Some(json!({ "auto_delete_days": 30 })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["auto_delete_days"], 30);
    let today: String = sqlx::query_scalar("SELECT (current_date + 30)::text")
        .fetch_one(&srv.db)
        .await
        .unwrap();
    assert_eq!(v["delete_after"], json!(today), "a date, nothing finer");

    // Nobody else learns it: not in B's view of A.
    for path in [
        format!("/v1/directory/{}", a.name),
        "/v1/connections".into(),
    ] {
        let (st, seen) = srv.get(&path, &b.access).await;
        assert_eq!(st, 200, "{path}");
        assert!(seen.to_string().contains(&a.name), "{seen}");
        assert!(!seen.to_string().contains("delete"), "{seen}");
    }

    // Pretend A went quiet: the deadline is yesterday.
    let set_deadline = |days: i32| {
        let db = srv.db.clone();
        let name = a.name.clone();
        async move {
            let mut tx = sky_server::db::begin_system(&db).await.unwrap();
            sqlx::query("UPDATE accounts SET delete_after = current_date + $1 WHERE username = $2")
                .bind(days)
                .bind(name)
                .execute(&mut *tx)
                .await
                .unwrap();
            tx.commit().await.unwrap();
        }
    };
    // Using SKY (a token refresh) pushes it forward again.
    set_deadline(3).await;
    let (s, t) = refresh(&srv, &a.key, &a.refresh).await;
    assert_eq!(s, 200);
    let access = t["access_token"].as_str().unwrap().to_owned();
    let (_, v) = srv.get("/v1/me", &access).await;
    assert_eq!(v["delete_after"], json!(today));

    // Off again: the date is gone.
    let (_, v) = srv
        .call(
            "PATCH",
            "/v1/me",
            Some(&access),
            Some(json!({ "auto_delete_days": 0 })),
        )
        .await;
    assert_eq!(
        (v["auto_delete_days"].clone(), v["delete_after"].clone()),
        (json!(0), Value::Null)
    );

    // On, then inactive past the deadline: the sweep deletes the account, and only it.
    srv.call(
        "PATCH",
        "/v1/me",
        Some(&access),
        Some(json!({ "auto_delete_days": 90 })),
    )
    .await;
    // A reminder push (Phase 12): once per deadline, only within 7 days of it, re-armed
    // when using SKY moves the deadline. Other tests' accounts are filtered out.
    let a_id: uuid::Uuid = sqlx::query_scalar("SELECT id FROM accounts WHERE username = $1")
        .bind(&a.name)
        .fetch_one(&srv.db)
        .await
        .unwrap();
    let mine = || {
        let db = srv.db.clone();
        async move {
            sky_server::push::claim_auto_delete_reminders(&db)
                .await
                .unwrap()
                .into_iter()
                .filter(|(id, _)| *id == a_id)
                .map(|(_, on)| on)
                .collect::<Vec<_>>()
        }
    };
    set_deadline(30).await;
    assert!(mine().await.is_empty(), "not yet: a month away");
    set_deadline(7).await;
    let on: String = sqlx::query_scalar("SELECT (current_date + 7)::text")
        .fetch_one(&srv.db)
        .await
        .unwrap();
    assert_eq!(
        mine().await,
        vec![on],
        "a week before: one reminder, with the date"
    );
    assert!(mine().await.is_empty(), "and only once for that deadline");
    set_deadline(5).await;
    assert_eq!(mine().await.len(), 1, "a new deadline re-arms it");
    // Turning it off clears the reminder mark with the date (constraint holds).
    let (s, _) = srv
        .call(
            "PATCH",
            "/v1/me",
            Some(&access),
            Some(json!({ "auto_delete_days": 0 })),
        )
        .await;
    assert_eq!(s, 200);
    srv.call(
        "PATCH",
        "/v1/me",
        Some(&access),
        Some(json!({ "auto_delete_days": 90 })),
    )
    .await;
    set_deadline(0).await;
    sky_server::sweep(&srv.db).await.unwrap();
    assert_eq!(
        srv.get("/v1/me", &access).await.0,
        200,
        "the last day still counts"
    );
    set_deadline(-1).await;
    sky_server::sweep(&srv.db).await.unwrap();
    assert_eq!(srv.get("/v1/me", &access).await.0, 401, "deleted");
    assert_eq!(
        srv.get("/v1/me", &b.access).await.0,
        200,
        "others untouched"
    );
}

// ------------------------------------------------------------ push and Remote Vibe

/// One request a mock push provider received.
#[derive(Clone, Debug)]
struct PushRec {
    path: String,
    headers: std::collections::HashMap<String, String>,
    body: Value,
}
type PushLog = std::sync::Arc<std::sync::Mutex<Vec<PushRec>>>;

fn pem(kind: &str, der: &[u8]) -> String {
    use base64::Engine;
    let b = base64::engine::general_purpose::STANDARD.encode(der);
    let lines: Vec<&str> = b
        .as_bytes()
        .chunks(64)
        .map(|c| std::str::from_utf8(c).unwrap())
        .collect();
    format!(
        "-----BEGIN {kind}-----\n{}\n-----END {kind}-----\n",
        lines.join("\n")
    )
}

/// Throwaway provider keys, made at run time (never in git).
struct TestKeys {
    rsa_pem: String,
    rsa_public_der: Vec<u8>,
    ec_pem: String,
    ec_public: Vec<u8>,
}

fn test_keys() -> TestKeys {
    use aws_lc_rs::encoding::AsDer;
    use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};
    let rsa = aws_lc_rs::rsa::KeyPair::generate(aws_lc_rs::rsa::KeySize::Rsa2048).unwrap();
    let rsa_der = AsDer::<aws_lc_rs::encoding::Pkcs8V1Der>::as_der(&rsa).unwrap();
    let ec_doc = EcdsaKeyPair::generate_pkcs8(
        &ECDSA_P256_SHA256_FIXED_SIGNING,
        &aws_lc_rs::rand::SystemRandom::new(),
    )
    .unwrap();
    let ec = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, ec_doc.as_ref()).unwrap();
    let kind = ["PRIVATE", "KEY"].join(" ");
    TestKeys {
        rsa_pem: pem(&kind, rsa_der.as_ref()),
        rsa_public_der: rsa.public_key().as_ref().to_vec(),
        ec_pem: pem(&kind, ec_doc.as_ref()),
        ec_public: ec.public_key().as_ref().to_vec(),
    }
}

/// A fake Google OAuth + FCM + APNs on one port. Tokens named `gone-…` (FCM) or
/// starting `dead` (APNs) are reported unregistered.
async fn mock_push() -> (String, PushLog) {
    use axum::body::Bytes;
    use axum::http::HeaderMap;
    use axum::routing::post;
    let log: PushLog = Default::default();
    let rec = |log: PushLog| {
        move |uri: axum::http::Uri, headers: HeaderMap, body: Bytes| {
            let log = log.clone();
            async move {
                let body: Value = serde_json::from_slice(&body)
                    .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&body).into()));
                let headers = headers
                    .iter()
                    .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_owned()))
                    .collect();
                let path = uri.path().to_owned();
                log.lock().unwrap().push(PushRec {
                    path: path.clone(),
                    headers,
                    body: body.clone(),
                });
                let gone = body.to_string().contains("gone-") || path.contains("/3/device/dead");
                if path == "/token" {
                    (
                        StatusCode::OK,
                        json!({ "access_token": "mock-access", "expires_in": 3600 }).to_string(),
                    )
                } else if gone && path.starts_with("/3/") {
                    (
                        StatusCode::GONE,
                        json!({ "reason": "Unregistered" }).to_string(),
                    )
                } else if gone {
                    (StatusCode::NOT_FOUND, json!({ "error": { "status": "NOT_FOUND", "details": [{ "errorCode": "UNREGISTERED" }] } }).to_string())
                } else {
                    (StatusCode::OK, "{}".to_owned())
                }
            }
        }
    };
    let app = axum::Router::new()
        .route("/token", post(rec(log.clone())))
        .route("/v1/projects/{p}/{m}", post(rec(log.clone())))
        .route("/3/device/{t}", post(rec(log.clone())));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (host, log)
}

async fn push_server() -> (Srv, PushLog, TestKeys) {
    let (host, log) = mock_push().await;
    let keys = test_keys();
    let sa = json!({
        "project_id": "sky-test",
        "client_email": "push@sky-test.iam.example",
        "private_key": keys.rsa_pem,
        "token_uri": format!("{host}/token"),
    });
    let fcm =
        sky_server::push::Fcm::from_service_account(&sa.to_string(), Some(host.clone())).unwrap();
    let apns = sky_server::push::Apns::new(
        &keys.ec_pem,
        "KEYID12345".into(),
        "TEAM123456".into(),
        "app.sky.test".into(),
        host,
    )
    .unwrap();
    let srv = server_push(
        vec![],
        None,
        sky_server::push::Push::new(Some(fcm), Some(apns)),
    )
    .await;
    (srv, log, keys)
}

/// Wait for the mock to have received a request matching `pred` (pushes are sent in the
/// background), or for `ms` to pass.
async fn wait_push(log: &PushLog, ms: u64, pred: impl Fn(&PushRec) -> bool) -> Vec<PushRec> {
    for _ in 0..ms / 50 {
        let got: Vec<PushRec> = log
            .lock()
            .unwrap()
            .iter()
            .filter(|r| pred(r))
            .cloned()
            .collect();
        if !got.is_empty() {
            return got;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    vec![]
}

fn open_push(key: &[u8; 32], sealed: &str) -> Value {
    use crypto_secretbox::aead::{Aead, KeyInit};
    let raw = unb64(sealed);
    let nonce: [u8; 24] = raw[..24].try_into().unwrap();
    let pt = crypto_secretbox::XSalsa20Poly1305::new(key.into())
        .decrypt(&crypto_secretbox::Nonce::from(nonce), &raw[24..])
        .expect("payload opens with the device key");
    serde_json::from_slice(&pt).unwrap()
}

async fn register_push(srv: &Srv, u: &User, platform: &str, token: &str, key: &[u8; 32]) -> Value {
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/devices/me/push",
            Some(&u.access),
            Some(json!({ "platform": platform, "token": token, "key": b64(key) })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    v
}

#[tokio::test]
async fn message_wake_pushes_are_encrypted_content_free_and_coalesced() {
    let (srv, log, keys) = push_server().await;
    let (a, b) = pair(&srv).await;
    let key = [9u8; 32];
    let token = format!("fcm-{}", b.name);
    assert_eq!(
        register_push(&srv, &b, "fcm", &token, &key).await["delivering"],
        true
    );
    for (bad, why) in [
        (
            json!({ "platform": "gcm", "token": "abcdefgh", "key": b64(&key) }),
            "platform",
        ),
        (
            json!({ "platform": "fcm", "token": "short", "key": b64(&key) }),
            "token",
        ),
        (
            json!({ "platform": "fcm", "token": "has space in it", "key": b64(&key) }),
            "token",
        ),
        (
            json!({ "platform": "fcm", "token": "abcdefgh", "key": b64(&[1u8; 16]) }),
            "key",
        ),
    ] {
        assert_eq!(
            srv.call("PUT", "/v1/devices/me/push", Some(&b.access), Some(bad))
                .await
                .0,
            400,
            "{why}"
        );
    }

    // B has no socket: a message wakes B's phone.
    assert_eq!(
        send(&srv, &a, &b.name, "message", b"secret words", 3600)
            .await
            .0,
        200
    );
    let mine =
        |r: &PushRec| r.path.contains("messages:send") && r.body.to_string().contains(&token);
    let got = wait_push(&log, 3000, mine).await;
    assert_eq!(got.len(), 1);
    let m = &got[0].body["message"];
    assert_eq!(m["android"]["priority"], "HIGH");
    assert_eq!(got[0].headers["authorization"], "Bearer mock-access");
    // Outside the box: only the token and ciphertext. Inside: "something is waiting".
    let outer = got[0].body.to_string();
    assert!(
        !outer.contains(&a.name) && !outer.contains("secret"),
        "{outer}"
    );
    assert_eq!(
        open_push(&key, m["data"]["c"].as_str().unwrap()),
        json!({ "t": "msg" })
    );

    // Google's token request was a real RS256 assertion for the messaging scope.
    let oauth = wait_push(&log, 100, |r| r.path == "/token").await;
    let form = oauth[0].body.as_str().unwrap().to_owned();
    let jwt = form.split("assertion=").nth(1).unwrap();
    let mut val = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::RS256);
    val.set_audience(&[oauth[0]
        .headers
        .get("host")
        .map(|h| format!("http://{h}/token"))
        .unwrap()]);
    let claims = jsonwebtoken::decode::<Value>(
        jwt,
        &jsonwebtoken::DecodingKey::from_rsa_der(&keys.rsa_public_der),
        &val,
    )
    .expect("valid RS256 assertion")
    .claims;
    assert_eq!(
        claims["scope"],
        "https://www.googleapis.com/auth/firebase.messaging"
    );

    // A burst wakes once; receipts and non-urgent sends never wake.
    send(&srv, &a, &b.name, "message", b"again", 3600).await;
    send(&srv, &a, &b.name, "receipt", b"r", 3600).await;
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    assert_eq!(
        log.lock().unwrap().iter().filter(|r| mine(r)).count(),
        1,
        "coalesced"
    );

    // An unregistered token is forgotten.
    let gone = format!("gone-{}", a.name);
    register_push(&srv, &a, "fcm", &gone, &key).await;
    send(&srv, &b, &a.name, "message", b"x", 3600).await;
    assert!(
        !wait_push(&log, 3000, |r| r.body.to_string().contains(&gone))
            .await
            .is_empty()
    );
    let mut cleared = false;
    for _ in 0..40 {
        let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
        let t: Option<String> = sqlx::query_scalar(
            "SELECT d.push_token FROM devices d JOIN accounts x ON x.id = d.account_id WHERE x.username = $1",
        )
        .bind(&a.name)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        if t.is_none() {
            cleared = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(cleared, "gone token deleted");

    // Taking the token off: no more pushes.
    assert_eq!(
        srv.call("DELETE", "/v1/devices/me/push", Some(&b.access), None)
            .await
            .0,
        200
    );
}

async fn vibe(srv: &Srv, from: &User, to: &str, pattern: &str) -> (StatusCode, Value) {
    srv.post(
        "/v1/vibes",
        Some(&from.access),
        json!({ "to": to, "pattern": pattern }),
    )
    .await
}
async fn vibe_grant(srv: &Srv, who: &User, peer: &str, allow: bool) {
    let (s, v) = srv
        .call(
            "PUT",
            &format!("/v1/vibes/grants/{peer}"),
            Some(&who.access),
            Some(json!({ "allow": allow })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
}
async fn vibe_settings(srv: &Srv, who: &User, body: Value) -> (StatusCode, Value) {
    srv.call("PUT", "/v1/vibes/settings", Some(&who.access), Some(body))
        .await
}

#[tokio::test]
async fn vibes_need_mutual_consent_and_respect_cooldowns_and_blocks() {
    let (srv, log, _) = push_server().await;
    let (a, b) = pair_bare(&srv).await;
    let c = register(&srv, "vc").await;
    let key = [5u8; 32];
    let token = format!("fcm-{}", b.name);
    register_push(&srv, &b, "fcm", &token, &key).await;

    // Default: friends only, nobody picked. Then one side only. All refusals look alike.
    let (s, v) = vibe(&srv, &a, &b.name, "single").await;
    assert_eq!(
        (s, v["error"].clone()),
        (StatusCode::FORBIDDEN, json!("vibe_not_allowed"))
    );
    vibe_grant(&srv, &b, &a.name, true).await;
    assert_eq!(
        vibe(&srv, &a, &b.name, "single").await.0,
        403,
        "A hasn't picked B"
    );
    let (_, s_a) = srv.get("/v1/vibes/settings", &a.access).await;
    assert_eq!(s_a["policy"], "friends");
    assert_eq!(
        s_a["people"][0],
        json!({ "username": b.name, "picked": false, "they_allow": true })
    );
    vibe_grant(&srv, &a, &b.name, true).await;
    assert_eq!(vibe(&srv, &a, &b.name, "tickle").await.0, 400);
    assert_eq!(
        vibe(&srv, &a, &c.name, "single").await.0,
        403,
        "not a connection"
    );

    // Allowed both ways: sent, pushed encrypted, with a one-time delivery token.
    let (s, v) = vibe(&srv, &a, &b.name, "heartbeat").await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["status"], "sent");
    let id = v["id"].as_str().unwrap().to_owned();
    let got = wait_push(&log, 3000, |r| r.body.to_string().contains(&token)).await;
    assert_eq!(got.len(), 1);
    assert!(
        !got[0].body.to_string().contains(&a.name),
        "no sender name outside the box"
    );
    let inner = open_push(&key, got[0].body["message"]["data"]["c"].as_str().unwrap());
    assert_eq!(
        (
            inner["t"].clone(),
            inner["from"].clone(),
            inner["p"].clone(),
            inner["id"].clone()
        ),
        (json!("vibe"), json!(a.name), json!("heartbeat"), json!(id))
    );

    // "Delivered to device" only after the phone confirms; a wrong token changes nothing.
    let out_status =
        || async { srv.get("/v1/vibes", &a.access).await.1["outgoing"][0]["status"].clone() };
    assert_eq!(out_status().await, "sent");
    assert_eq!(
        srv.post("/v1/vibes/ack", None, json!({ "ack": b64(&[0u8; 32]) }))
            .await
            .0,
        200
    );
    assert_eq!(out_status().await, "sent");
    assert_eq!(
        srv.post("/v1/vibes/ack", None, json!({ "ack": inner["ack"] }))
            .await
            .0,
        200
    );
    assert_eq!(out_status().await, "delivered");

    // Cooldown (the recipient's, default 60 s) and a clear retry time.
    let (s, v) = vibe(&srv, &a, &b.name, "single").await;
    assert_eq!(s, 429, "{v}");
    // B's view: incoming from A.
    let (_, l) = srv.get("/v1/vibes", &b.access).await;
    assert_eq!(l["incoming"][0]["from"], json!(a.name));
    assert_eq!(l["outgoing"], json!([]));

    // B can open it up to all connections without picking; A still needs A's own say.
    vibe_grant(&srv, &b, &a.name, false).await;
    assert_eq!(
        vibe_settings(&srv, &b, json!({ "policy": "everyone", "cooldown_s": 10 }))
            .await
            .0,
        200
    );
    assert_eq!(
        vibe_settings(&srv, &b, json!({ "cooldown_s": 7 })).await.0,
        400
    );
    assert_eq!(
        vibe_settings(&srv, &b, json!({ "policy": "all" })).await.0,
        400
    );
    clear_vibes(&srv, &a).await;
    assert_eq!(vibe(&srv, &a, &b.name, "double").await.0, 200, "everyone");
    clear_vibes(&srv, &a).await;
    assert_eq!(
        vibe(&srv, &b, &a.name, "double").await.0,
        200,
        "A picked B, B allows A"
    );
    vibe_grant(&srv, &a, &b.name, false).await;
    clear_vibes(&srv, &a).await;
    assert_eq!(
        vibe(&srv, &b, &a.name, "double").await.0,
        403,
        "A took it back"
    );
    assert_eq!(
        vibe(&srv, &a, &b.name, "double").await.0,
        403,
        "mutual: A's side counts for A too"
    );
    vibe_grant(&srv, &a, &b.name, true).await;

    // Repeat limit per pair per hour (cooldown aside).
    clear_vibes(&srv, &a).await;
    {
        let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
        for _ in 0..20 {
            sqlx::query(
                "INSERT INTO vibes (id, sender, recipient, pattern, ack_hash, created_at)
                 SELECT gen_random_uuid(), s.id, r.id, 'single', sha256(gen_random_uuid()::text::bytea), now() - interval '30 minutes'
                   FROM accounts s, accounts r WHERE s.username = $1 AND r.username = $2",
            )
            .bind(&a.name)
            .bind(&b.name)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        tx.commit().await.unwrap();
    }
    assert_eq!(
        vibe(&srv, &a, &b.name, "single").await.0,
        429,
        "20 an hour per pair"
    );
    clear_vibes(&srv, &a).await;

    // The burst guard: 10 attempts a minute per sender, refusals included. Then B sends.
    let mut tripped = false;
    for _ in 0..11 {
        clear_vibes(&srv, &a).await; // so only the burst guard can refuse
        if vibe(&srv, &a, &b.name, "single").await.0 == 429 {
            tripped = true;
            break;
        }
    }
    assert!(tripped, "burst guard");
    // Nobody: off completely.
    vibe_settings(&srv, &a, json!({ "policy": "nobody" })).await;
    assert_eq!(vibe(&srv, &b, &a.name, "single").await.0, 403);
    vibe_settings(&srv, &a, json!({ "policy": "friends" })).await;
    assert_eq!(vibe(&srv, &b, &a.name, "single").await.0, 200);

    // A block ends it, and the grants with the connection.
    clear_vibes(&srv, &a).await;
    let (s, _) = srv
        .post("/v1/blocks", Some(&b.access), json!({ "username": a.name }))
        .await;
    assert_eq!(s, 200);
    assert_eq!(vibe(&srv, &b, &a.name, "single").await.0, 403);
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    let n: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM vibe_grants g JOIN accounts x ON x.id IN (g.owner, g.peer) WHERE x.username = $1",
    )
    .bind(&a.name)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(n, 0, "grants gone with the connection");
}

/// Forget this test's VIBEs (by one of its accounts), leaving other tests' alone.
async fn clear_vibes(srv: &Srv, who: &User) {
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    sqlx::query(
        "DELETE FROM vibes v USING accounts x
          WHERE x.username = $1 AND x.id IN (v.sender, v.recipient)",
    )
    .bind(&who.name)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn apns_vibe_alert_is_generic_and_signed_and_tokens_follow_devices() {
    let (srv, log, keys) = push_server().await;
    let (a, b) = pair_bare(&srv).await;
    vibe_settings(&srv, &b, json!({ "policy": "everyone" })).await;
    vibe_settings(&srv, &a, json!({ "policy": "everyone" })).await;
    let key = [3u8; 32];
    let token = "ab12".repeat(16);
    register_push(&srv, &b, "apns", &token, &key).await;
    assert_eq!(vibe(&srv, &a, &b.name, "long").await.0, 200);
    let got = wait_push(&log, 3000, |r| r.path == format!("/3/device/{token}")).await;
    assert_eq!(got.len(), 1);
    let r = &got[0];
    assert_eq!(r.headers["apns-topic"], "app.sky.test");
    assert_eq!(r.headers["apns-push-type"], "alert");
    assert_eq!(r.headers["apns-priority"], "10");
    assert_eq!(
        r.body["aps"]["alert"],
        json!({ "title": "SKY", "body": "New VIBE" })
    );
    assert_eq!(r.body["aps"]["sound"], "default");
    assert!(
        !r.body.to_string().contains(&a.name),
        "no sender name in the alert"
    );
    assert_eq!(
        open_push(&key, r.body["c"].as_str().unwrap())["from"],
        json!(a.name)
    );
    let jwt = r.headers["authorization"].strip_prefix("Bearer ").unwrap();
    let head = jsonwebtoken::decode_header(jwt).unwrap();
    assert_eq!(head.kid.as_deref(), Some("KEYID12345"));
    let mut val = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::ES256);
    val.required_spec_claims.clear();
    val.validate_exp = false;
    let c = jsonwebtoken::decode::<Value>(
        jwt,
        &jsonwebtoken::DecodingKey::from_ec_der(&keys.ec_public),
        &val,
    )
    .expect("valid ES256 provider token")
    .claims;
    assert_eq!(c["iss"], "TEAM123456");

    // The same token registered by another account's device moves there.
    register_push(&srv, &a, "apns", &token, &key).await;
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    let owners: Vec<String> = sqlx::query_scalar(
        "SELECT x.username FROM devices d JOIN accounts x ON x.id = d.account_id WHERE d.push_token = $1",
    )
    .bind(&token)
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(owners, vec![a.name.clone()]);

    // A dead APNs token is forgotten too.
    let dead = format!("dead{}", "0".repeat(60));
    register_push(&srv, &b, "apns", &dead, &key).await;
    clear_vibes(&srv, &a).await;
    vibe(&srv, &a, &b.name, "single").await;
    assert!(
        !wait_push(&log, 3000, |r| r.path.contains(&dead))
            .await
            .is_empty()
    );
}

// ---------------------------------------------------------------- groups (MLS)

/// A person's device running the real MLS core, as the app does.
struct Mls {
    u: User,
    core: sky_mls::Core,
}

impl Mls {
    fn op(&mut self, op: &str, args: Value) -> Value {
        let v = self.core.call(op, &args);
        assert!(v.get("error").is_none(), "{op}: {v}");
        v
    }
    fn try_op(&mut self, op: &str, args: Value) -> Value {
        self.core.call(op, &args)
    }
    fn identity(&self) -> String {
        format!("sky:{}:{}", self.u.name, self.u.device)
    }
}

async fn mls_user(srv: &Srv, u: User) -> Mls {
    let mut m = Mls {
        core: sky_mls::Core::new(),
        u,
    };
    let id = m.identity();
    m.op("init", json!({ "identity": id }));
    let p = m.op("key_packages", json!({ "count": 3, "last_resort": true }));
    let pk = p["packages"].as_array().unwrap();
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/mls/key-packages",
            Some(&m.u.access),
            Some(json!({ "packages": pk[..3], "last_resort": pk[3] })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    m
}

async fn connect(srv: &Srv, a: &User, b: &User) {
    srv.post(
        "/v1/requests",
        Some(&a.access),
        json!({ "username": b.name }),
    )
    .await;
    let inc = srv.get("/v1/requests", &b.access).await.1;
    let id = inc["incoming"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["username"] == a.name.as_str() || r["from"] == a.name.as_str())
        .or_else(|| inc["incoming"].as_array().unwrap().last())
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (s, v) = srv
        .post(
            &format!("/v1/requests/{id}/accept"),
            Some(&b.access),
            json!({}),
        )
        .await;
    assert_eq!(s, 200, "{v}");
}

fn gid_b64(g: &str) -> String {
    b64(uuid::Uuid::parse_str(g).unwrap().as_bytes())
}

async fn make_group(srv: &Srv, admin: &mut Mls, body: Value) -> String {
    let g = uuid::Uuid::new_v4().to_string();
    admin.op("create", json!({ "group_id": gid_b64(&g) }));
    let mut b = body;
    b["id"] = json!(g);
    let (s, v) = srv.post("/v1/groups", Some(&admin.u.access), b).await;
    assert_eq!(s, 200, "{v}");
    g
}

async fn accept_invite(srv: &Srv, u: &User, g: &str) {
    let list = srv.get("/v1/groups", &u.access).await.1;
    let inv = list["invites"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["group"] == g)
        .unwrap_or_else(|| panic!("no invite for {} in {list}", u.name));
    let (s, v) = srv
        .post(
            &format!("/v1/group-invites/{}/accept", inv["id"].as_str().unwrap()),
            Some(&u.access),
            json!({}),
        )
        .await;
    assert_eq!(s, 200, "{v}");
}

/// What an admin's app does after roster changes: add entitled devices not yet in the
/// MLS tree, with key packages from the server. Returns the HTTP status of the commit.
async fn add_pending(srv: &Srv, m: &mut Mls, g: &str) -> StatusCode {
    let roster = srv.get(&format!("/v1/groups/{g}"), &m.u.access).await.1;
    let want: Vec<String> = roster["members"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|mem| mem["devices"].as_array().unwrap().clone())
        .filter(|d| d["in_group"] == false)
        .map(|d| d["id"].as_str().unwrap().to_owned())
        .collect();
    if want.is_empty() {
        return StatusCode::NO_CONTENT;
    }
    let (s, claimed) = srv
        .post(
            &format!("/v1/groups/{g}/key-packages"),
            Some(&m.u.access),
            json!({ "devices": want }),
        )
        .await;
    assert_eq!(s, 200, "{claimed}");
    let pk = claimed["packages"].as_array().unwrap();
    let packages: Vec<&Value> = pk.iter().map(|p| &p["package"]).collect();
    let adds: Vec<&Value> = pk.iter().map(|p| &p["device"]).collect();
    let epoch = roster["epoch"].as_i64().unwrap();
    let r = m.op(
        "add",
        json!({ "group_id": gid_b64(g), "key_packages": packages }),
    );
    let (s, v) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&m.u.access),
            json!({ "epoch": epoch, "commit": r["commit"], "welcome": r["welcome"], "adds": adds }),
        )
        .await;
    if s == 200 {
        m.op("confirm", json!({ "group_id": gid_b64(g) }));
    } else {
        m.op("discard", json!({ "group_id": gid_b64(g) }));
        let _ = v;
    }
    s
}

/// What any member's app does: commit the removal of leaves that are no longer
/// entitled (left, removed, revoked devices).
async fn remove_stale(srv: &Srv, m: &mut Mls, g: &str) -> StatusCode {
    let roster = srv.get(&format!("/v1/groups/{g}"), &m.u.access).await.1;
    let stale = roster["stale"].as_array().unwrap();
    if stale.is_empty() {
        return StatusCode::NO_CONTENT;
    }
    let ids: Vec<String> = stale
        .iter()
        .map(|d| {
            format!(
                "sky:{}:{}",
                d["username"].as_str().unwrap(),
                d["device"].as_str().unwrap()
            )
        })
        .collect();
    let devices: Vec<&Value> = stale.iter().map(|d| &d["device"]).collect();
    let r = m.op(
        "remove",
        json!({ "group_id": gid_b64(g), "identities": ids }),
    );
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&m.u.access),
            json!({ "epoch": roster["epoch"], "commit": r["commit"], "removes": devices }),
        )
        .await;
    if s == 200 {
        m.op("confirm", json!({ "group_id": gid_b64(g) }));
    } else {
        m.op("discard", json!({ "group_id": gid_b64(g) }));
    }
    s
}

/// Fetch, process in order, ack. Returns the decrypted texts and the processed results.
async fn gsync(srv: &Srv, m: &mut Mls) -> (Vec<String>, Vec<Value>) {
    let (s, v) = srv.get("/v1/groups/inbox", &m.u.access).await;
    assert_eq!(s, 200, "{v}");
    let mut texts = Vec::new();
    let mut all = Vec::new();
    let mut ids = Vec::new();
    for msg in v["messages"].as_array().unwrap() {
        ids.push(msg["id"].clone());
        let r = if msg["kind"] == "welcome" {
            m.try_op("join", json!({ "welcome": msg["body"] }))
        } else {
            m.try_op("process", json!({ "message": msg["body"] }))
        };
        if r["kind"] == "app" {
            texts.push(String::from_utf8(unb64(r["plaintext"].as_str().unwrap())).unwrap());
        }
        all.push(r);
    }
    if !ids.is_empty() {
        let (s, _) = srv
            .post("/v1/groups/ack", Some(&m.u.access), json!({ "ids": ids }))
            .await;
        assert_eq!(s, 200);
    }
    (texts, all)
}

async fn gsend(srv: &Srv, m: &mut Mls, g: &str, text: &str) -> (StatusCode, Value, String) {
    let r = m.op(
        "encrypt",
        json!({ "group_id": gid_b64(g), "plaintext": b64(text.as_bytes()) }),
    );
    let body = r["message"].as_str().unwrap().to_owned();
    let (s, v) = srv
        .post(
            &format!("/v1/groups/{g}/messages"),
            Some(&m.u.access),
            json!({ "body": body }),
        )
        .await;
    (s, v, body)
}

#[tokio::test]
async fn groups_run_real_mls_and_removed_members_lose_access_immediately() {
    let srv = server().await;
    let (a, b) = pair_bare(&srv).await;
    let c = register(&srv, "mc").await;
    let d = register(&srv, "md").await; // a stranger to everyone
    connect(&srv, &a, &c).await;
    let mut alice = mls_user(&srv, a).await;
    let mut bob = mls_user(&srv, b).await;
    let mut carol = mls_user(&srv, c).await;
    let dave = mls_user(&srv, d).await;

    let g = make_group(&srv, &mut alice, json!({})).await;
    // The group timer defaults to 24 hours.
    let roster = srv.get(&format!("/v1/groups/{g}"), &alice.u.access).await.1;
    assert_eq!(
        (roster["timer_s"].as_i64(), roster["role"].as_str()),
        (Some(86400), Some("admin"))
    );

    // Invites reach connections; the stranger (setting off by default) gets nothing,
    // and the answer is the same.
    let (s, v) = srv
        .post(
            &format!("/v1/groups/{g}/invites"),
            Some(&alice.u.access),
            json!({ "usernames": [bob.u.name, carol.u.name, dave.u.name, "nobody_here"] }),
        )
        .await;
    assert_eq!((s.as_u16(), &v), (200, &json!({ "ok": true })));
    assert!(
        srv.get("/v1/groups", &dave.u.access).await.1["invites"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    accept_invite(&srv, &bob.u, &g).await;
    accept_invite(&srv, &carol.u, &g).await;

    // Not yet in the MLS tree: posting is refused until the admin adds their devices.
    let early = bob.try_op(
        "encrypt",
        json!({ "group_id": gid_b64(&g), "plaintext": b64(b"x") }),
    );
    assert_eq!(early["error"], "unknown_group");
    assert_eq!(add_pending(&srv, &mut alice, &g).await, 200);
    let (_, joined) = gsync(&srv, &mut bob).await;
    assert_eq!(
        joined[0]["members"].as_array().unwrap().len(),
        3,
        "{joined:?}"
    );
    gsync(&srv, &mut carol).await;

    let (s, v, _) = gsend(&srv, &mut alice, &g, "hello group").await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(gsync(&srv, &mut bob).await.0, vec!["hello group"]);
    assert_eq!(gsync(&srv, &mut carol).await.0, vec!["hello group"]);
    let (s, _, _) = gsend(&srv, &mut carol, &g, "hi from carol").await;
    assert_eq!(s, 200);
    assert_eq!(gsync(&srv, &mut alice).await.0, vec!["hi from carol"]);
    assert_eq!(gsync(&srv, &mut bob).await.0, vec!["hi from carol"]);

    // Outsiders learn nothing and can do nothing.
    for (m, p) in [
        ("GET", format!("/v1/groups/{g}")),
        ("POST", format!("/v1/groups/{g}/leave")),
    ] {
        assert_eq!(
            srv.call(m, &p, Some(&dave.u.access), Some(json!({})))
                .await
                .0,
            404
        );
    }
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/messages"),
            Some(&dave.u.access),
            json!({ "body": b64(b"junk") }),
        )
        .await;
    assert_eq!(s, 400);
    // Members who aren't admins can't invite or remove.
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/invites"),
            Some(&carol.u.access),
            json!({ "usernames": [dave.u.name] }),
        )
        .await;
    assert_eq!(s, 403);
    let (s, _) = srv
        .call(
            "DELETE",
            &format!("/v1/groups/{g}/members/{}", bob.u.name),
            Some(&carol.u.access),
            None,
        )
        .await;
    assert_eq!(s, 403);
    // A member can't commit someone's removal while they are still entitled.
    let roster = srv.get(&format!("/v1/groups/{g}"), &carol.u.access).await.1;
    let r = carol.op(
        "remove",
        json!({ "group_id": gid_b64(&g), "identities": [alice.identity()] }),
    );
    let (s, v) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&carol.u.access),
            json!({ "epoch": roster["epoch"], "commit": r["commit"], "removes": [alice.u.device] }),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (403, Some("bad_removes"))
    );
    carol.op("discard", json!({ "group_id": gid_b64(&g) }));

    // Alice removes Bob. From this moment nothing reaches him, even before the commit.
    let (s, _) = srv
        .call(
            "DELETE",
            &format!("/v1/groups/{g}/members/{}", bob.u.name),
            Some(&alice.u.access),
            None,
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(
        srv.get(&format!("/v1/groups/{g}"), &bob.u.access).await.0,
        404
    );
    let (s, _, _) = gsend(&srv, &mut carol, &g, "between removal and commit").await;
    assert_eq!(s, 200);
    assert!(gsync(&srv, &mut bob).await.1.is_empty());
    let (s, _, _) = gsend(&srv, &mut bob, &g, "can I still post?").await;
    assert_eq!(s, 404);

    // Then the MLS removal: the group's keys move on without him.
    assert_eq!(remove_stale(&srv, &mut alice, &g).await, 200);
    let (texts, res) = gsync(&srv, &mut carol).await;
    assert_eq!(texts, Vec::<String>::new());
    let commit = res.iter().find(|r| r["kind"] == "commit").unwrap();
    assert_eq!(commit["removed"], json!([bob.identity()]));
    let (s, _, secret) = gsend(&srv, &mut alice, &g, "bob can't read this").await;
    assert_eq!(s, 200);
    assert_eq!(gsync(&srv, &mut carol).await.0, vec!["bob can't read this"]);
    assert!(gsync(&srv, &mut bob).await.1.is_empty());
    // Even with the ciphertext in hand (say, from a network tap), Bob's keys don't open it.
    let attempt = bob.try_op("process", json!({ "message": secret }));
    assert!(attempt.get("error").is_some(), "{attempt}");

    // Commits are ordered: two at the same epoch, the second is refused.
    let epoch = srv.get(&format!("/v1/groups/{g}"), &alice.u.access).await.1["epoch"].clone();
    let ua = alice.op("update", json!({ "group_id": gid_b64(&g) }));
    let uc = carol.op("update", json!({ "group_id": gid_b64(&g) }));
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&alice.u.access),
            json!({ "epoch": epoch, "commit": ua["commit"] }),
        )
        .await;
    assert_eq!(s, 200);
    alice.op("confirm", json!({ "group_id": gid_b64(&g) }));
    let (s, v) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&carol.u.access),
            json!({ "epoch": epoch, "commit": uc["commit"] }),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (409, Some("stale_epoch"))
    );
    carol.op("discard", json!({ "group_id": gid_b64(&g) }));
    // A message from the old epoch is refused too, until Carol catches up.
    let stale = carol.op(
        "encrypt",
        json!({ "group_id": gid_b64(&g), "plaintext": b64(b"old epoch") }),
    );
    let (s, v) = srv
        .post(
            &format!("/v1/groups/{g}/messages"),
            Some(&carol.u.access),
            json!({ "body": stale["message"] }),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (409, Some("stale_epoch"))
    );
    gsync(&srv, &mut carol).await;
    let (s, _, _) = gsend(&srv, &mut carol, &g, "caught up").await;
    assert_eq!(s, 200);
    // Alice hadn't synced since Carol's message from before Bob's removal; it still
    // opens two epochs later (the core keeps two past epochs), then "caught up".
    assert_eq!(
        gsync(&srv, &mut alice).await.0,
        vec!["between removal and commit", "caught up"]
    );

    // A handshake for another group, or a garbage one, is refused.
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&alice.u.access),
            json!({ "epoch": 0, "commit": b64(b"garbage") }),
        )
        .await;
    assert_eq!(s, 400);

    // Leaving: Carol goes; the last members' apps remove her leaf. When the last
    // person leaves, the group is gone.
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/leave"),
            Some(&carol.u.access),
            json!({}),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(remove_stale(&srv, &mut alice, &g).await, 200);
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/leave"),
            Some(&alice.u.access),
            json!({}),
        )
        .await;
    assert_eq!(s, 200);
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM groups WHERE id = $1")
        .bind(uuid::Uuid::parse_str(&g).unwrap())
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn mls_key_packages_are_bound_to_their_device_and_handed_out_once() {
    let srv = server().await;
    let (a, b) = pair_bare(&srv).await;
    let mut alice = mls_user(&srv, a).await;
    let mut bob = mls_user(&srv, b).await;

    let count = srv
        .get("/v1/mls/key-packages/count", &alice.u.access)
        .await
        .1;
    assert_eq!(count, json!({ "one_time": 3, "last_resort": true }));

    // Bob's packages can't be uploaded as Alice's device.
    let bp = bob.op("key_packages", json!({ "count": 1 }));
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/mls/key-packages",
            Some(&alice.u.access),
            Some(json!({ "packages": bp["packages"] })),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (400, Some("wrong_identity"))
    );
    // A tampered package fails its signature.
    let mut raw = unb64(
        alice.op("key_packages", json!({ "count": 1 }))["packages"][0]
            .as_str()
            .unwrap(),
    );
    let n = raw.len() - 3;
    raw[n] ^= 0x40;
    let (s, _) = srv
        .call(
            "PUT",
            "/v1/mls/key-packages",
            Some(&alice.u.access),
            Some(json!({ "packages": [b64(&raw)] })),
        )
        .await;
    assert_eq!(s, 400);
    // A new MLS signature key for the same device is refused (pinned at first upload).
    let mut fresh = sky_mls::Core::new();
    fresh.call("init", &json!({ "identity": alice.identity() }));
    let other = fresh.call("key_packages", &json!({ "count": 1 }));
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/mls/key-packages",
            Some(&alice.u.access),
            Some(json!({ "packages": other["packages"] })),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (409, Some("signature_key_changed"))
    );

    // Claims use one-time packages first, each once, then the last-resort one.
    let g = make_group(&srv, &mut alice, json!({})).await;
    srv.post(
        &format!("/v1/groups/{g}/invites"),
        Some(&alice.u.access),
        json!({ "usernames": [bob.u.name] }),
    )
    .await;
    accept_invite(&srv, &bob.u, &g).await;
    let mut seen = std::collections::HashSet::new();
    for i in 0..5 {
        let (s, v) = srv
            .post(
                &format!("/v1/groups/{g}/key-packages"),
                Some(&alice.u.access),
                json!({ "devices": [bob.u.device] }),
            )
            .await;
        assert_eq!(s, 200, "{v}");
        let p = v["packages"][0]["package"].as_str().unwrap().to_owned();
        // Three distinct one-time packages, then the same last-resort one each time.
        assert_eq!(seen.insert(p), i <= 3, "claim {i}");
    }
    assert_eq!(seen.len(), 4);
    // Members who aren't admins can only claim for their own devices.
    let (s, v) = srv
        .post(
            &format!("/v1/groups/{g}/key-packages"),
            Some(&bob.u.access),
            json!({ "devices": [alice.u.device] }),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["packages"].as_array().map(Vec::len)),
        (200, Some(0))
    );
    // A non-admin can't commit adding someone else's device.
    let (s, v) = srv
        .post(
            &format!("/v1/groups/{g}/key-packages"),
            Some(&alice.u.access),
            json!({ "devices": [bob.u.device] }),
        )
        .await;
    assert_eq!(s, 200);
    let r = alice.op(
        "add",
        json!({ "group_id": gid_b64(&g), "key_packages": [v["packages"][0]["package"]] }),
    );
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&alice.u.access),
            json!({ "epoch": 0, "commit": r["commit"], "adds": [bob.u.device] }),
        )
        .await;
    assert_eq!(s, 400, "adds without a welcome are refused");
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&alice.u.access),
            json!({ "epoch": 0, "commit": r["commit"], "welcome": r["welcome"], "adds": [bob.u.device, bob.u.device] }),
        )
        .await;
    assert_eq!(s, 403, "duplicate adds are refused");
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&alice.u.access),
            json!({ "epoch": 0, "commit": r["commit"], "welcome": r["welcome"], "adds": [bob.u.device] }),
        )
        .await;
    assert_eq!(s, 200);
    alice.op("confirm", json!({ "group_id": gid_b64(&g) }));
    gsync(&srv, &mut bob).await;
    let (s, _, _) = gsend(&srv, &mut bob, &g, "in").await;
    assert_eq!(s, 200);
}

#[tokio::test]
async fn revoked_devices_lose_group_access_and_new_devices_join() {
    let srv = server().await;
    let (a, b) = pair_bare(&srv).await;
    let a2 = link_device(&srv, &a, "Tablet").await;
    let mut alice = mls_user(&srv, a).await;
    let mut tablet = mls_user(&srv, a2).await;
    let mut bob = mls_user(&srv, b).await;

    let g = make_group(&srv, &mut alice, json!({})).await;
    srv.post(
        &format!("/v1/groups/{g}/invites"),
        Some(&alice.u.access),
        json!({ "usernames": [bob.u.name] }),
    )
    .await;
    accept_invite(&srv, &bob.u, &g).await;
    // One commit adds Bob's device and Alice's own second device.
    assert_eq!(add_pending(&srv, &mut alice, &g).await, 200);
    gsync(&srv, &mut tablet).await;
    gsync(&srv, &mut bob).await;
    let (s, _, _) = gsend(&srv, &mut bob, &g, "to both of alice's devices").await;
    assert_eq!(s, 200);
    assert_eq!(
        gsync(&srv, &mut alice).await.0,
        vec!["to both of alice's devices"]
    );
    assert_eq!(
        gsync(&srv, &mut tablet).await.0,
        vec!["to both of alice's devices"]
    );

    // Queued for the tablet, then the tablet is revoked: the queue for it is dropped
    // and nothing new is queued, before any MLS commit.
    let (s, _, _) = gsend(&srv, &mut bob, &g, "queued").await;
    assert_eq!(s, 200);
    let (cid, nonce) = srv.challenge("revoke").await;
    let sig = b64(&alice
        .u
        .key
        .sign(&msg(&["revoke", &nonce, &tablet.u.device]))
        .to_bytes());
    let (s, v) = srv
        .call(
            "DELETE",
            &format!("/v1/devices/{}", tablet.u.device),
            Some(&alice.u.access),
            Some(json!({ "challenge_id": cid, "signature": sig })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    let queued: i64 =
        sqlx::query_scalar("SELECT count(*) FROM group_deliveries WHERE device_id = $1")
            .bind(uuid::Uuid::parse_str(&tablet.u.device).unwrap())
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(queued, 0);
    let roster = srv.get(&format!("/v1/groups/{g}"), &bob.u.access).await.1;
    assert_eq!(roster["stale"][0]["device"], tablet.u.device.as_str());
    // Bob's app removes the revoked leaf.
    assert_eq!(remove_stale(&srv, &mut bob, &g).await, 200);
    let (_, res) = gsync(&srv, &mut alice).await;
    assert!(
        res.iter()
            .any(|r| r["removed"] == json!([tablet.identity()])),
        "{res:?}"
    );
    let (_, _, secret) = gsend(&srv, &mut alice, &g, "after revoke").await;
    assert!(
        tablet
            .try_op("process", json!({ "message": secret }))
            .get("error")
            .is_some()
    );
    assert_eq!(gsync(&srv, &mut bob).await.0, vec!["after revoke"]);
}

#[tokio::test]
async fn group_links_expire_can_be_revoked_need_approval_and_respect_blocks() {
    let srv = server().await;
    let a = register(&srv, "la").await;
    let mut alice = mls_user(&srv, a).await;
    let g = make_group(&srv, &mut alice, json!({ "timer_s": null })).await;
    assert!(srv.get(&format!("/v1/groups/{g}"), &alice.u.access).await.1["timer_s"].is_null());

    let preview = b64(b"encrypted-preview-the-server-cannot-read");
    let (s, link) = srv
        .post(
            &format!("/v1/groups/{g}/links"),
            Some(&alice.u.access),
            json!({ "ttl_s": 3600, "max_uses": 2, "preview": preview }),
        )
        .await;
    assert_eq!(s, 200, "{link}");
    let token = link["token"].as_str().unwrap().to_owned();

    let eve = register(&srv, "le").await;
    let (s, v) = srv
        .post(
            "/v1/group-links/resolve",
            Some(&eve.access),
            json!({ "token": token }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(
        (
            v["preview"].as_str(),
            v["from"].as_str(),
            v["approval"].as_bool()
        ),
        (
            Some(preview.as_str()),
            Some(alice.u.name.as_str()),
            Some(false)
        )
    );
    let (s, v) = srv
        .post(
            "/v1/group-links/join",
            Some(&eve.access),
            json!({ "token": token }),
        )
        .await;
    assert_eq!((s.as_u16(), v["status"].as_str()), (200, Some("joined")));

    // With approval on, the next person waits for an admin.
    let (s, _) = srv
        .call(
            "PATCH",
            &format!("/v1/groups/{g}"),
            Some(&alice.u.access),
            Some(json!({ "approval": true })),
        )
        .await;
    assert_eq!(s, 200);
    let frank = register(&srv, "lf").await;
    let (s, v) = srv
        .post(
            "/v1/group-links/join",
            Some(&frank.access),
            json!({ "token": token }),
        )
        .await;
    assert_eq!((s.as_u16(), v["status"].as_str()), (200, Some("requested")));
    assert_eq!(
        srv.get(&format!("/v1/groups/{g}"), &frank.access).await.0,
        404
    );
    assert_eq!(
        srv.get("/v1/groups", &frank.access).await.1["requests"],
        json!([g])
    );
    let roster = srv.get(&format!("/v1/groups/{g}"), &alice.u.access).await.1;
    assert_eq!(roster["requests"][0]["username"], frank.name.as_str());
    // Only admins approve.
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/requests/{}/approve", frank.name),
            Some(&eve.access),
            json!({}),
        )
        .await;
    assert_eq!(s, 403);
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/requests/{}/approve", frank.name),
            Some(&alice.u.access),
            json!({}),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(
        srv.get(&format!("/v1/groups/{g}"), &frank.access).await.0,
        200
    );

    // Used up (max 2 uses), revoked, or expired: all the same 404.
    let george = register(&srv, "lg").await;
    let (s, _) = srv
        .post(
            "/v1/group-links/join",
            Some(&george.access),
            json!({ "token": token }),
        )
        .await;
    assert_eq!(s, 404);
    let (_, l2) = srv
        .post(
            &format!("/v1/groups/{g}/links"),
            Some(&alice.u.access),
            json!({ "ttl_s": 3600 }),
        )
        .await;
    let (s, _) = srv
        .call(
            "DELETE",
            &format!("/v1/groups/{g}/links/{}", l2["id"].as_str().unwrap()),
            Some(&alice.u.access),
            None,
        )
        .await;
    assert_eq!(s, 200);
    let (s, _) = srv
        .post(
            "/v1/group-links/resolve",
            Some(&george.access),
            json!({ "token": l2["token"] }),
        )
        .await;
    assert_eq!(s, 404);
    let (_, l3) = srv
        .post(
            &format!("/v1/groups/{g}/links"),
            Some(&alice.u.access),
            json!({ "ttl_s": 60 }),
        )
        .await;
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    sqlx::query("UPDATE group_links SET expires_at = now() - interval '1 second' WHERE id = $1")
        .bind(uuid::Uuid::parse_str(l3["id"].as_str().unwrap()).unwrap())
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let (s, _) = srv
        .post(
            "/v1/group-links/join",
            Some(&george.access),
            json!({ "token": l3["token"] }),
        )
        .await;
    assert_eq!(s, 404);
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/links"),
            Some(&eve.access),
            json!({ "ttl_s": 3600 }),
        )
        .await;
    assert_eq!(s, 403, "members who aren't admins can't make links");
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/links"),
            Some(&alice.u.access),
            json!({ "ttl_s": 999_999_999 }),
        )
        .await;
    assert_eq!(s, 400);

    // Someone blocked by the link's creator can't use it.
    let (_, l4) = srv
        .post(
            &format!("/v1/groups/{g}/links"),
            Some(&alice.u.access),
            json!({ "ttl_s": 3600 }),
        )
        .await;
    srv.post(
        "/v1/blocks",
        Some(&alice.u.access),
        json!({ "username": george.name }),
    )
    .await;
    let (s, _) = srv
        .post(
            "/v1/group-links/resolve",
            Some(&george.access),
            json!({ "token": l4["token"] }),
        )
        .await;
    assert_eq!(s, 404);

    // Block group: Eve leaves and can't come back by link or invite.
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/block"),
            Some(&eve.access),
            json!({}),
        )
        .await;
    assert_eq!(s, 200);
    let (s, _) = srv
        .post(
            "/v1/group-links/join",
            Some(&eve.access),
            json!({ "token": l4["token"] }),
        )
        .await;
    assert_eq!(s, 404);
    srv.call(
        "PUT",
        "/v1/groups/settings",
        Some(&eve.access),
        Some(json!({ "from_strangers": true })),
    )
    .await;
    srv.post(
        &format!("/v1/groups/{g}/invites"),
        Some(&alice.u.access),
        json!({ "usernames": [eve.name] }),
    )
    .await;
    assert!(
        srv.get("/v1/groups", &eve.access).await.1["invites"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    // Invites from strangers follow the invitee's setting.
    let harry = register(&srv, "lh").await;
    assert_eq!(
        srv.get("/v1/groups/settings", &harry.access).await.1,
        json!({ "from_strangers": false })
    );
    srv.post(
        &format!("/v1/groups/{g}/invites"),
        Some(&alice.u.access),
        json!({ "usernames": [harry.name] }),
    )
    .await;
    assert!(
        srv.get("/v1/groups", &harry.access).await.1["invites"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    srv.call(
        "PUT",
        "/v1/groups/settings",
        Some(&harry.access),
        Some(json!({ "from_strangers": true })),
    )
    .await;
    srv.post(
        &format!("/v1/groups/{g}/invites"),
        Some(&alice.u.access),
        json!({ "usernames": [harry.name] }),
    )
    .await;
    let inv = srv.get("/v1/groups", &harry.access).await.1["invites"][0].clone();
    assert_eq!(
        (inv["group"].as_str(), inv["from"].as_str()),
        (Some(g.as_str()), Some(alice.u.name.as_str()))
    );
    // Turning the setting off drops pending stranger invites.
    srv.call(
        "PUT",
        "/v1/groups/settings",
        Some(&harry.access),
        Some(json!({ "from_strangers": false })),
    )
    .await;
    assert!(
        srv.get("/v1/groups", &harry.access).await.1["invites"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    // Roles: the last admin can't step down; when they leave, the longest-standing
    // member becomes admin.
    let (s, v) = srv
        .call(
            "PUT",
            &format!("/v1/groups/{g}/members/{}", alice.u.name),
            Some(&alice.u.access),
            Some(json!({ "role": "member" })),
        )
        .await;
    assert_eq!((s.as_u16(), v["error"].as_str()), (409, Some("last_admin")));
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/leave"),
            Some(&alice.u.access),
            json!({}),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(
        srv.get(&format!("/v1/groups/{g}"), &frank.access).await.1["role"],
        "admin"
    );

    // Reports: only for groups you know, with a valid reason; evidence is optional.
    let (s, _) = srv
        .post("/v1/reports", Some(&frank.access), json!({ "kind": "group", "target": g, "reason": "spam", "evidence": "a message I chose to include" }))
        .await;
    assert_eq!(s, 200);
    let (s, _) = srv
        .post(
            "/v1/reports",
            Some(&george.access),
            json!({ "kind": "group", "target": g, "reason": "spam" }),
        )
        .await;
    assert_eq!(s, 404);
    let (s, _) = srv
        .post(
            "/v1/reports",
            Some(&frank.access),
            json!({ "kind": "group", "target": g, "reason": "because" }),
        )
        .await;
    assert_eq!(s, 400);
    let (s, _) = srv
        .post(
            "/v1/reports",
            Some(&frank.access),
            json!({ "kind": "account", "target": george.name, "reason": "harassment" }),
        )
        .await;
    assert_eq!(s, 200);
    // 1:1 reports (Phase 12): with picked evidence; never yourself or a missing account.
    let (s, _) = srv
        .post(
            "/v1/reports",
            Some(&frank.access),
            json!({ "kind": "account", "target": george.name, "reason": "spam", "evidence": "george: buy my coins" }),
        )
        .await;
    assert_eq!(s, 200);
    for target in [frank.name.as_str(), "nobody_here_at_all"] {
        let (s, _) = srv
            .post(
                "/v1/reports",
                Some(&frank.access),
                json!({ "kind": "account", "target": target, "reason": "spam" }),
            )
            .await;
        assert_eq!(s, 404, "{target}");
    }
    let (s, _) = srv
        .post(
            "/v1/reports",
            Some(&frank.access),
            json!({ "kind": "account", "target": george.name, "reason": "spam", "evidence": "x".repeat(12_001) }),
        )
        .await;
    assert_eq!(s, 400);
    // Nobody can read report contents through the app role, not even elevated (the
    // sweep may read only created_at).
    for q in [
        "SELECT evidence FROM reports LIMIT 1",
        "SELECT reporter::text FROM reports LIMIT 1",
        "SELECT target_id::text FROM reports LIMIT 1",
        "SELECT reason FROM reports LIMIT 1",
    ] {
        let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
        let read = sqlx::query_scalar::<_, Option<String>>(q)
            .fetch_optional(&mut *tx)
            .await;
        assert!(read.is_err(), "the app role must not run: {q}");
    }
}

#[tokio::test]
async fn group_creation_is_rate_limited() {
    let srv = server().await;
    let a = register(&srv, "rl").await;
    let mut hit = None;
    for i in 0..11 {
        let (s, _) = srv
            .post(
                "/v1/groups",
                Some(&a.access),
                json!({ "id": uuid::Uuid::new_v4() }),
            )
            .await;
        if s == 429 {
            hit = Some(i);
            break;
        }
        assert_eq!(s, 200);
    }
    assert_eq!(hit, Some(10));
    let (s, _) = srv
        .post(
            "/v1/groups",
            Some(&a.access),
            json!({ "id": uuid::Uuid::new_v4(), "timer_s": 1 }),
        )
        .await;
    assert!(s == 400 || s == 429);
}

// ---------------------------------------------------------------- key transparency

/// Publishes until none of `names` is waiting (other tests publish too, and only one
/// publisher runs at a time).
async fn kt_publish(srv: &Srv, names: &[&str]) {
    let kt = srv.state.kt().await.unwrap();
    for _ in 0..200 {
        kt.publish_pending().await.unwrap();
        let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
        let labels: Vec<Vec<u8>> = names.iter().map(|n| n.as_bytes().to_vec()).collect();
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM kt_pending WHERE label = ANY($1)")
            .bind(&labels)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        if n == 0 {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("never published");
}

async fn kt_keys(srv: &Srv) -> sky_kt::Keys {
    let (s, v) = srv.call("GET", "/v1/kt/keys", None, None).await;
    assert_eq!(s, 200, "{v}");
    sky_kt::Keys {
        signing: unb64(v["signing_key"].as_str().unwrap())
            .try_into()
            .unwrap(),
        vrf: unb64(v["vrf_key"].as_str().unwrap()).try_into().unwrap(),
    }
}

fn kt_head(v: &Value) -> sky_kt::Head {
    sky_kt::Head {
        epoch: v["epoch"].as_u64().unwrap(),
        root: unb64(v["root"].as_str().unwrap()).try_into().unwrap(),
        signature: unb64(v["signature"].as_str().unwrap()).try_into().unwrap(),
    }
}

fn identity(k: &str) -> sky_kt::Entry {
    sky_kt::Entry::Identity(unb64(k).try_into().unwrap())
}

#[tokio::test]
async fn key_transparency_lookups_verify_for_connections_only() {
    let srv = server().await;
    let keys = kt_keys(&srv).await;
    let (a, b) = pair(&srv).await;
    let c = register(&srv, "kc").await;
    kt_publish(&srv, &[&a.name, &b.name]).await;

    // Bob checks Alice's key against the log, on his side, with the pinned keys.
    let (s, v) = srv
        .get(&format!("/v1/kt/lookup/{}", a.name), &b.access)
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["pending"], false);
    let found = sky_kt::verify_lookup(
        &keys,
        &kt_head(&v["head"]),
        &a.name,
        &unb64(v["proof"].as_str().unwrap()),
    )
    .unwrap();
    assert_eq!((found.version, found.entry), (1, identity(&ec_key(7))));
    // The proof is for Alice only.
    assert!(
        sky_kt::verify_lookup(
            &keys,
            &kt_head(&v["head"]),
            &b.name,
            &unb64(v["proof"].as_str().unwrap())
        )
        .is_err()
    );

    // Strangers can't look her up; nobody can without a token.
    let (s, _) = srv
        .get(&format!("/v1/kt/lookup/{}", a.name), &c.access)
        .await;
    assert_ne!(s, 200);
    let (s, _) = srv
        .call("GET", &format!("/v1/kt/lookup/{}", a.name), None, None)
        .await;
    assert_eq!(s, 401);

    // Alice monitors her own entry: one version, her key.
    let (s, v) = srv.get("/v1/kt/history", &a.access).await;
    assert_eq!(s, 200, "{v}");
    let h = sky_kt::verify_history(
        &keys,
        &kt_head(&v["head"]),
        &a.name,
        &unb64(v["proof"].as_str().unwrap()),
    )
    .unwrap();
    assert_eq!(
        h.iter().map(|x| x.entry.clone()).collect::<Vec<_>>(),
        vec![identity(&ec_key(7))]
    );

    // A new account isn't in the log until the next epoch, and says so.
    let (s, _) = srv
        .call(
            "PUT",
            "/v1/keys",
            Some(&c.access),
            Some(signal_upload(&c, &ec_key(9), 1)),
        )
        .await;
    assert_eq!(s, 200);
    let (_, v) = srv.get("/v1/kt/history", &c.access).await;
    if v["head"].is_null() {
        assert_eq!(v["pending"], true, "{v}");
    }
    // A linked device with the same identity adds no version.
    let a2 = link_device(&srv, &a, "kt2").await;
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/keys",
            Some(&a2.access),
            Some(signal_upload(&a2, &ec_key(7), 1)),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    kt_publish(&srv, &[&a.name, &c.name]).await;
    let (_, v) = srv.get("/v1/kt/history", &a.access).await;
    let h = sky_kt::verify_history(
        &keys,
        &kt_head(&v["head"]),
        &a.name,
        &unb64(v["proof"].as_str().unwrap()),
    )
    .unwrap();
    assert_eq!(h.len(), 1);

    // The directory lives in Postgres: a fresh instance (a restart, another server)
    // serves the same, verifiable answer.
    let other = sky_server::kt::Kt::new(srv.db.clone(), sky_server::kt::KtKeys::development())
        .await
        .unwrap();
    let (head, proof) = other.lookup(&a.name).await.unwrap();
    let head = sky_kt::Head {
        epoch: head.epoch,
        root: head.root,
        signature: head.signature,
    };
    assert_eq!(
        sky_kt::verify_lookup(&keys, &head, &a.name, &proof)
            .unwrap()
            .entry,
        identity(&ec_key(7))
    );
}

#[tokio::test]
async fn key_changes_and_deletion_stay_in_the_log() {
    let srv = server().await;
    let keys = kt_keys(&srv).await;
    let u = register(&srv, "kr").await;
    let (s, _) = srv
        .call(
            "PUT",
            "/v1/keys",
            Some(&u.access),
            Some(signal_upload(&u, &ec_key(7), 1)),
        )
        .await;
    assert_eq!(s, 200);
    kt_publish(&srv, &[&u.name]).await;

    // Recovery on a new phone brings a new identity key: a new version, visible to the
    // owner (and to anyone who looks).
    let (s, v, key) = recover(&srv, &u.name, &u.recovery, None).await;
    assert_eq!(s, 200, "{v}");
    let fresh = User {
        name: u.name.clone(),
        key,
        recovery: u.recovery,
        device: v["device_id"].as_str().unwrap().into(),
        access: v["access_token"].as_str().unwrap().into(),
        refresh: v["refresh_token"].as_str().unwrap_or_default().into(),
        sky_id: u.sky_id.clone(),
    };
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/keys",
            Some(&fresh.access),
            Some(signal_upload(&fresh, &ec_key(8), 1)),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    kt_publish(&srv, &[&u.name]).await;
    let (_, v) = srv.get("/v1/kt/history", &fresh.access).await;
    let h = sky_kt::verify_history(
        &keys,
        &kt_head(&v["head"]),
        &u.name,
        &unb64(v["proof"].as_str().unwrap()),
    )
    .unwrap();
    assert_eq!(
        h.iter()
            .map(|x| (x.version, x.entry.clone()))
            .collect::<Vec<_>>(),
        vec![(2, identity(&ec_key(8))), (1, identity(&ec_key(7)))]
    );

    // Deleting the account leaves a tombstone, not a hole.
    assert_eq!(delete_account(&srv, &fresh).await, 200);
    kt_publish(&srv, &[&u.name]).await;
    let kt = srv.state.kt().await.unwrap();
    let (head, proof) = kt.lookup(&u.name).await.unwrap();
    let head = sky_kt::Head {
        epoch: head.epoch,
        root: head.root,
        signature: head.signature,
    };
    let last = sky_kt::verify_lookup(&keys, &head, &u.name, &proof).unwrap();
    assert_eq!((last.version, last.entry), (3, sky_kt::Entry::Deleted));
}

#[tokio::test]
async fn mls_device_keys_are_logged_and_follow_linking_removal_and_deletion() {
    let srv = server().await;
    let keys = kt_keys(&srv).await;
    let (a, b) = pair_bare(&srv).await;
    let a2 = link_device(&srv, &a, "Tablet").await;
    let c = register(&srv, "kd").await;
    let mls = sky_kt::mls_label(&a.name);
    let mut alice = mls_user(&srv, a).await;
    let mut tablet = mls_user(&srv, a2).await;
    let key_of = |m: &mut Mls| -> [u8; 32] {
        let v = m.op("identity", json!({}));
        unb64(v["signature_key"].as_str().unwrap())
            .try_into()
            .unwrap()
    };
    let (k1, k2) = (key_of(&mut alice), key_of(&mut tablet));
    kt_publish(&srv, &[&mls]).await;
    let path = format!("/v1/kt/lookup/{}/devices", alice.u.name);
    let devices_seen_by = |u: &User| {
        let path = path.clone();
        let access = u.access.clone();
        let srv = &srv;
        let keys = keys.clone();
        let mls = mls.clone();
        async move {
            let (s, v) = srv.get(&path, &access).await;
            if s != 200 {
                return Err(s);
            }
            Ok(sky_kt::verify_lookup(
                &keys,
                &kt_head(&v["head"]),
                &mls,
                &unb64(v["proof"].as_str().unwrap()),
            )
            .unwrap()
            .entry)
        }
    };

    // A connection sees both of Alice's devices, verified against the signed head.
    assert_eq!(
        devices_seen_by(&b).await,
        Ok(sky_kt::Entry::MlsDevices(vec![k1.min(k2), k1.max(k2)]))
    );
    // A stranger can't; someone in a group with her can.
    assert_eq!(devices_seen_by(&c).await, Err(StatusCode::NOT_FOUND));
    let g = make_group(&srv, &mut alice, json!({})).await;
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    sqlx::query("INSERT INTO group_members (group_id, account_id) SELECT $1::uuid, id FROM accounts WHERE username = $2")
        .bind(uuid::Uuid::parse_str(&g).unwrap())
        .bind(&c.name)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(devices_seen_by(&c).await.is_ok());

    // Removing the tablet takes its key out of the log.
    let (cid, nonce) = srv.challenge("revoke").await;
    let sig = b64(&alice
        .u
        .key
        .sign(&msg(&["revoke", &nonce, &tablet.u.device]))
        .to_bytes());
    let (s, v) = srv
        .call(
            "DELETE",
            &format!("/v1/devices/{}", tablet.u.device),
            Some(&alice.u.access),
            Some(json!({ "challenge_id": cid, "signature": sig })),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    kt_publish(&srv, &[&mls]).await;
    assert_eq!(
        devices_seen_by(&b).await,
        Ok(sky_kt::Entry::MlsDevices(vec![k1]))
    );

    // Alice sees every version of her own device set.
    let (s, v) = srv.get("/v1/kt/history/devices", &alice.u.access).await;
    assert_eq!(s, 200, "{v}");
    let h = sky_kt::verify_history(
        &keys,
        &kt_head(&v["head"]),
        &mls,
        &unb64(v["proof"].as_str().unwrap()),
    )
    .unwrap();
    assert_eq!(h[0].entry, sky_kt::Entry::MlsDevices(vec![k1]));
    assert!(h.len() >= 2, "linking and removal are both versions: {h:?}");

    // Deleting the account leaves a tombstone under both labels.
    assert_eq!(delete_account(&srv, &alice.u).await, 200);
    kt_publish(&srv, &[&mls, &alice.u.name]).await;
    let kt = srv.state.kt().await.unwrap();
    let (head, proof) = kt.lookup(&mls).await.unwrap();
    let head = sky_kt::Head {
        epoch: head.epoch,
        root: head.root,
        signature: head.signature,
    };
    assert_eq!(
        sky_kt::verify_lookup(&keys, &head, &mls, &proof)
            .unwrap()
            .entry,
        sky_kt::Entry::Deleted
    );
}

#[tokio::test]
async fn anyone_can_audit_that_the_log_only_grows() {
    let srv = server().await;
    let keys = kt_keys(&srv).await;
    for _ in 0..2 {
        let u = register(&srv, "ka").await;
        srv.call(
            "PUT",
            "/v1/keys",
            Some(&u.access),
            Some(signal_upload(&u, &ec_key(3), 1)),
        )
        .await;
        kt_publish(&srv, &[&u.name]).await;
    }
    // Signed heads, public.
    let (s, v) = srv
        .call("GET", "/v1/kt/heads?after=0&limit=500", None, None)
        .await;
    assert_eq!(s, 200, "{v}");
    let latest = v["latest"].as_u64().unwrap();
    assert!(latest >= 2);
    let (s, v) = srv
        .call(
            "GET",
            &format!("/v1/kt/heads?after={}", latest - 2),
            None,
            None,
        )
        .await;
    assert_eq!(s, 200);
    let heads: Vec<sky_kt::Head> = v["heads"].as_array().unwrap().iter().map(kt_head).collect();
    for h in &heads {
        h.verify(&keys.signing).unwrap();
    }
    // Append-only proof from the older to the newer epoch, checked with AKD's auditor.
    let (start, end) = (heads[0].epoch, heads.last().unwrap().epoch);
    let (s, v) = srv
        .call(
            "GET",
            &format!("/v1/kt/audit?start={start}&end={end}"),
            None,
            None,
        )
        .await;
    assert_eq!(s, 200, "{v}");
    use protobuf::Message;
    let raw = unb64(v["proof"].as_str().unwrap());
    let pb = akd::proto::specs::types::AppendOnlyProof::parse_from_bytes(&raw).unwrap();
    let proof = akd::AppendOnlyProof::try_from(&pb).unwrap();
    let roots: Vec<[u8; 32]> = heads.iter().map(|h| h.root).collect();
    akd::auditor::audit_verify::<sky_kt::Config>(roots.clone(), proof.clone())
        .await
        .unwrap();
    // Roots that don't match what was published fail.
    let mut bad = roots.clone();
    bad[1][0] ^= 1;
    assert!(
        akd::auditor::audit_verify::<sky_kt::Config>(bad, proof)
            .await
            .is_err()
    );
    // Bounded ranges only.
    for q in ["start=0&end=1", "start=5&end=5", "start=1&end=1000"] {
        let (s, _) = srv
            .call("GET", &format!("/v1/kt/audit?{q}"), None, None)
            .await;
        assert_eq!(s, 400, "{q}");
    }
}

#[tokio::test]
async fn the_log_cannot_be_rewritten_or_reopened_with_other_keys() {
    let srv = server().await;
    let u = register(&srv, "kw").await;
    srv.call(
        "PUT",
        "/v1/keys",
        Some(&u.access),
        Some(signal_upload(&u, &ec_key(4), 1)),
    )
    .await;
    kt_publish(&srv, &[&u.name]).await;
    // Even elevated, the app role can only add: published values and heads are fixed.
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    for q in [
        "UPDATE kt_heads SET signature = signature",
        "DELETE FROM kt_heads",
        "UPDATE kt_values SET value = value",
        "DELETE FROM kt_values",
        "DELETE FROM kt_store",
        "UPDATE kt_meta SET vrf_key = vrf_key",
    ] {
        let mut sp = sqlx::Acquire::begin(&mut tx).await.unwrap();
        let e = sqlx::query(q).execute(&mut *sp).await.unwrap_err();
        assert!(e.to_string().contains("permission denied"), "{q}: {e}");
        sp.rollback().await.unwrap();
    }
    tx.rollback().await.unwrap();
    // Other keys over the same directory are refused.
    let (s, v) = sky_server::kt::KtKeys::generate_env();
    let other = sky_server::kt::KtKeys::from_env_values(&s, &v).unwrap();
    assert!(
        sky_server::kt::Kt::new(srv.db.clone(), other)
            .await
            .is_err()
    );
    // While another instance holds the publish lock, this one doesn't publish.
    let mut held = srv.db.acquire().await.unwrap();
    let mut got = false;
    for _ in 0..200 {
        got = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
            .bind(sky_server::kt::PUBLISH_LOCK)
            .fetch_one(&mut *held)
            .await
            .unwrap();
        if got {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(got);
    let w = register(&srv, "kl").await;
    srv.call(
        "PUT",
        "/v1/keys",
        Some(&w.access),
        Some(signal_upload(&w, &ec_key(5), 1)),
    )
    .await;
    assert_eq!(
        srv.state
            .kt()
            .await
            .unwrap()
            .publish_pending()
            .await
            .unwrap(),
        None
    );
    sqlx::query("SELECT pg_advisory_unlock($1)")
        .bind(sky_server::kt::PUBLISH_LOCK)
        .execute(&mut *held)
        .await
        .unwrap();
    drop(held);
    kt_publish(&srv, &[&w.name]).await;
}

#[tokio::test]
async fn accounts_missing_from_the_log_are_backfilled_and_audits_pass_remotely() {
    let srv = server().await;
    let keys = kt_keys(&srv).await;
    // An account whose key never made it into the log (from before Phase 10).
    let u = register(&srv, "kb").await;
    srv.call(
        "PUT",
        "/v1/keys",
        Some(&u.access),
        Some(signal_upload(&u, &ec_key(6), 1)),
    )
    .await;
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    sqlx::query("DELETE FROM kt_pending WHERE label = $1")
        .bind(u.name.as_bytes())
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    // The next server start queues it, with the key the server holds, and it publishes.
    sky_server::kt::Kt::new(srv.db.clone(), sky_server::kt::KtKeys::development())
        .await
        .unwrap();
    kt_publish(&srv, &[&u.name]).await;
    let (_, v) = srv.get("/v1/kt/history", &u.access).await;
    let h = sky_kt::verify_history(
        &keys,
        &kt_head(&v["head"]),
        &u.name,
        &unb64(v["proof"].as_str().unwrap()),
    )
    .unwrap();
    assert_eq!(h[0].entry, identity(&ec_key(6)));

    // The outside auditor, over HTTP, from a recent epoch.
    let latest = srv
        .call("GET", "/v1/kt/heads?after=0&limit=1", None, None)
        .await
        .1["latest"]
        .as_u64()
        .unwrap();
    let from = latest.saturating_sub(5).max(1);
    let last = sky_server::kt::audit_remote(&srv.base, &keys.signing, from)
        .await
        .unwrap();
    assert!(last >= latest);
    // With the wrong pinned key it refuses.
    let wrong = [7u8; 32];
    let wrong = ed25519_dalek::SigningKey::from_bytes(&wrong)
        .verifying_key()
        .to_bytes();
    assert!(
        sky_server::kt::audit_remote(&srv.base, &wrong, from)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn only_one_server_instance_is_active_at_a_time() {
    use sqlx::Connection;
    let mut first = sqlx::PgConnection::connect(&app_url()).await.unwrap();
    let mut second = sqlx::PgConnection::connect(&app_url()).await.unwrap();
    // Another test run's server might hold it briefly; wait for our turn.
    assert!(
        sky_server::take_active_lock(&mut first, true)
            .await
            .unwrap()
    );
    assert!(
        !sky_server::take_active_lock(&mut second, false)
            .await
            .unwrap()
    );
    // The standby takes over as soon as the active one goes away.
    let standby = tokio::spawn(async move {
        let got = sky_server::take_active_lock(&mut second, true)
            .await
            .unwrap();
        (got, second)
    });
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(!standby.is_finished());
    first.close().await.unwrap();
    let (got, second) = tokio::time::timeout(std::time::Duration::from_secs(10), standby)
        .await
        .unwrap()
        .unwrap();
    assert!(got);
    second.close().await.unwrap();
}

#[tokio::test]
async fn registration_is_also_limited_per_network_range() {
    let srv = server_with(vec!["127.0.0.1".parse().unwrap()]).await;
    // 120 an hour from one /24, even spread over many addresses (30 each).
    let base = (OsRng.next_u32() % 200) as u8 + 20;
    let mut limited = None;
    for i in 0..130u32 {
        let ip = format!("198.51.{base}.{}", i % 200 + 1);
        let s = register_from(&srv, &ip).await;
        if s == 429 {
            limited = Some(i);
            break;
        }
        assert_eq!(s, 200, "registration {i} from {ip}");
    }
    assert_eq!(
        limited,
        Some(sky_server::routes::identity::REGISTER_PER_RANGE_HOUR)
    );
}

async fn register_from(srv: &Srv, ip: &str) -> StatusCode {
    let key = new_key();
    let pk = b64(key.verifying_key().as_bytes());
    let name = uname("rr");
    let (s, v) = srv
        .http
        .post(format!("{}/v1/auth/challenge", srv.base))
        .header("x-forwarded-for", ip)
        .json(&json!({ "purpose": "register" }))
        .send()
        .await
        .map(|r| (r.status(), r))
        .unwrap();
    assert_eq!(s, 200);
    let v: Value = v.json().await.unwrap();
    let sig = b64(&key
        .sign(&msg(&[
            "register",
            v["nonce"].as_str().unwrap(),
            &name,
            &pk,
        ]))
        .to_bytes());
    srv.http
        .post(format!("{}/v1/accounts", srv.base))
        .header("x-forwarded-for", ip)
        .json(&json!({
            "challenge_id": v["challenge_id"], "username": name, "public_key": pk, "signature": sig,
            "recovery_verifier": b64(&[1u8; 32]),
        }))
        .send()
        .await
        .unwrap()
        .status()
}

#[tokio::test]
async fn old_apps_are_told_to_update_and_responses_carry_strict_headers() {
    let srv = server().await;
    let u = register(&srv, "kv").await;
    let get = |v: Option<&'static str>| {
        let mut rb = srv
            .http
            .get(format!("{}/v1/me", srv.base))
            .bearer_auth(&u.access);
        if let Some(v) = v {
            rb = rb.header("x-sky-app", v);
        }
        rb.send()
    };
    // No minimum: everyone passes.
    assert_eq!(get(Some("0.1.0")).await.unwrap().status(), 200);
    *srv.state.min_app_version.write().unwrap() = Some((0, 10, 0));
    let r = get(Some("0.9.9")).await.unwrap();
    assert_eq!(r.status(), 426);
    assert_eq!(
        r.json::<Value>().await.unwrap(),
        json!({ "error": "upgrade_required", "min": "0.10.0" })
    );
    assert_eq!(get(Some("garbage")).await.unwrap().status(), 426);
    for ok in ["0.10.0", "v0.10.1", "1.0.0-beta.2", "0.11"] {
        assert_eq!(get(Some(ok)).await.unwrap().status(), 200, "{ok}");
    }
    // Auditors and the web preview send no version.
    let r = get(None).await.unwrap();
    assert_eq!(r.status(), 200);
    for (h, v) in [
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("x-frame-options", "DENY"),
    ] {
        assert_eq!(r.headers().get(h).unwrap(), v, "{h}");
    }
    assert!(
        r.headers()
            .get("content-security-policy")
            .unwrap()
            .to_str()
            .unwrap()
            .contains("default-src 'none'")
    );

    // security.txt only with a configured contact.
    assert_eq!(
        srv.http
            .get(format!("{}/.well-known/security.txt", srv.base))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    *srv.state.security_contact.write().unwrap() = Some("mailto:security@example.test".into());
    let txt = srv
        .http
        .get(format!("{}/.well-known/security.txt", srv.base))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(
        txt.starts_with("Contact: mailto:security@example.test\nExpires: "),
        "{txt}"
    );
}

#[tokio::test]
async fn operators_can_sign_an_account_out_everywhere() {
    let srv = server().await;
    let u = register(&srv, "ko").await;
    let other = register(&srv, "kp").await;
    assert_eq!(srv.get("/v1/me", &u.access).await.0, 200);
    assert_eq!(
        sky_server::revoke_sessions(&srv.db, Some(&u.name))
            .await
            .unwrap(),
        1
    );
    assert_eq!(srv.get("/v1/me", &u.access).await.0, 401);
    let (s, _) = refresh(&srv, &u.key, &u.refresh).await;
    assert_ne!(s, 200);
    // Others are untouched; the device itself stays linked and can sign in again.
    assert_eq!(srv.get("/v1/me", &other.access).await.0, 200);
    let (cid, nonce) = srv.challenge("login").await;
    let sig = b64(&u.key.sign(&msg(&["login", &nonce, &u.device])).to_bytes());
    let (s, v) = srv
        .post(
            "/v1/auth/session",
            None,
            json!({ "device_id": u.device, "challenge_id": cid, "signature": sig }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
}

/// Group reads run without elevation (migration 0013): RLS lets members read their
/// own groups, admins see requests/invites/links, outsiders see nothing, and the
/// helper functions never leave sky.system switched on.
#[tokio::test]
async fn group_reads_need_membership_not_elevation() {
    let srv = server().await;
    let mut alice = mls_user(&srv, register(&srv, "gra").await).await;
    let bob = register(&srv, "grb").await;
    let carol = register(&srv, "grc").await;
    let eve = register(&srv, "gre").await;
    connect(&srv, &alice.u, &bob).await;
    connect(&srv, &alice.u, &carol).await;
    let g = make_group(&srv, &mut alice, json!({ "timer_s": null })).await;
    let (s, v) = srv
        .post(
            &format!("/v1/groups/{g}/invites"),
            Some(&alice.u.access),
            json!({ "usernames": [bob.name, carol.name] }),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    accept_invite(&srv, &bob, &g).await;
    let gid = uuid::Uuid::parse_str(&g).unwrap();
    let id_of = |n: String| {
        let db = srv.db.clone();
        async move {
            sqlx::query_scalar::<_, uuid::Uuid>("SELECT id FROM accounts WHERE username = $1")
                .bind(n)
                .fetch_one(&db)
                .await
                .unwrap()
        }
    };
    let (ida, idb, ide) = (
        id_of(alice.u.name.clone()).await,
        id_of(bob.name.clone()).await,
        id_of(eve.name.clone()).await,
    );

    let counts = |who: uuid::Uuid| {
        let db = srv.db.clone();
        async move {
            let mut tx = sky_server::db::begin_as(&db, who).await.unwrap();
            let mut out = vec![];
            for q in [
                "SELECT count(*) FROM groups WHERE id = $1",
                "SELECT count(*) FROM group_members WHERE group_id = $1",
                "SELECT count(*) FROM group_invites WHERE group_id = $1",
                "SELECT count(*) FROM sky_group_devices($1)",
            ] {
                out.push(
                    sqlx::query_scalar::<_, i64>(q)
                        .bind(gid)
                        .fetch_one(&mut *tx)
                        .await
                        .unwrap(),
                );
            }
            // The helpers restored the setting: still not elevated afterwards.
            let on: bool = sqlx::query_scalar("SELECT sky_system()")
                .fetch_one(&mut *tx)
                .await
                .unwrap();
            assert!(!on, "sky.system leaked");
            // Other people's device rows (push tokens) stay closed.
            let others: i64 =
                sqlx::query_scalar("SELECT count(*) FROM devices WHERE account_id <> $1")
                    .bind(who)
                    .fetch_one(&mut *tx)
                    .await
                    .unwrap();
            assert_eq!(others, 0);
            tx.rollback().await.unwrap();
            out
        }
    };
    // Admin: the group, both members, carol's pending invite, both members' devices.
    assert_eq!(counts(ida).await, vec![1, 2, 1, 2]);
    // Member: the same roster, but not the admin-only invite list.
    assert_eq!(counts(idb).await, vec![1, 2, 0, 2]);
    // Outsider: nothing at all.
    assert_eq!(counts(ide).await, vec![0, 0, 0, 0]);

    // Writes still need explicit elevation, even for a member.
    let mut tx = sky_server::db::begin_as(&srv.db, idb).await.unwrap();
    let n = sqlx::query("UPDATE groups SET approval = true WHERE id = $1")
        .bind(gid)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n.rows_affected(), 0);
    let n = sqlx::query("DELETE FROM group_members WHERE group_id = $1")
        .bind(gid)
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n.rows_affected(), 0);
    tx.rollback().await.unwrap();

    // And the API still answers the same through the narrower rights.
    let roster = srv.get(&format!("/v1/groups/{g}"), &bob.access).await.1;
    assert_eq!(roster["members"].as_array().unwrap().len(), 2);
    assert!(roster.get("invites").is_none());
    assert_eq!(
        srv.get(&format!("/v1/groups/{g}"), &eve.access).await.0,
        404
    );
}

/// §33: keys and secrets never appear in logs. Runs real flows with every log level
/// captured, then looks for this test's tokens, keys, bodies and secrets.
#[tokio::test]
async fn logs_never_contain_secrets() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let body = b"ciphertext-that-must-not-be-logged-0xC0FFEE";
    let (s, v) = send(&srv, &a, &b.name, "message", body, 600).await;
    assert_eq!(s, 200, "{v}");
    let (s, v) = srv.get("/v1/messages", &b.access).await;
    assert_eq!(s, 200, "{v}");
    let (s, fresh) = refresh(&srv, &a.key, &a.refresh).await;
    assert_eq!(s, 200, "{fresh}");
    // A failing request too: errors must not echo what was sent.
    let (s, _) = srv
        .post(
            "/v1/auth/refresh",
            None,
            json!({ "refresh_token": "Zm9yZ2VkLXJlZnJlc2gtdG9rZW4tMTIzNDU2", "signature": "x" }),
        )
        .await;
    assert_ne!(s, 200);
    // Usernames in paths and requests from a recognisable address.
    let (s, _) = srv
        .get(&format!("/v1/directory/{}", a.name), &b.access)
        .await;
    assert!(s == 200 || s == 404, "{s}");
    let c = register_at(&srv, "logip", "203.0.113.77").await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;

    let logs = String::from_utf8_lossy(&LOGS.lock().unwrap()).into_owned();
    assert!(logs.contains("/v1/messages"), "capture is working");
    assert!(
        logs.contains("/v1/directory/{username}"),
        "routes are logged as templates"
    );
    for (what, s) in [
        ("username", &a.name),
        ("username", &b.name),
        ("username", &c.name),
    ] {
        assert!(
            !logs.contains(s.as_str()),
            "a {what} appears in the server's logs"
        );
    }
    assert!(
        !logs.contains("203.0.113.77"),
        "a client IP address appears in the server's logs"
    );
    let secrets = [
        ("access token", a.access.clone()),
        ("refresh token", a.refresh.clone()),
        (
            "rotated access token",
            fresh["access_token"].as_str().unwrap_or("-").to_owned(),
        ),
        (
            "rotated refresh token",
            fresh["refresh_token"].as_str().unwrap_or("-").to_owned(),
        ),
        (
            "forged refresh token",
            "Zm9yZ2VkLXJlZnJlc2gtdG9rZW4tMTIzNDU2".to_owned(),
        ),
        ("message body", b64(body)),
        (
            "message body (plain)",
            String::from_utf8_lossy(body).into_owned(),
        ),
        ("recovery key", b64(&a.recovery)),
        ("device private key", b64(&a.key.to_bytes())),
        ("server secret", "SKY_SERVER_SECRET".to_owned()),
    ];
    for (what, s) in secrets {
        assert!(s.len() >= 8, "{what} too short to search for");
        assert!(!logs.contains(&s), "{what} appears in the server's logs");
    }
}

/// §33 / ADR-006: no presence data from any API a peer can reach. Alice is busy (she
/// sends, refreshes, keeps a socket open); everything Bob can ask about her must carry
/// no "seen / online / last active" field, and "active now" stays empty because she
/// hasn't put him in her Close Circle.
#[tokio::test]
async fn no_api_exposes_presence() {
    let srv = server().await;
    let (a, b) = pair(&srv).await;
    let _socket = ws(&srv, &a.access).await;
    assert_eq!(send(&srv, &a, &b.name, "message", b"hi", 60).await.0, 200);
    let presence = regex_lite(&[
        "seen",
        "online",
        "last_active",
        "lastactive",
        "activity",
        "login",
        "last_used",
        "typing",
        "idle",
        "away",
    ]);
    let mut keys = std::collections::BTreeSet::new();
    for path in [
        format!("/v1/directory/{}", a.name),
        "/v1/connections".into(),
        format!("/v1/keys/{}", a.name),
        format!("/v1/kt/lookup/{}", a.name),
        "/v1/active".into(),
        "/v1/me".into(),
        "/v1/groups".into(),
        "/v1/vibes".into(),
    ] {
        let (s, v) = srv.get(&path, &b.access).await;
        assert!(s.is_success(), "{path}: {s} {v}");
        collect_keys(&v, &mut keys);
        if path == "/v1/active" {
            assert!(
                !v.to_string().contains(&a.name),
                "active without Close Circle: {v}"
            );
        }
    }
    let bad: Vec<_> = keys.iter().filter(|k| presence(k)).collect();
    assert!(
        bad.is_empty(),
        "presence-like fields: {bad:?} (all keys: {keys:?})"
    );
}

fn regex_lite(words: &[&'static str]) -> impl Fn(&str) -> bool {
    let words = words.to_vec();
    move |k: &str| {
        let k = k.to_ascii_lowercase();
        words.iter().any(|w| k.contains(w))
    }
}

fn collect_keys(v: &Value, out: &mut std::collections::BTreeSet<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                out.insert(k.clone());
                collect_keys(x, out);
            }
        }
        Value::Array(a) => a.iter().for_each(|x| collect_keys(x, out)),
        _ => {}
    }
}

// ---------------------------------------------------------------- performance

/// Regression (found by relay_load): sending held its transaction and took a second
/// pool connection, so concurrent sends deadlocked the pool. 16 senders at once on the
/// suite's 5-connection pool must all get through quickly.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_sends_never_exhaust_the_pool() {
    let srv = std::sync::Arc::new(server_with(vec!["127.0.0.1".parse().unwrap()]).await);
    let mut pairs = vec![];
    for i in 0..16 {
        let a = register_at(&srv, "pa", &format!("10.200.{}.1", 2 * i)).await;
        let b = register_at(&srv, "pb", &format!("10.200.{}.1", 2 * i + 1)).await;
        srv.post(
            "/v1/requests",
            Some(&a.access),
            json!({ "username": b.name }),
        )
        .await;
        let id = srv.get("/v1/requests", &b.access).await.1["incoming"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(
            srv.post(
                &format!("/v1/requests/{id}/accept"),
                Some(&b.access),
                json!({})
            )
            .await
            .0,
            200
        );
        let (s, v) = srv
            .call(
                "PUT",
                "/v1/keys",
                Some(&b.access),
                Some(signal_upload(&b, &ec_key(7), 1)),
            )
            .await;
        assert_eq!(s, 200, "{v}");
        pairs.push((a, b));
    }
    let t = std::time::Instant::now();
    let sends = pairs.into_iter().map(|(a, b)| {
        let srv = srv.clone();
        tokio::spawn(async move {
            for n in 0..5 {
                let (s, v) =
                    send(&srv, &a, &b.name, "message", format!("m{n}").as_bytes(), 60).await;
                assert_eq!(s, 200, "{v}");
            }
        })
    });
    for h in sends.collect::<Vec<_>>() {
        h.await.unwrap();
    }
    assert!(
        t.elapsed() < std::time::Duration::from_secs(10),
        "80 sends took {:?}",
        t.elapsed()
    );
}

/// A user registered from their own address (through a trusted proxy), so a load test
/// can create a realistic population without tripping per-address limits.
async fn register_at(srv: &Srv, prefix: &str, ip: &str) -> User {
    let name = uname(prefix);
    let key = new_key();
    let pk = b64(key.verifying_key().as_bytes());
    let mut recovery = [0u8; 32];
    OsRng.fill_bytes(&mut recovery);
    let c: Value = srv
        .http
        .post(format!("{}/v1/auth/challenge", srv.base))
        .header("x-forwarded-for", ip)
        .json(&json!({ "purpose": "register" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let sig = b64(&key
        .sign(&msg(&[
            "register",
            c["nonce"].as_str().unwrap(),
            &name,
            &pk,
        ]))
        .to_bytes());
    let v: Value = srv.http.post(format!("{}/v1/accounts", srv.base)).header("x-forwarded-for", ip)
        .json(&json!({ "challenge_id": c["challenge_id"], "username": name, "public_key": pk, "signature": sig, "recovery_verifier": b64(&recovery) }))
        .send().await.unwrap().json().await.unwrap();
    User {
        name,
        key,
        recovery,
        device: v["device_id"]
            .as_str()
            .unwrap_or_else(|| panic!("{v}"))
            .into(),
        access: v["access_token"].as_str().unwrap().into(),
        refresh: v["refresh_token"].as_str().unwrap().into(),
        sky_id: v["sky_id"].as_str().unwrap().into(),
    }
}

fn pct(sorted: &[f64], p: f64) -> f64 {
    sorted[((sorted.len() as f64 - 1.0) * p).round() as usize]
}

/// Relay performance: PAIRS connected pairs, every person with a live socket; every
/// sender posts MSGS messages back to back, all pairs at once. Measures the time from
/// starting the POST to the frame arriving on the recipient's socket.
/// Run: cargo test --release --test api relay_load -- --ignored --nocapture
#[tokio::test(flavor = "multi_thread", worker_threads = 8)]
#[ignore = "performance run; see docs/PERFORMANCE.md"]
async fn relay_load() {
    const PAIRS: usize = 50;
    const MSGS: usize = 40;
    let srv = std::sync::Arc::new(server_with(vec!["127.0.0.1".parse().unwrap()]).await);
    let t0 = std::time::Instant::now();
    let mut pairs = vec![];
    for i in 0..PAIRS {
        let a = register_at(
            &srv,
            "la",
            &format!("10.{}.{}.1", 1 + 2 * i / 250, (2 * i) % 250),
        )
        .await;
        let b = register_at(
            &srv,
            "lb",
            &format!("10.{}.{}.1", 1 + (2 * i + 1) / 250, (2 * i + 1) % 250),
        )
        .await;
        srv.post(
            "/v1/requests",
            Some(&a.access),
            json!({ "username": b.name }),
        )
        .await;
        let id = srv.get("/v1/requests", &b.access).await.1["incoming"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(
            srv.post(
                &format!("/v1/requests/{id}/accept"),
                Some(&b.access),
                json!({})
            )
            .await
            .0,
            200
        );
        for u in [&a, &b] {
            let (s, v) = srv
                .call(
                    "PUT",
                    "/v1/keys",
                    Some(&u.access),
                    Some(signal_upload(u, &ec_key(7), 1)),
                )
                .await;
            assert_eq!(s, 200, "{v}");
        }
        pairs.push((a, b));
    }
    let setup = t0.elapsed();

    let mut tasks = vec![];
    let start = std::time::Instant::now();
    for (a, b) in pairs {
        let srv = srv.clone();
        tasks.push(tokio::spawn(async move {
            let mut rx = ws(&srv, &b.access).await;
            let _tx_socket = ws(&srv, &a.access).await;
            let (mut lat, mut post) = (vec![], vec![]);
            for n in 0..MSGS {
                let body = format!("load-{n}-{}", "x".repeat(200));
                let t = std::time::Instant::now();
                let (s, v) = send(&srv, &a, &b.name, "message", body.as_bytes(), 600).await;
                post.push(t.elapsed().as_secs_f64() * 1e3);
                assert_eq!(s, 200, "{v}");
                let want = json!(b64(body.as_bytes()));
                loop {
                    let f = next(&mut rx).await.expect("frame within 1.5 s");
                    if f["type"] == "envelope" && f["body"] == want {
                        break;
                    }
                }
                lat.push(t.elapsed().as_secs_f64() * 1e3);
            }
            (lat, post)
        }));
    }
    let (mut lat, mut post) = (vec![], vec![]);
    for t in tasks {
        let (l, p) = t.await.unwrap();
        lat.extend(l);
        post.extend(p);
    }
    let wall = start.elapsed().as_secs_f64();
    lat.sort_by(f64::total_cmp);
    post.sort_by(f64::total_cmp);
    let n = lat.len();
    println!(
        "relay_load: {PAIRS} pairs ({} sockets), {n} messages in {wall:.2} s = {:.0} msg/s\n  \
         send→delivered ms: p50 {:.1}  p95 {:.1}  p99 {:.1}  max {:.1}\n  \
         POST ms:           p50 {:.1}  p95 {:.1}  p99 {:.1}\n  setup (register+connect+keys for {} accounts): {:.1} s",
        PAIRS * 2,
        n as f64 / wall,
        pct(&lat, 0.5),
        pct(&lat, 0.95),
        pct(&lat, 0.99),
        lat[n - 1],
        pct(&post, 0.5),
        pct(&post, 0.95),
        pct(&post, 0.99),
        PAIRS * 2,
        setup.as_secs_f64()
    );
    assert_eq!(n, PAIRS * MSGS);
    assert!(
        pct(&lat, 0.99) < 1000.0,
        "p99 delivery under a second on one machine"
    );
}

#[tokio::test]
async fn signed_membership_approvals_are_kept_for_admins_only() {
    let srv = server().await;
    let a = register(&srv, "ua").await;
    let mut alice = mls_user(&srv, a).await;
    let g = make_group(&srv, &mut alice, json!({ "timer_s": null })).await;

    // A link carries its admin-signed key; a joiner gets it and sends back a proof.
    let (s, link) = srv
        .post(
            &format!("/v1/groups/{g}/links"),
            Some(&alice.u.access),
            json!({ "ttl_s": 3600, "auth": "{\"k\":\"link\",\"sig\":\"x\"}" }),
        )
        .await;
    assert_eq!(s, 200, "{link}");
    let token = link["token"].as_str().unwrap().to_owned();
    let eve = register(&srv, "ue").await;
    let v = srv
        .post(
            "/v1/group-links/resolve",
            Some(&eve.access),
            json!({ "token": token }),
        )
        .await
        .1;
    assert_eq!(v["auth"], "{\"k\":\"link\",\"sig\":\"x\"}");
    let (s, _) = srv
        .post(
            "/v1/group-links/join",
            Some(&eve.access),
            json!({ "token": token, "proof": "{\"k\":\"join\"}" }),
        )
        .await;
    assert_eq!(s, 200);

    // Admins see each member's approvals; members don't.
    let roster = srv.get(&format!("/v1/groups/{g}"), &alice.u.access).await.1;
    let eve_row = |r: &Value| {
        r["members"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["username"] == eve.name.as_str())
            .cloned()
            .unwrap()
    };
    assert_eq!(eve_row(&roster)["auths"], json!(["{\"k\":\"join\"}"]));
    let as_eve = srv.get(&format!("/v1/groups/{g}"), &eve.access).await.1;
    assert!(eve_row(&as_eve).get("auths").is_none(), "{as_eve}");
    // Admins see each link's signed key (to revoke it on members' phones too, ADR-032).
    assert_eq!(roster["links"][0]["auth"], "{\"k\":\"link\",\"sig\":\"x\"}");
    assert!(as_eve.get("links").is_none());

    // Only admins store approvals; they're bounded, printable, and only the newest kept.
    let put = |who: String, body: Value| {
        let srv = &srv;
        let g = g.clone();
        async move {
            srv.post(&format!("/v1/groups/{g}/auths"), Some(&who), body)
                .await
                .0
                .as_u16()
        }
    };
    let frank = register(&srv, "uf").await;
    assert_ne!(
        put(
            eve.access.clone(),
            json!({ "username": frank.name, "auth": "x" })
        )
        .await,
        200
    );
    for bad in ["", "\u{7}", &"a".repeat(2049)] {
        assert_eq!(
            put(
                alice.u.access.clone(),
                json!({ "username": frank.name, "auth": bad })
            )
            .await,
            400
        );
    }
    assert_eq!(
        put(
            alice.u.access.clone(),
            json!({ "username": "nobody_here", "auth": "x" })
        )
        .await,
        404
    );
    for i in 0..6 {
        assert_eq!(
            put(
                alice.u.access.clone(),
                json!({ "username": eve.name, "auth": format!("a{i}") })
            )
            .await,
            200
        );
    }
    let roster = srv.get(&format!("/v1/groups/{g}"), &alice.u.access).await.1;
    assert_eq!(eve_row(&roster)["auths"], json!(["a2", "a3", "a4", "a5"]));
    // Garbage in a link or a join is refused before anything is stored.
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/links"),
            Some(&alice.u.access),
            json!({ "ttl_s": 3600, "auth": "" }),
        )
        .await;
    assert_eq!(s, 400);
}

async fn add_member_db(srv: &Srv, g: &str, name: &str) {
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    sqlx::query("INSERT INTO group_members (group_id, account_id) SELECT $1::uuid, id FROM accounts WHERE username = $2")
        .bind(uuid::Uuid::parse_str(g).unwrap())
        .bind(name)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
}

async fn put_group_blob(srv: &Srv, from: &User, g: &str, views: Option<i16>) -> reqwest::Response {
    let q = views.map(|v| format!("&views={v}")).unwrap_or_default();
    srv.http
        .post(format!("{}/v1/groups/{g}/blobs?ttl=3600{q}", srv.base))
        .bearer_auth(&from.access)
        .body(b"sealed-group-photo".to_vec())
        .send()
        .await
        .unwrap()
}

/// Opens and fetches; returns (open status, views_left, bytes status).
async fn fetch_group_blob(srv: &Srv, who: &User, id: &str) -> (u16, Option<i64>, u16) {
    let (s, v) = srv
        .post(
            &format!("/v1/group-blobs/{id}/open"),
            Some(&who.access),
            json!({}),
        )
        .await;
    if s != 200 {
        return (s.as_u16(), None, 0);
    }
    let r = srv
        .http
        .get(format!(
            "{}/v1/group-blobs/{id}?t={}&e={}",
            srv.base,
            urlencode(v["ticket"].as_str().unwrap()),
            v["ticket_expires"].as_i64().unwrap()
        ))
        .bearer_auth(&who.access)
        .send()
        .await
        .unwrap();
    let st = r.status().as_u16();
    if st == 200 {
        assert_eq!(&r.bytes().await.unwrap()[..], b"sealed-group-photo");
    }
    (200, v["views_left"].as_i64(), st)
}

#[tokio::test]
async fn group_media_is_for_current_members_with_views_counted_per_member() {
    let srv = server().await;
    let (a, b) = pair_bare(&srv).await;
    let c = register(&srv, "gm").await;
    let d = register(&srv, "gx").await;
    let mut alice = mls_user(&srv, a).await;
    let g = make_group(&srv, &mut alice, json!({})).await;
    add_member_db(&srv, &g, &b.name).await;
    add_member_db(&srv, &g, &c.name).await;

    // Only members may upload; the view limit must be one SKY allows.
    assert_eq!(put_group_blob(&srv, &d, &g, None).await.status(), 404);
    assert_eq!(
        put_group_blob(&srv, &alice.u, &g, Some(4)).await.status(),
        400
    );
    let r = put_group_blob(&srv, &alice.u, &g, None).await;
    assert_eq!(r.status(), 200);
    let open_id = r.json::<Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();

    // Unlimited: every member, as often as they like; an outsider sees nothing.
    for who in [&b, &c, &alice.u, &b] {
        assert_eq!(
            fetch_group_blob(&srv, who, &open_id).await,
            (200, None, 200)
        );
    }
    assert_eq!(fetch_group_blob(&srv, &d, &open_id).await.0, 404);

    // View once, per member: Bob and Carol each get exactly one look; Alice none.
    let r = put_group_blob(&srv, &alice.u, &g, Some(1)).await;
    let once = r.json::<Value>().await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(fetch_group_blob(&srv, &alice.u, &once).await.0, 403);
    assert_eq!(fetch_group_blob(&srv, &b, &once).await, (200, Some(0), 200));
    assert_eq!(
        fetch_group_blob(&srv, &b, &once).await.0,
        409,
        "Bob's view is used up"
    );
    assert_eq!(
        fetch_group_blob(&srv, &c, &once).await,
        (200, Some(0), 200),
        "Carol still had hers"
    );

    // A ticket is bound to its account.
    let (_, v) = srv
        .post(
            &format!("/v1/group-blobs/{open_id}/open"),
            Some(&b.access),
            json!({}),
        )
        .await;
    let r = srv
        .http
        .get(format!(
            "{}/v1/group-blobs/{open_id}?t={}&e={}",
            srv.base,
            urlencode(v["ticket"].as_str().unwrap()),
            v["ticket_expires"].as_i64().unwrap()
        ))
        .bearer_auth(&c.access)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 403);
    // A 1:1 ticket label never opens group media.
    let r = srv
        .http
        .get(format!(
            "{}/v1/blobs/{open_id}?t={}&e={}",
            srv.base,
            urlencode(v["ticket"].as_str().unwrap()),
            v["ticket_expires"].as_i64().unwrap()
        ))
        .bearer_auth(&b.access)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 403);

    // Removed from the group: no more access, at once.
    let mut tx = sky_server::db::begin_system(&srv.db).await.unwrap();
    sqlx::query("DELETE FROM group_members WHERE account_id = (SELECT id FROM accounts WHERE username = $1)")
        .bind(&c.name)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(fetch_group_blob(&srv, &c, &open_id).await.0, 404);

    // Only the sender can take it back.
    let del = |u: &User| {
        srv.http
            .delete(format!("{}/v1/group-blobs/{open_id}", srv.base))
            .bearer_auth(u.access.clone())
            .send()
    };
    assert_eq!(del(&b).await.unwrap().status(), 404);
    assert_eq!(del(&alice.u).await.unwrap().status(), 204);
    assert_eq!(fetch_group_blob(&srv, &b, &open_id).await.0, 404);
}

#[tokio::test]
async fn a_device_that_lost_its_group_state_rejoins_and_reads_again() {
    let srv = server().await;
    let (a, b) = pair_bare(&srv).await;
    let c = register(&srv, "rj").await;
    let d = register(&srv, "rx").await;
    connect(&srv, &a, &c).await;
    let mut alice = mls_user(&srv, a).await;
    let bob = mls_user(&srv, b).await;
    let mut carol = mls_user(&srv, c).await;
    let g = make_group(&srv, &mut alice, json!({})).await;
    srv.post(
        &format!("/v1/groups/{g}/invites"),
        Some(&alice.u.access),
        json!({ "usernames": [bob.u.name, carol.u.name] }),
    )
    .await;
    accept_invite(&srv, &bob.u, &g).await;
    accept_invite(&srv, &carol.u, &g).await;
    assert_eq!(add_pending(&srv, &mut alice, &g).await, 200);
    let mut bob = bob;
    gsync(&srv, &mut bob).await;
    gsync(&srv, &mut carol).await;

    // Bob's phone loses this group's state (its device key survives, ADR-035).
    bob.op("forget", json!({ "group_id": gid_b64(&g) }));
    let gone = bob.try_op(
        "encrypt",
        json!({ "group_id": gid_b64(&g), "plaintext": b64(b"x") }),
    );
    assert_eq!(gone["error"], "unknown_group");
    // A fresh core would mean a new device key: the server keeps the pinned one.
    let mut other = sky_mls::Core::new();
    other.call("init", &json!({ "identity": bob.identity() }));
    let p = other.call("key_packages", &json!({ "count": 1, "last_resort": false }));
    let (s, v) = srv
        .call(
            "PUT",
            "/v1/mls/key-packages",
            Some(&bob.u.access),
            Some(json!({ "packages": p["packages"] })),
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["error"].as_str()),
        (409, Some("signature_key_changed"))
    );
    let rejoin_path = format!("/v1/groups/{g}/rejoin");
    let rejoin = |access: String| {
        let path = rejoin_path.clone();
        let srv = &srv;
        async move { srv.post(&path, Some(&access), json!({})).await }
    };
    // Only members, only for a device that's a leaf.
    assert_eq!(rejoin(d.access.clone()).await.0, 404);
    assert_eq!(rejoin(bob.u.access.clone()).await.0, 200);
    assert_eq!(
        rejoin(bob.u.access.clone()).await.0,
        200,
        "asking again is harmless"
    );

    // Everyone sees Bob's old leaf as stale, and his device as not in the group.
    let roster = srv.get(&format!("/v1/groups/{g}"), &carol.u.access).await.1;
    assert!(
        roster["stale"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["device"] == bob.u.device.as_str()),
        "{roster}"
    );
    let bobs = roster["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["username"] == bob.u.name.as_str())
        .unwrap();
    assert_eq!(bobs["devices"][0]["in_group"], false);

    // Any member's phone removes the old leaf (Carol isn't an admin)...
    assert_eq!(remove_stale(&srv, &mut carol, &g).await, 200);
    gsync(&srv, &mut alice).await;
    // ...and the admin's phone adds the device back with its fresh key package.
    assert_eq!(add_pending(&srv, &mut alice, &g).await, 200);
    gsync(&srv, &mut carol).await;
    let (_, joined) = gsync(&srv, &mut bob).await;
    assert!(
        joined
            .iter()
            .any(|j| j["members"].as_array().is_some_and(|m| m.len() == 3)),
        "{joined:?}"
    );
    let roster = srv.get(&format!("/v1/groups/{g}"), &bob.u.access).await.1;
    assert!(roster["stale"].as_array().unwrap().is_empty(), "{roster}");

    // Bob reads and writes again.
    let (s, _, _) = gsend(&srv, &mut alice, &g, "welcome back").await;
    assert_eq!(s, 200);
    assert_eq!(gsync(&srv, &mut bob).await.0, vec!["welcome back"]);
    assert_eq!(gsync(&srv, &mut carol).await.0, vec!["welcome back"]);
    let (s, _, _) = gsend(&srv, &mut bob, &g, "thanks").await;
    assert_eq!(s, 200);
    assert_eq!(gsync(&srv, &mut alice).await.0, vec!["thanks"]);
    // Removal of a healthy member's device is still refused.
    let roster = srv.get(&format!("/v1/groups/{g}"), &alice.u.access).await.1;
    let r = alice.op(
        "remove",
        json!({ "group_id": gid_b64(&g), "identities": [carol.identity()] }),
    );
    let (s, _) = srv
        .post(
            &format!("/v1/groups/{g}/commit"),
            Some(&alice.u.access),
            json!({ "epoch": roster["epoch"], "commit": r["commit"], "removes": [carol.u.device] }),
        )
        .await;
    assert_eq!(s, 403);
}
