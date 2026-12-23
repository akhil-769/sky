//! End-to-end group flows through the JSON API, as the apps use it.

use serde_json::{Value, json};
use sky_mls::{Core, inspect_application, inspect_handshake, inspect_key_package, valid_identity};

const GID: &str = "AAECAwQFBgcICQoLDA0ODw"; // 16 bytes, base64url

fn id(user: &str, n: u8) -> String {
    format!("sky:{user}:00000000-0000-4000-8000-0000000000{n:02x}")
}

fn ok(v: Value) -> Value {
    assert!(v.get("error").is_none(), "unexpected error: {v}");
    v
}

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_else(|| panic!("missing {k} in {v}")).to_owned()
}

fn b64(t: &str) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(t)
}

fn unb64(t: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(t).unwrap()
}

fn device(user: &str, n: u8) -> Core {
    let mut c = Core::new();
    ok(c.call("init", &json!({ "identity": id(user, n) })));
    c
}

fn kp(c: &mut Core) -> String {
    ok(c.call("key_packages", &json!({ "count": 1 })))["packages"][0]
        .as_str()
        .unwrap()
        .to_owned()
}

fn send(c: &mut Core, text: &str) -> String {
    s(
        &ok(c.call("encrypt", &json!({ "group_id": GID, "plaintext": b64(text) }))),
        "message",
    )
}

fn read(c: &mut Core, msg: &str) -> Value {
    c.call("process", &json!({ "message": msg }))
}

fn text(v: &Value) -> String {
    String::from_utf8(unb64(&s(v, "plaintext"))).unwrap()
}

/// Alice makes a group and adds the given devices; everyone joins.
fn group(alice: &mut Core, others: &mut [&mut Core]) {
    ok(alice.call("create", &json!({ "group_id": GID })));
    let kps: Vec<String> = others.iter_mut().map(|c| kp(c)).collect();
    let add = ok(alice.call("add", &json!({ "group_id": GID, "key_packages": kps })));
    ok(alice.call("confirm", &json!({ "group_id": GID })));
    for c in others.iter_mut() {
        ok(c.call("join", &json!({ "welcome": s(&add, "welcome") })));
    }
}

#[test]
fn members_talk_and_a_removed_member_cannot_read_new_messages() {
    let mut alice = device("alice", 1);
    let mut bob = device("bob", 2);
    let mut carol = device("carol", 3);
    group(&mut alice, &mut [&mut bob, &mut carol]);

    let m = send(&mut alice, "hi both");
    assert_eq!(text(&ok(read(&mut bob, &m))), "hi both");
    let r = ok(read(&mut carol, &m));
    assert_eq!(text(&r), "hi both");
    assert_eq!(s(&r, "sender"), id("alice", 1));

    // Alice removes every device of bob.
    let rm = ok(alice.call("remove", &json!({ "group_id": GID, "identities": ["sky:bob:"] })));
    assert_eq!(rm["removed"], 1);
    let commit = s(&rm, "commit");
    let view = inspect_handshake(&unb64(&commit)).unwrap();
    assert!(view.is_commit);
    assert_eq!(view.epoch, 1);
    ok(alice.call("confirm", &json!({ "group_id": GID })));

    let c = ok(read(&mut carol, &commit));
    assert_eq!(c["kind"], "commit");
    assert_eq!(c["removed"], json!([id("bob", 2)]));
    assert_eq!(c["members"].as_array().unwrap().len(), 2);
    let b = ok(read(&mut bob, &commit));
    assert_eq!(b["self_removed"], true);

    // New epoch: carol reads, bob (even with the commit) cannot.
    let secret = send(&mut alice, "after bob left");
    assert_eq!(inspect_application(&unb64(&secret)).unwrap().1, 2);
    assert_eq!(text(&ok(read(&mut carol, &secret))), "after bob left");
    let attempt = read(&mut bob, &secret);
    assert!(attempt.get("error").is_some(), "removed member decrypted: {attempt}");
    assert!(attempt.to_string().find("after bob left").is_none());

    // A fresh bob core with the old state cannot either.
    let mut bob_old = device("bob", 2);
    assert!(read(&mut bob_old, &secret).get("error").is_some());
}

