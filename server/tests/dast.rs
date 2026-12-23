//! DAST: a black-box attack run against a live `sky-server` over HTTP, organised by the
//! OWASP API Security Top 10 (2023). It uses only the public API, like an outside
//! attacker with their own accounts.
//!
//! Runs when `SKY_DAST_URL` points at a server (CI starts the real binary); otherwise
//! it is skipped. Locally:
//!   SKY_SERVER_SECRET=… DATABASE_URL=… MIGRATE_DATABASE_URL=… cargo run &
//!   SKY_DAST_URL=http://127.0.0.1:8787 cargo test --test dast -- --nocapture
//! It registers three accounts, so run it against a freshly started server (per-IP
//! registration limits are in memory).

use ed25519_dalek::{Signer, SigningKey};
use rand_core::{OsRng, RngCore};
use reqwest::{Client, Method, StatusCode};
use serde_json::{Value, json};
use sky_server::crypto::b64;

struct T {
    http: Client,
    base: String,
}

struct User {
    name: String,
    access: String,
    refresh: String,
    device: String,
}

impl T {
    async fn raw(
        &self,
        m: Method,
        path: &str,
        token: Option<&str>,
        body: Option<Vec<u8>>,
        ctype: &str,
    ) -> (StatusCode, reqwest::header::HeaderMap, String) {
        let mut rb = self.http.request(m, format!("{}{path}", self.base));
        if let Some(t) = token {
            rb = rb.bearer_auth(t);
        }
        if let Some(b) = body {
            rb = rb.header("content-type", ctype).body(b);
        }
        let r = rb.send().await.expect("server reachable");
        let (s, h) = (r.status(), r.headers().clone());
        (s, h, r.text().await.unwrap_or_default())
    }
    async fn call(
        &self,
        m: Method,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let (s, _, t) = self
            .raw(
                m,
                path,
                token,
                body.map(|b| b.to_string().into_bytes()),
                "application/json",
            )
            .await;
        (s, serde_json::from_str(&t).unwrap_or(Value::String(t)))
    }
    async fn register(&self, prefix: &str) -> User {
        let mut seed = [0u8; 32];
        OsRng.fill_bytes(&mut seed);
        let key = SigningKey::from_bytes(&seed);
        let mut n = [0u8; 4];
        OsRng.fill_bytes(&mut n);
        let name = format!("{prefix}{}", u32::from_le_bytes(n));
        let pk = b64(key.verifying_key().as_bytes());
        let (s, c) = self
            .call(
                Method::POST,
                "/v1/auth/challenge",
                None,
                Some(json!({ "purpose": "register" })),
            )
            .await;
        assert_eq!(s, 200, "challenge: {c}");
        let msg = format!(
            "SKY-v1|register|{}|{name}|{pk}",
            c["nonce"].as_str().unwrap()
        );
        let sig = b64(&key.sign(msg.as_bytes()).to_bytes());
        let mut rec = [0u8; 32];
        OsRng.fill_bytes(&mut rec);
        let (s, v) = self
            .call(Method::POST, "/v1/accounts", None, Some(json!({
                "challenge_id": c["challenge_id"], "username": name, "public_key": pk, "signature": sig, "recovery_verifier": b64(&rec),
            })))
            .await;
        assert_eq!(s, 200, "register: {v}");
        User {
            name,
            access: v["access_token"].as_str().unwrap().into(),
            refresh: v["refresh_token"].as_str().unwrap().into(),
            device: v["device_id"].as_str().unwrap().into(),
        }
    }
}

/// Never a success, never a server error, and nothing of the owner's in the answer.
fn refused(what: &str, s: StatusCode, body: &Value, secrets: &[&str]) {
    assert!(s.is_client_error(), "{what}: expected 4xx, got {s} {body}");
    let text = body.to_string();
    for x in secrets {
        assert!(!text.contains(x), "{what}: answer leaks {x}: {text}");
    }
}

fn uuid() -> String {
    let mut b = [0u8; 16];
    OsRng.fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    )
}

