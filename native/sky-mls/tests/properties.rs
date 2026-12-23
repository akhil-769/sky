//! Property tests: everything the core parses comes from the server or another
//! member. Arbitrary bytes and JSON must give an error, never a panic or a crash
//! through the C ABI.

use base64::Engine;
use proptest::prelude::*;
use serde_json::{Value, json};
use sky_mls::Core;

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

/// A core with an identity and a group, so ops reach their parsers.
fn ready() -> (Core, String) {
    let mut c = Core::new();
    assert!(
        c.call("init", &json!({ "identity": "sky:prop:00000000-0000-4000-8000-000000000000" }))
            .get("error")
            .is_none()
    );
    let g = b64(&[9u8; 16]);
    assert!(c.call("create", &json!({ "group_id": g })).get("error").is_none());
    (c, g)
}

fn json_value() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::from),
        any::<i64>().prop_map(Value::from),
        ".{0,40}".prop_map(Value::from),
        proptest::collection::vec(any::<u8>(), 0..200).prop_map(|b| Value::from(b64(&b))),
    ];
    leaf.prop_recursive(3, 32, 6, |inner| {
        prop_oneof![
            proptest::collection::vec(inner.clone(), 0..6).prop_map(Value::from),
            proptest::collection::btree_map("[a-z_]{1,12}", inner, 0..6).prop_map(|m| Value::Object(m.into_iter().collect())),
        ]
    })
}

const OPS: [&str; 20] = [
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
];

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    #[test]
    fn jpeg_reencode_never_panics(raw in proptest::collection::vec(any::<u8>(), 0..4096), flips in proptest::collection::vec((any::<usize>(), 1u8..), 1..8)) {
        let mut c = Core::new();
        let out = c.call("jpeg_reencode", &json!({ "data": b64(&raw) }));
        prop_assert!(out.is_object());
        // A real JPEG with a few bytes flipped: an error or a clean re-encode.
        let mut img = vec![];
        jpeg_encoder::Encoder::new(&mut img, 80).encode(&[90u8; 24 * 24 * 3], 24, 24, jpeg_encoder::ColorType::Rgb).unwrap();
        for (at, x) in flips { let i = at % img.len(); img[i] ^= x; }
        let out = c.call("jpeg_reencode", &json!({ "data": b64(&img) }));
        prop_assert!(out.get("error").is_some() || out.get("data").is_some(), "{}", out);
    }

    #[test]
    fn anim_reencode_never_panics(flips in proptest::collection::vec((any::<usize>(), 1u8..), 1..10), webp in any::<bool>()) {
        let mut img = vec![];
        if webp {
            image_webp::WebPEncoder::new(&mut img).encode(&[120u8; 12 * 12 * 4], 12, 12, image_webp::ColorType::Rgba8).unwrap();
        } else {
            let mut e = gif::Encoder::new(&mut img, 12, 12, &[0, 0, 0, 255, 255, 255]).unwrap();
            for _ in 0..2 { e.write_frame(&gif::Frame { width: 12, height: 12, buffer: vec![1u8; 144].into(), ..gif::Frame::default() }).unwrap(); }
            drop(e);
        }
        for (at, x) in flips { let i = 6 + at % (img.len() - 6); img[i] ^= x; }
        let out = Core::new().call("anim_reencode", &json!({ "data": b64(&img) }));
        prop_assert!(out.get("error").is_some() || out.get("data").is_some(), "{}", out);
    }

    #[test]
    fn inspectors_never_panic(raw in proptest::collection::vec(any::<u8>(), 0..4096)) {
        let _ = sky_mls::inspect_key_package(&raw);
        let _ = sky_mls::inspect_handshake(&raw);
        let _ = sky_mls::inspect_application(&raw);
    }

    #[test]
    fn hostile_messages_are_errors(body in proptest::collection::vec(any::<u8>(), 0..4096)) {
        let (mut c, g) = ready();
        let out = c.call("process", &json!({ "group_id": g, "message": b64(&body) }));
        prop_assert!(out.get("error").is_some(), "{out}");
        let out = c.call("join", &json!({ "welcome": b64(&body) }));
        prop_assert!(out.get("error").is_some(), "{out}");
        // The group still works afterwards.
        let sent = c.call("encrypt", &json!({ "group_id": g, "plaintext": b64(b"hi") }));
        prop_assert!(sent.get("error").is_none(), "{}", sent);
    }

    #[test]
    fn arbitrary_ops_and_arguments_never_panic(op in prop::sample::select(OPS.to_vec()), args in json_value()) {
        let (mut c, _) = ready();
        let out = c.call(op, &args);
        prop_assert!(out.is_object(), "{out}");
    }

    #[test]
    fn the_c_abi_survives_any_strings(op in ".{0,20}", args in ".{0,300}") {
        use std::ffi::CString;
        let (Ok(op), Ok(args)) = (CString::new(op), CString::new(args)) else { return Ok(()) };
        // SAFETY: valid NUL-terminated strings; the result is freed with sky_mls_free.
        unsafe {
            let out = sky_mls::sky_mls_call(op.as_ptr(), args.as_ptr());
            prop_assert!(!out.is_null());
            let s = std::ffi::CStr::from_ptr(out).to_str().unwrap().to_owned();
            sky_mls::sky_mls_free(out);
            prop_assert!(serde_json::from_str::<Value>(&s).is_ok());
        }
    }
}