#[test]
fn state_survives_save_and_load_and_messages_keep_flowing() {
    let mut alice = device("alice", 1);
    let mut bob = device("bob", 2);
    group(&mut alice, &mut [&mut bob]);

    let saved = s(&ok(bob.call("save", &json!({}))), "state");
    let mut bob2 = Core::new();
    let loaded = ok(bob2.call("load", &json!({ "state": saved })));
    assert_eq!(loaded["identity"], id("bob", 2));
    let m = send(&mut alice, "after restart");
    assert_eq!(text(&ok(read(&mut bob2, &m))), "after restart");
    let back = send(&mut bob2, "pong");
    assert_eq!(text(&ok(read(&mut alice, &back))), "pong");

    // Garbage state is refused, never half-loaded.
    assert_eq!(bob2.call("load", &json!({ "state": b64("SKYMLS1junk") }))["error"], "bad_state");
    assert_eq!(
        bob2.call("encrypt", &json!({ "group_id": GID, "plaintext": b64("x") }))["error"],
        "unknown_group"
    );
    assert!(bob2.call("identity", &json!({}))["identity"].is_null());
}

#[test]
fn leaving_is_a_proposal_another_member_commits() {
    let mut alice = device("alice", 1);
    let mut bob = device("bob", 2);
    let mut carol = device("carol", 3);
    group(&mut alice, &mut [&mut bob, &mut carol]);

    let p = s(&ok(bob.call("leave", &json!({ "group_id": GID }))), "proposal");
    assert!(!inspect_handshake(&unb64(&p)).unwrap().is_commit);
    assert_eq!(ok(read(&mut alice, &p))["kept"], true);
    assert_eq!(ok(read(&mut carol, &p))["kept"], true);
    let commit = s(&ok(alice.call("commit_pending", &json!({ "group_id": GID }))), "commit");
    ok(alice.call("confirm", &json!({ "group_id": GID })));
    assert_eq!(ok(read(&mut carol, &commit))["removed"], json!([id("bob", 2)]));
    assert_eq!(ok(read(&mut bob, &commit))["self_removed"], true);
    let m = send(&mut carol, "bye bob");
    assert!(read(&mut bob, &m).get("error").is_some());
    assert_eq!(text(&ok(read(&mut alice, &m))), "bye bob");
    // Nothing more to commit.
    assert!(ok(alice.call("commit_pending", &json!({ "group_id": GID })))["commit"].is_null());
}

#[test]
fn updates_rotate_keys_and_discarded_commits_change_nothing() {
    let mut alice = device("alice", 1);
    let mut bob = device("bob", 2);
    group(&mut alice, &mut [&mut bob]);

    let up = s(&ok(bob.call("update", &json!({ "group_id": GID }))), "commit");
    // Sending while a commit is pending is refused (it would be in the wrong epoch).
    assert_eq!(
        bob.call("encrypt", &json!({ "group_id": GID, "plaintext": b64("x") }))["error"],
        "pending_commit"
    );
    ok(bob.call("confirm", &json!({ "group_id": GID })));
    assert_eq!(ok(read(&mut alice, &up))["epoch"], 2);

    // A commit the server rejected (someone else won the epoch) is discarded.
    let lost = ok(alice.call("update", &json!({ "group_id": GID })));
    let won = s(&ok(bob.call("update", &json!({ "group_id": GID }))), "commit");
    ok(bob.call("confirm", &json!({ "group_id": GID })));
    ok(alice.call("discard", &json!({ "group_id": GID })));
    assert_eq!(ok(read(&mut alice, &won))["epoch"], 3);
    assert_eq!(read(&mut bob, &s(&lost, "commit"))["error"], "wrong_epoch");
    let m = send(&mut alice, "still fine");
    assert_eq!(text(&ok(read(&mut bob, &m))), "still fine");
}

