//! Any op, any arguments, any state: the core answers with JSON, never a panic.
//! The first byte picks the op; the rest is the arguments, as JSON if it parses,
//! otherwise as base64 under every field name the ops read.
#![no_main]
use base64::Engine;
use libfuzzer_sys::fuzz_target;
use serde_json::{Value, json};

const OPS: &[&str] = &[
    "sign_auth",
    "jpeg_reencode",
    "anim_reencode",
    "load",
    "init",
    "identity",
    "key_packages",
    "create",
    "add",
    "remove",
    "update",
    "commit_pending",
    "confirm",
    "discard",
    "leave",
    "encrypt",
    "process",
    "join",
    "members",
    "kt_lookup",
    "kt_history",
    "kt_head",
    "key_package_info",
];

const IDENTITY: &str = "sky:fuzzer:00000000-0000-4000-8000-000000000001";

fuzz_target!(|data: &[u8]| {
    let Some((&pick, rest)) = data.split_first() else { return };
    let args: Value = serde_json::from_slice(rest).unwrap_or_else(|_| {
        let b = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(rest);
        json!({ "data": b, "message": b, "welcome": b, "proof": b, "state": b, "key_package": b,
                "group": b, "head": b, "identity": IDENTITY, "username": "fuzzer" })
    });
    let mut core = sky_mls::Core::new();
    // Half the inputs run against a core with an identity, so the group ops get past it.
    if pick & 0x80 != 0 {
        let _ = core.call("init", &json!({ "identity": IDENTITY }));
    }
    let out = core.call(OPS[usize::from(pick) % OPS.len()], &args);
    assert!(out.is_object(), "{out}");
});