#[tokio::test]
async fn dast_owasp_api_top_10() {
    let Ok(base) = std::env::var("SKY_DAST_URL") else {
        eprintln!("SKY_DAST_URL not set: DAST skipped");
        return;
    };
    let t = T {
        http: Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap(),
        base: base.trim_end_matches('/').into(),
    };
    let (s, _, h) = t.raw(Method::GET, "/healthz", None, None, "").await;
    assert_eq!((s.as_u16(), h.as_str()), (200, "ok"), "server is up");

    let alice = t.register("dasta").await;
    let bob = t.register("dastb").await;
    let mallory = t.register("dastm").await;

    // ---- set up objects that belong to alice (and bob) ----
    let (s, v) = t
        .call(
            Method::POST,
            "/v1/requests",
            Some(&alice.access),
            Some(json!({ "username": bob.name })),
        )
        .await;
    assert_eq!(s, 200, "request: {v}");
    let (_, inc) = t
        .call(Method::GET, "/v1/requests", Some(&bob.access), None)
        .await;
    let req_id = inc["incoming"][0]["id"]
        .as_str()
        .expect("incoming request")
        .to_owned();

    // API1 (BOLA) on a pending request: mallory can't accept or delete bob's.
    let (s, v) = t
        .call(
            Method::POST,
            &format!("/v1/requests/{req_id}/accept"),
            Some(&mallory.access),
            Some(json!({})),
        )
        .await;
    refused("accept someone else's request", s, &v, &[&alice.name]);
    let (s, v) = t
        .call(
            Method::DELETE,
            &format!("/v1/requests/{req_id}"),
            Some(&mallory.access),
            None,
        )
        .await;
    refused("delete someone else's request", s, &v, &[]);
    let (s, v) = t
        .call(
            Method::POST,
            &format!("/v1/requests/{req_id}/accept"),
            Some(&bob.access),
            Some(json!({})),
        )
        .await;
    assert_eq!(s, 200, "bob accepts: {v}");

    // A blob from alice to bob.
    let (s, _, body) = t
        .raw(
            Method::POST,
            &format!("/v1/blobs?to={}&ttl=600", bob.name),
            Some(&alice.access),
            Some(vec![7u8; 4096]),
            "application/octet-stream",
        )
        .await;
    assert_eq!(s, 200, "blob: {body}");
    let blob: Value = serde_json::from_str(&body).unwrap();
    let blob_id = blob["id"].as_str().unwrap().to_owned();

    // A group alice runs, with bob invited (not yet joined) and a link.
    let gid = uuid();
    let (s, v) = t
        .call(
            Method::POST,
            "/v1/groups",
            Some(&alice.access),
            Some(json!({ "id": gid })),
        )
        .await;
    assert_eq!(s, 200, "group: {v}");
    let (s, v) = t
        .call(
            Method::POST,
            &format!("/v1/groups/{gid}/invites"),
            Some(&alice.access),
            Some(json!({ "usernames": [bob.name] })),
        )
        .await;
    assert_eq!(s, 200, "invite: {v}");
    let (_, list) = t
        .call(Method::GET, "/v1/groups", Some(&bob.access), None)
        .await;
    let invite_id = list["invites"][0]["id"]
        .as_str()
        .expect("bob's invite")
        .to_owned();
    let (s, link) = t
        .call(
            Method::POST,
            &format!("/v1/groups/{gid}/links"),
            Some(&alice.access),
            Some(json!({ "ttl_s": 3600 })),
        )
        .await;
    assert_eq!(s, 200, "link: {link}");
    let link_id = link["id"].as_str().unwrap().to_owned();
    // A group attachment alice uploaded (mallory isn't a member).
    let (s, _, body) = t
        .raw(
            Method::POST,
            &format!("/v1/groups/{gid}/blobs?ttl=600"),
            Some(&alice.access),
            Some(vec![7u8; 4096]),
            "application/octet-stream",
        )
        .await;
    assert_eq!(s, 200, "group blob: {body}");
    let gblob: Value = serde_json::from_str(&body).unwrap();
    let gblob_id = gblob["id"].as_str().unwrap().to_owned();

    // ---- API1: Broken Object Level Authorization ----
    let probes: Vec<(Method, String, Option<Value>)> = vec![
        (
            Method::POST,
            format!("/v1/blobs/{blob_id}/open"),
            Some(json!({})),
        ),
        (
            Method::POST,
            format!("/v1/group-blobs/{gblob_id}/open"),
            Some(json!({})),
        ),
        (Method::DELETE, format!("/v1/group-blobs/{gblob_id}"), None),
        (
            Method::POST,
            format!("/v1/groups/{gid}/rejoin"),
            Some(json!({})),
        ),
        (
            Method::DELETE,
            format!("/v1/devices/{}", alice.device),
            Some(json!({})),
        ),
        (Method::GET, format!("/v1/groups/{gid}"), None),
        (
            Method::PATCH,
            format!("/v1/groups/{gid}"),
            Some(json!({ "approval": true })),
        ),
        (
            Method::POST,
            format!("/v1/groups/{gid}/invites"),
            Some(json!({ "usernames": [mallory.name] })),
        ),
        (
            Method::POST,
            format!("/v1/groups/{gid}/links"),
            Some(json!({ "ttl_s": 3600 })),
        ),
        (
            Method::DELETE,
            format!("/v1/groups/{gid}/links/{link_id}"),
            None,
        ),
        (
            Method::PUT,
            format!("/v1/groups/{gid}/members/{}", mallory.name),
            Some(json!({ "role": "admin" })),
        ),
        (
            Method::DELETE,
            format!("/v1/groups/{gid}/members/{}", alice.name),
            None,
        ),
        (
            Method::POST,
            format!("/v1/groups/{gid}/key-packages"),
            Some(json!({ "devices": [alice.device] })),
        ),
        (
            Method::POST,
            format!("/v1/groups/{gid}/messages"),
            Some(json!({ "body": b64(&[1u8; 64]) })),
        ),
        (
            Method::POST,
            format!("/v1/groups/{gid}/requests/{}/approve", mallory.name),
            Some(json!({})),
        ),
        (
            Method::POST,
            format!("/v1/group-invites/{invite_id}/accept"),
            Some(json!({})),
        ),
        (
            Method::DELETE,
            format!("/v1/group-invites/{invite_id}"),
            None,
        ),
        (Method::GET, format!("/v1/keys/{}", alice.name), None),
        (Method::GET, format!("/v1/kt/lookup/{}", alice.name), None),
    ];
    for (m, path, body) in &probes {
        let (s, v) = t
            .call(m.clone(), path, Some(&mallory.access), body.clone())
            .await;
        // Declining is idempotent and scoped to the invitee: the same {"ok":true} whether
        // or not the invite exists, so it reveals nothing. That it deleted nothing is
        // checked below (bob still accepts).
        if *m == Method::DELETE
            && path.starts_with("/v1/group-invites/")
            && s == 200
            && v == json!({ "ok": true })
        {
            continue;
        }
        refused(
            &format!("mallory {m} {path}"),
            s,
            &v,
            &[&alice.device, &gid, &invite_id],
        );
    }
    // The objects are intact for their owners afterwards.
    let (s, v) = t
        .call(
            Method::GET,
            &format!("/v1/groups/{gid}"),
            Some(&alice.access),
            None,
        )
        .await;
    assert_eq!(
        (s.as_u16(), v["role"].as_str()),
        (200, Some("admin")),
        "{v}"
    );
    let (s, v) = t
        .call(
            Method::POST,
            &format!("/v1/group-invites/{invite_id}/accept"),
            Some(&bob.access),
            Some(json!({})),
        )
        .await;
    assert_eq!(s, 200, "bob's invite still works: {v}");

    // ---- API5: Broken Function Level Authorization (member doing admin things) ----
    for (m, path, body) in [
        (
            Method::PATCH,
            format!("/v1/groups/{gid}"),
            Some(json!({ "approval": true })),
        ),
        (
            Method::POST,
            format!("/v1/groups/{gid}/links"),
            Some(json!({ "ttl_s": 3600 })),
        ),
        (
            Method::DELETE,
            format!("/v1/groups/{gid}/links/{link_id}"),
            None,
        ),
        (
            Method::PUT,
            format!("/v1/groups/{gid}/members/{}", bob.name),
            Some(json!({ "role": "admin" })),
        ),
        (
            Method::DELETE,
            format!("/v1/groups/{gid}/members/{}", alice.name),
            None,
        ),
    ] {
        let (s, v) = t.call(m.clone(), &path, Some(&bob.access), body).await;
        refused(&format!("member {m} {path}"), s, &v, &[]);
    }

    // ---- API2: Broken Authentication ----
    let authed = [
        "/v1/me",
        "/v1/connections",
        "/v1/devices",
        "/v1/groups",
        "/v1/messages",
        "/v1/vibes",
        "/v1/kt/history",
        "/v1/security-events",
        "/v1/certificate",
    ];
    for path in authed {
        for token in [
            None,
            Some("garbage"),
            Some(bob.refresh.as_str()),
            Some("eyJhbGciOiJub25lIn0.e30."),
        ] {
            let (s, v) = t.call(Method::GET, path, token, None).await;
            assert_eq!(s, 401, "{path} with {token:?}: {v}");
        }
        // A token in the query string is never accepted.
        let (s, _) = t
            .call(
                Method::GET,
                &format!("{path}?access_token={}", bob.access),
                None,
                None,
            )
            .await;
        assert_eq!(s, 401, "{path} with a query token");
    }

    // ---- API3: Broken Object Property Level Authorization (mass assignment) ----
    for extra in [
        json!({ "username": "admin" }),
        json!({ "sky_id": "SKY-0000" }),
        json!({ "id": uuid() }),
        json!({ "recovery_hash": "AA" }),
        json!({ "role": "admin" }),
    ] {
        let (s, v) = t
            .call(
                Method::PATCH,
                "/v1/me",
                Some(&mallory.access),
                Some(extra.clone()),
            )
            .await;
        refused(&format!("PATCH /v1/me {extra}"), s, &v, &[]);
    }
    let (_, me) = t
        .call(Method::GET, "/v1/me", Some(&mallory.access), None)
        .await;
    assert_eq!(me["username"].as_str(), Some(mallory.name.as_str()));
    // Answers about other people don't carry private fields.
    let (_, d) = t
        .call(
            Method::GET,
            &format!("/v1/directory/{}", alice.name),
            Some(&mallory.access),
            None,
        )
        .await;
    for k in [
        "recovery_hash",
        "reglock_hash",
        "reglock_salt",
        "public_key",
        "device_id",
        "push_token",
        "auto_delete_days",
    ] {
        assert!(d.get(k).is_none(), "directory leaks {k}: {d}");
    }

    // ---- API4: Unrestricted Resource Consumption ----
    let big = vec![b'a'; 64 * 1024];
    let (s, _, _) = t
        .raw(
            Method::PATCH,
            "/v1/me",
            Some(&mallory.access),
            Some(big),
            "application/json",
        )
        .await;
    assert_eq!(s, 413, "oversized JSON body");
    let deep = format!("{}1{}", "[".repeat(5000), "]".repeat(5000));
    let (s, _, _) = t
        .raw(
            Method::PATCH,
            "/v1/me",
            Some(&mallory.access),
            Some(deep.into_bytes()),
            "application/json",
        )
        .await;
    assert!(s.is_client_error(), "deeply nested JSON: {s}");
    let (s, _, _) = t
        .raw(
            Method::GET,
            &format!("/v1/directory/{}", "a".repeat(8000)),
            Some(&mallory.access),
            None,
            "",
        )
        .await;
    assert!(s.is_client_error(), "huge path: {s}");
    let ids: Vec<String> = (0..5000).map(|_| uuid()).collect();
    let (s, v) = t
        .call(
            Method::POST,
            "/v1/messages/ack",
            Some(&mallory.access),
            Some(json!({ "ids": ids })),
        )
        .await;
    assert!(s.is_client_error(), "5000 ids in one ack: {s} {v}");
    // Rate limits answer 429 with Retry-After, not errors.
    let mut limited = None;
    for i in 0..80 {
        let (s, h, _) = t
            .raw(
                Method::GET,
                &format!("/v1/directory/nobody{i}"),
                Some(&mallory.access),
                None,
                "",
            )
            .await;
        if s == 429 {
            limited = Some(h.get("retry-after").is_some());
            break;
        }
        assert!(s == 404 || s == 200, "directory probe {i}: {s}");
    }
    assert_eq!(
        limited,
        Some(true),
        "directory look-ups are rate limited with Retry-After"
    );

    // ---- API7: Server-Side Request Forgery ----
    for u in [
        "http://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1:5432/",
        "file:///etc/passwd",
        "https://evil.example/x.gif",
    ] {
        let (s, v) = t
            .call(
                Method::GET,
                &format!("/v1/gifs/media?u={}&t=forged", urlencode(u)),
                Some(&bob.access),
                None,
            )
            .await;
        // Without a GIF provider the proxy is off (503, nothing fetched). With one, only
        // links the server signed are fetched (integration test gif_search_is_proxied_…).
        if s == 503 && v["error"] == "gifs_not_configured" {
            continue;
        }
        refused(&format!("gif proxy to {u}"), s, &v, &["root:", "ami-id"]);
    }

    // ---- API8: Security Misconfiguration ----
    for (m, path, token) in [
        (Method::GET, "/v1/me", Some(bob.access.as_str())),
        (Method::GET, "/v1/me", None),
        (Method::GET, "/v1/nope", None),
        (Method::POST, "/v1/accounts", None),
    ] {
        let (s, h, body) = t
            .raw(
                m.clone(),
                path,
                token,
                Some(b"{".to_vec()),
                "application/json",
            )
            .await;
        assert_eq!(
            h.get("x-content-type-options").map(|v| v.to_str().unwrap()),
            Some("nosniff"),
            "{m} {path} {s}"
        );
        assert_eq!(
            h.get("cache-control").map(|v| v.to_str().unwrap()),
            Some("no-store"),
            "{m} {path}"
        );
        assert!(
            h.get("server").is_none() && h.get("x-powered-by").is_none(),
            "{m} {path} reveals the stack"
        );
        assert!(
            h.get("access-control-allow-origin")
                .is_none_or(|v| v != "*"),
            "wildcard CORS"
        );
        let lower = body.to_ascii_lowercase();
        for leak in [
            "sqlx",
            "postgres",
            "panicked",
            "backtrace",
            "select ",
            "insert ",
            "src/",
            ".rs:",
        ] {
            assert!(
                !lower.contains(leak),
                "{m} {path} error leaks '{leak}': {body}"
            );
        }
    }
    for m in [
        Method::TRACE,
        Method::from_bytes(b"PROPFIND").unwrap(),
        Method::PUT,
    ] {
        let (s, _, _) = t
            .raw(m.clone(), "/v1/me", Some(&bob.access), None, "")
            .await;
        assert!(s == 405 || s == 404, "{m} /v1/me: {s}");
    }

    // ---- API9: Improper Inventory Management (nothing undocumented answers) ----
    for path in [
        "/admin",
        "/debug",
        "/metrics",
        "/.env",
        "/swagger",
        "/api",
        "/v0/me",
        "/v2/me",
        "/graphql",
        "/actuator/health",
        "/.git/config",
        "/server-status",
    ] {
        let (s, _, _) = t.raw(Method::GET, path, Some(&bob.access), None, "").await;
        assert_eq!(s, 404, "{path}");
    }

    // ---- Malformed input sweep: never a 5xx, and the server stays up ----
    let garbage: Vec<(&str, Vec<u8>)> = vec![
        ("application/json", b"{".to_vec()),
        ("application/json", b"null".to_vec()),
        ("application/json", b"[]".to_vec()),
        ("application/json", br#"{"a":"\ud800"}"#.to_vec()),
        ("application/json", vec![0xff, 0xfe, 0x00, 0x01]),
        ("text/plain", b"hello".to_vec()),
        ("application/x-www-form-urlencoded", b"a=1&b=2".to_vec()),
    ];
    let endpoints = [
        (Method::POST, "/v1/auth/challenge"),
        (Method::POST, "/v1/accounts"),
        (Method::POST, "/v1/auth/session"),
        (Method::POST, "/v1/auth/refresh"),
        (Method::POST, "/v1/recovery"),
        (Method::POST, "/v1/recovery/params"),
        (Method::PATCH, "/v1/me"),
        (Method::POST, "/v1/requests"),
        (Method::POST, "/v1/messages"),
        (Method::POST, "/v1/messages/sealed"),
        (Method::POST, "/v1/messages/ack"),
        (Method::PUT, "/v1/keys"),
        (Method::POST, "/v1/qr/resolve"),
        (Method::POST, "/v1/pairing/redeem"),
        (Method::POST, "/v1/groups"),
        (Method::PUT, "/v1/mls/key-packages"),
        (Method::POST, "/v1/group-links/resolve"),
        (Method::POST, "/v1/reports"),
        (Method::PUT, "/v1/access-key"),
        (Method::POST, "/v1/links"),
    ];
    for (m, path) in &endpoints {
        for (ct, body) in &garbage {
            for token in [None, Some(mallory.access.as_str())] {
                let (s, _, text) = t.raw(m.clone(), path, token, Some(body.clone()), ct).await;
                assert!(
                    !s.is_server_error(),
                    "{m} {path} [{ct}] {:?}: {s} {text}",
                    String::from_utf8_lossy(body)
                );
            }
        }
    }
    let (s, _, _) = t.raw(Method::GET, "/healthz", None, None, "").await;
    assert_eq!(s, 200, "server still up after the sweep");
    eprintln!(
        "DAST: {} BOLA probes, {} auth probes, {} malformed requests: all refused correctly",
        probes.len(),
        authed.len() * 5,
        endpoints.len() * garbage.len() * 2
    );
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}
