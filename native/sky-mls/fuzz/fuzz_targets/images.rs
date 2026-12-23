//! Received images (ADR-026): any bytes give a refusal or a fresh JPEG/GIF.
#![no_main]
use base64::Engine;
use libfuzzer_sys::fuzz_target;
use serde_json::json;

fuzz_target!(|data: &[u8]| {
    let b = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(data);
    let mut core = sky_mls::Core::new();
    for op in ["jpeg_reencode", "anim_reencode"] {
        let out = core.call(op, &json!({ "data": b }));
        if let Some(d) = out["data"].as_str() {
            let img = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(d).unwrap();
            let magic: &[u8] = if op == "jpeg_reencode" { &[0xff, 0xd8, 0xff] } else { b"GIF89a" };
            assert!(img.starts_with(magic), "{op} produced something else");
        } else {
            assert_eq!(out["error"], "bad_image", "{out}");
        }
    }
});