#[test]
fn key_packages_are_checked_and_bad_input_never_panics() {
    let mut alice = device("alice", 1);
    let pk = ok(alice.call("key_packages", &json!({ "count": 2, "last_resort": true })));
    let pkgs = pk["packages"].as_array().unwrap();
    assert_eq!(pkgs.len(), 3);
    for p in pkgs {
        assert!(
            inspect_key_package(&unb64(p.as_str().unwrap())).is_some(),
            "every package, last resort too, validates"
        );
    }
    let (who, sig) = inspect_key_package(&unb64(pkgs[0].as_str().unwrap())).unwrap();
    assert_eq!(who, id("alice", 1));
    assert_eq!(sig.len(), 32);
    // A flipped byte breaks the signature.
    let mut bad = unb64(pkgs[1].as_str().unwrap());
    let n = bad.len() - 5;
    bad[n] ^= 1;
    assert!(inspect_key_package(&bad).is_none());

    // Identities must be sky:<username>:<uuid>.
    for wrong in [
        "alice",
        "sky:Alice:00000000-0000-4000-8000-000000000001",
        "sky:al:00000000-0000-4000-8000-000000000001",
        "sky:alice:nope",
        "sky:alice:00000000-0000-4000-8000-000000000001:x",
    ] {
        assert!(!valid_identity(wrong), "{wrong}");
        assert_eq!(Core::new().call("init", &json!({ "identity": wrong }))["error"], "bad_identity");
    }
    assert_eq!(
        alice.call("init", &json!({ "identity": id("mallory", 9) }))["error"],
        "identity_mismatch"
    );

    ok(alice.call("create", &json!({ "group_id": GID })));
    assert_eq!(alice.call("create", &json!({ "group_id": GID }))["error"], "group_exists");
    assert_eq!(
        alice.call(
            "add",
            &json!({ "group_id": GID, "key_packages": [b64(&String::from_utf8_lossy(&bad))] })
        )["error"],
        "bad_key_package"
    );
    assert_eq!(
        alice.call("remove", &json!({ "group_id": GID, "identities": [id("alice", 1)] }))["error"],
        "cannot_remove_self"
    );
    assert_eq!(
        alice.call("remove", &json!({ "group_id": GID, "identities": ["sky:bob:"] }))["error"],
        "not_members"
    );
    for (op, args) in [
        ("nope", json!({})),
        ("process", json!({ "message": "!!" })),
        ("process", json!({ "message": b64("garbage bytes") })),
        ("join", json!({ "welcome": b64("garbage") })),
        ("encrypt", json!({ "group_id": "AAAA", "plaintext": "" })),
        ("encrypt", json!({ "group_id": GID })),
        ("members", json!({ "group_id": "AAECAwQFBgcICQoLDA0OEA" })),
        ("add", json!(null)),
    ] {
        assert!(alice.call(op, &args).get("error").is_some(), "{op} {args}");
    }
    assert!(inspect_handshake(b"junk").is_none());
    assert!(inspect_application(b"junk").is_none());
}

#[test]
fn an_attacker_with_the_welcome_but_no_key_package_secret_cannot_join() {
    let mut alice = device("alice", 1);
    let mut bob = device("bob", 2);
    let mut eve = device("eve", 5);
    ok(alice.call("create", &json!({ "group_id": GID })));
    let add = ok(alice.call("add", &json!({ "group_id": GID, "key_packages": [kp(&mut bob)] })));
    ok(alice.call("confirm", &json!({ "group_id": GID })));
    assert!(eve.call("join", &json!({ "welcome": s(&add, "welcome") })).get("error").is_some());
    let m = send(&mut alice, "private");
    assert!(read(&mut eve, &m).get("error").is_some());
    ok(bob.call("join", &json!({ "welcome": s(&add, "welcome") })));
    assert_eq!(text(&ok(read(&mut bob, &m))), "private");
}

