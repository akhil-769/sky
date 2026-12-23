//! Received GIF/WebP re-encoding (§25.5, ADR-026).
use base64::Engine;
use serde_json::{Value, json};
use sky_mls::Core;

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}
fn unb64(s: &str) -> Vec<u8> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s).unwrap()
}
fn call(data: &[u8]) -> Value {
    Core::new().call("anim_reencode", &json!({ "data": b64(data) }))
}
fn ok(v: &Value) -> Vec<u8> {
    assert!(v.get("error").is_none(), "{v}");
    unb64(v["data"].as_str().unwrap())
}

/// A GIF with `n` frames and a comment extension holding something that must not survive.
fn gif(w: u16, h: u16, n: usize) -> Vec<u8> {
    let palette: Vec<u8> = (0..=255u8).flat_map(|i| [i, 255 - i, i / 2]).collect();
    let mut out = vec![];
    {
        let mut e = gif::Encoder::new(&mut out, w, h, &palette).unwrap();
        e.set_repeat(gif::Repeat::Infinite).unwrap();
        e.write_raw_extension(gif::Extension::Comment.into(), &[b"GPS 51.5N secret-comment"])
            .unwrap();
        for k in 0..n {
            let buf: Vec<u8> = (0..usize::from(w) * usize::from(h)).map(|i| ((i + k * 7) % 256) as u8).collect();
            let f = gif::Frame {
                width: w,
                height: h,
                delay: 4,
                buffer: buf.into(),
                ..gif::Frame::default()
            };
            e.write_frame(&f).unwrap();
        }
    }
    out
}

fn frames_of(g: &[u8]) -> Vec<(u16, u16, Vec<u8>)> {
    let mut o = gif::DecodeOptions::new();
    o.set_color_output(gif::ColorOutput::Indexed);
    let mut d = o.read_info(g).unwrap();
    let mut v = vec![];
    while let Some(f) = d.read_next_frame().unwrap() {
        v.push((f.width, f.height, f.buffer.to_vec()));
    }
    v
}

fn webp_still(w: u32, h: u32) -> Vec<u8> {
    let px: Vec<u8> = (0..w * h * 4).map(|i| (i * 31 % 251) as u8).collect();
    let mut out = vec![];
    image_webp::WebPEncoder::new(&mut out)
        .encode(&px, w, h, image_webp::ColorType::Rgba8)
        .unwrap();
    out
}

fn le24(v: u32) -> [u8; 3] {
    [v as u8, (v >> 8) as u8, (v >> 16) as u8]
}
fn chunk(tag: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut c = tag.to_vec();
    c.extend((data.len() as u32).to_le_bytes());
    c.extend(data);
    if data.len() % 2 == 1 {
        c.push(0);
    }
    c
}

/// An animated WebP (VP8X + ANIM + ANMF frames wrapping encoder-made VP8L), built by hand
/// because no Rust crate writes animated WebP.
fn webp_animated(w: u32, h: u32, n: u32, claim_w: u32) -> Vec<u8> {
    let mut body = b"WEBP".to_vec();
    let mut vp8x = vec![0x02 | 0x10, 0, 0, 0];
    vp8x.extend(le24(claim_w - 1));
    vp8x.extend(le24(h - 1));
    body.extend(chunk(b"VP8X", &vp8x));
    body.extend(chunk(b"ANIM", &[0, 0, 0, 0, 0, 0]));
    for _ in 0..n {
        let still = webp_still(w, h);
        let vp8l = &still[12..]; // the VP8L chunk, header included
        let mut f = vec![];
        f.extend(le24(0));
        f.extend(le24(0));
        f.extend(le24(w - 1));
        f.extend(le24(h - 1));
        f.extend(le24(80));
        f.push(0);
        f.extend(vp8l);
        body.extend(chunk(b"ANMF", &f));
    }
    let mut out = b"RIFF".to_vec();
    out.extend((body.len() as u32).to_le_bytes());
    out.extend(body);
    out
}

#[test]
fn gif_frames_survive_exactly_and_extensions_dont() {
    let src = gif(40, 30, 3);
    assert!(src.windows(6).any(|w| w == b"secret"));
    let v = call(&src);
    let out = ok(&v);
    assert_eq!(v["frames"], 3);
    assert!(!out.windows(6).any(|w| w == b"secret"), "the comment survived");
    assert_eq!(frames_of(&src), frames_of(&out), "pixels changed");
}

#[test]
fn webp_still_and_animated_become_gif() {
    for (src, n) in [(webp_still(32, 24), 1), (webp_animated(32, 24, 4, 32), 4)] {
        let v = call(&src);
        let out = ok(&v);
        assert!(out.starts_with(b"GIF89a"), "{v}");
        assert_eq!(
            (v["width"].as_u64(), v["height"].as_u64(), v["frames"].as_u64()),
            (Some(32), Some(24), Some(n))
        );
        assert_eq!(frames_of(&out).len(), n as usize);
    }
}

#[test]
fn refuses_garbage_bombs_and_lies() {
    for bad in [
        vec![],
        b"GIF89a".to_vec(),
        b"RIFF\0\0\0\0WEBP".to_vec(),
        b"\xff\xd8\xff\xe0jpeg".to_vec(),
        gif(16, 16, 2)[..60].to_vec(),
    ] {
        assert_eq!(call(&bad)["error"], "bad_image", "{} bytes", bad.len());
    }
    assert_eq!(call(&gif(1100, 10, 1))["error"], "bad_image", "too wide");
    assert_eq!(call(&webp_still(1100, 8))["error"], "bad_image", "too wide");
    assert_eq!(call(&vec![b'G'; 5 << 20])["error"], "bad_image", "too big");
    // A GIF header claiming 65535 × 65535.
    let mut lie = gif(8, 8, 1);
    lie[6..10].copy_from_slice(&[0xff, 0xff, 0xff, 0xff]);
    assert_eq!(call(&lie)["error"], "bad_image");
    // A frame that lies outside the canvas.
    let mut out = vec![];
    {
        let mut e = gif::Encoder::new(&mut out, 8, 8, &[0, 0, 0, 255, 255, 255]).unwrap();
        e.write_frame(&gif::Frame {
            left: 6,
            width: 8,
            height: 8,
            buffer: vec![0u8; 64].into(),
            ..gif::Frame::default()
        })
        .unwrap();
    }
    assert_eq!(call(&out)["error"], "bad_image");
    // Pixel indices past the palette.
    let mut out = vec![];
    {
        let mut e = gif::Encoder::new(&mut out, 4, 4, &[0, 0, 0, 255, 255, 255]).unwrap();
        e.write_frame(&gif::Frame {
            width: 4,
            height: 4,
            buffer: vec![9u8; 16].into(),
            ..gif::Frame::default()
        })
        .unwrap();
    }
    assert_eq!(call(&out)["error"], "bad_image");
    // An animated WebP whose canvas claims more than its frames have.
    assert_eq!(call(&webp_animated(16, 16, 2, 2000))["error"], "bad_image");
    // Too many frames in total.
    assert_eq!(call(&gif(8, 8, 501))["error"], "bad_image");
}

#[test]
fn is_fast_enough() {
    let g = gif(480, 270, 60);
    let w = webp_animated(480, 270, 30, 480);
    for (what, src) in [("GIF 480x270x60", g), ("WebP 480x270x30", w)] {
        let t = std::time::Instant::now();
        ok(&call(&src));
        println!(
            "anim_reencode {what} ({:.2} MB): {:.0} ms",
            src.len() as f64 / 1e6,
            t.elapsed().as_secs_f64() * 1000.0
        );
    }
}
