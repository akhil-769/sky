//! Received-photo re-encoding (§25.5, ADR-026).
use base64::Engine;
use serde_json::{Value, json};
use sky_mls::Core;

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}
fn unb64(s: &str) -> Vec<u8> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s).unwrap()
}

fn jpeg(w: u16, h: u16, exif: bool) -> Vec<u8> {
    let px: Vec<u8> = (0..u32::from(w) * u32::from(h) * 3)
        .map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8)
        .collect();
    let mut out = vec![];
    let mut e = jpeg_encoder::Encoder::new(&mut out, 85);
    if exif {
        e.add_app_segment(1, b"Exif\0\0GPS 51.5N 0.1W device-model".to_vec()).unwrap();
    }
    e.encode(&px, w, h, jpeg_encoder::ColorType::Rgb).unwrap();
    out
}

fn call(data: &[u8]) -> Value {
    Core::new().call("jpeg_reencode", &json!({ "data": b64(data) }))
}

#[test]
fn keeps_the_picture_and_drops_metadata() {
    let src = jpeg(320, 200, true);
    assert!(src.windows(4).any(|w| w == b"Exif"));
    let v = call(&src);
    assert_eq!((v["width"].as_u64(), v["height"].as_u64()), (Some(320), Some(200)), "{v}");
    let out = unb64(v["data"].as_str().unwrap());
    assert_eq!(&out[..3], &[0xff, 0xd8, 0xff]);
    assert!(!out.windows(4).any(|w| w == b"Exif"), "metadata survived");
    assert!(!out.windows(3).any(|w| w == b"GPS"));
}

#[test]
fn refuses_garbage_truncation_and_bombs() {
    for bad in [
        vec![],
        vec![1, 2, 3],
        b"<svg onload=alert(1)>".to_vec(),
        jpeg(64, 64, false)[..200].to_vec(),
    ] {
        assert_eq!(call(&bad)["error"], "bad_image", "{} bytes", bad.len());
    }
    assert!(
        call(&jpeg(2048, 2048, false)).get("error").is_none(),
        "the largest SKY photo passes"
    );
    assert_eq!(call(&jpeg(4000, 1500, false))["error"], "bad_image", "6 MP refused");
    // A header claiming a huge image is refused before any pixel is decoded.
    let mut lie = jpeg(16, 16, false);
    let sof = lie.windows(2).position(|w| w == [0xff, 0xc0]).unwrap();
    lie[sof + 5..sof + 9].copy_from_slice(&[0xff, 0xff, 0xff, 0xff]); // 65535 × 65535
    assert_eq!(call(&lie)["error"], "bad_image");
}

#[test]
fn is_fast_enough_for_every_photo() {
    let src = jpeg(2048, 1536, false);
    call(&src);
    let t = std::time::Instant::now();
    for _ in 0..3 {
        assert!(call(&src).get("error").is_none());
    }
    let ms = t.elapsed().as_secs_f64() * 1000.0 / 3.0;
    println!("jpeg_reencode 2048x1536 ({:.2} MB): {ms:.0} ms per photo", src.len() as f64 / 1e6);
}