#[test]
fn the_c_abi_round_trips() {
    use std::ffi::{CStr, CString};
    let op = CString::new("identity").unwrap();
    let args = CString::new("{}").unwrap();
    // SAFETY: valid C strings; the result is freed once.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- C ABI boundary, reviewed; see the SAFETY note
    unsafe {
        let out = sky_mls::sky_mls_call(op.as_ptr(), args.as_ptr());
        assert!(!out.is_null());
        let v: Value = serde_json::from_str(CStr::from_ptr(out).to_str().unwrap()).unwrap();
        assert!(v.get("identity").is_some());
        sky_mls::sky_mls_free(out);
        assert!(sky_mls::sky_mls_call(std::ptr::null(), args.as_ptr()).is_null());
    }
}

#[test]
fn signature_keys_are_reported_for_key_transparency_checks() {
    let mut alice = device("alice", 1);
    let mut bob = device("bob", 2);
    let mut carol = device("carol", 3);
    group(&mut alice, &mut [&mut bob]);

    // A key package's owner and key, as the app checks them before adding (ADR-030).
    let carol_kp = kp(&mut carol);
    let info = ok(alice.call("key_package_info", &json!({ "key_package": carol_kp })));
    let (who, key) = inspect_key_package(&unb64(&carol_kp)).unwrap();
    assert_eq!(s(&info, "identity"), who);
    assert_eq!(unb64(&s(&info, "signature_key")), key);
    assert_eq!(key.len(), 32);
    assert_eq!(
        alice.call("key_package_info", &json!({ "key_package": b64("junk") }))["error"],
        "bad_key_package"
    );

    // A commit that adds carol tells bob her identity and the same key.
    let add = ok(alice.call("add", &json!({ "group_id": GID, "key_packages": [carol_kp] })));
    ok(alice.call("confirm", &json!({ "group_id": GID })));
    let c = ok(read(&mut bob, &s(&add, "commit")));
    assert_eq!(
        c["added_keys"],
        json!([{ "identity": who, "signature_key": s(&info, "signature_key") }])
    );

    // Every member's key is in the summary.
    let m = ok(bob.call("members", &json!({ "group_id": GID })));
    let keys = m["member_keys"].as_array().unwrap();
    assert_eq!(keys.len(), 3);
    assert!(
        keys.iter()
            .any(|k| k["identity"] == json!(who) && k["signature_key"] == info["signature_key"])
    );
}

#[test]
fn membership_approvals_are_signed_with_the_device_mls_key_and_nothing_else_is() {
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};
    let mut alice = device("alice", 1);
    let mut bob = device("bob", 2);
    group(&mut alice, &mut [&mut bob]);
    let payload = format!("SKY-gauth-v1|add|{GID}|carol|{}|1|1700000000000", id("alice", 1));
    let r = ok(alice.call("sign_auth", &json!({ "payload": payload })));
    assert_eq!(s(&r, "identity"), id("alice", 1));

    // Bob checks it with the key the group's tree has for alice's device (ADR-031).
    let m = ok(bob.call("members", &json!({ "group_id": GID })));
    let key = m["member_keys"]
        .as_array()
        .unwrap()
        .iter()
        .find(|k| k["identity"] == json!(id("alice", 1)))
        .map(|k| unb64(k["signature_key"].as_str().unwrap()))
        .unwrap();
    let vk = VerifyingKey::from_bytes(&key.try_into().unwrap()).unwrap();
    let sig = Signature::from_slice(&unb64(&s(&r, "signature"))).unwrap();
    assert!(vk.verify(payload.as_bytes(), &sig).is_ok());
    assert!(vk.verify(payload.replace("carol", "mallory").as_bytes(), &sig).is_err());

    // Only approval payloads, of bounded size, and only with an identity.
    for bad in [
        json!({ "payload": "MLS 1.0 anything" }),
        json!({ "payload": format!("SKY-gauth-v1|{}", "a".repeat(2000)) }),
        json!({}),
    ] {
        assert_eq!(alice.call("sign_auth", &bad)["error"], "bad_args");
    }
    assert_eq!(
        Core::new().call("sign_auth", &json!({ "payload": "SKY-gauth-v1|x" }))["error"],
        "no_identity"
    );
}
