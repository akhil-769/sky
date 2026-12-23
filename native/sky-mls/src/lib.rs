//! SKY's group encryption core: a thin layer over OpenMLS (RFC 9420), ADR-023.
//!
//! One entry point, `Core::call(op, args) -> result`, JSON in and out, with bytes as
//! base64url, so the Android (JNI), iOS (C ABI) and test bindings are identical and the
//! bridge has no per-type conversions to get wrong. No cryptography is implemented here:
//! every protocol step is OpenMLS's, with its RustCrypto provider.
//!
//! - Ciphersuite MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519 (RFC 9420's mandatory one).
//! - Every device is its own member (leaf). Its credential is `sky:<username>:<device>`;
//!   the server checks that when the device uploads key packages.
//! - Handshake messages (commits, proposals) are sent as MLS PublicMessages so the
//!   server can check membership changes against its own records; application messages
//!   are always encrypted (PrivateMessage), padded to 256-byte buckets.
//! - The whole state (signing key, groups, epoch secrets) lives in one in-memory store
//!   that `save` exports; the app keeps it in its SQLCipher database. Nothing is logged,
//!   and errors never include key material.

use std::collections::HashMap;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_memory_storage::MemoryStorage;
use openmls_rust_crypto::RustCrypto;
use openmls_traits::OpenMlsProvider;
use serde_json::{Value, json};
use tls_codec::{Deserialize as _, Serialize as _};

pub const CIPHERSUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
/// Where our own identity record lives inside the store (outside OpenMLS's key space).
const IDENTITY_KEY: &[u8] = b"sky-mls/identity/v1";
/// Most members a group may have (devices, not people).
pub const MAX_LEAVES: usize = 500;

#[derive(Default)]
pub struct Provider {
    crypto: RustCrypto,
    storage: MemoryStorage,
}

impl OpenMlsProvider for Provider {
    type CryptoProvider = RustCrypto;
    type RandProvider = RustCrypto;
    type StorageProvider = MemoryStorage;
    fn storage(&self) -> &MemoryStorage {
        &self.storage
    }
    fn crypto(&self) -> &RustCrypto {
        &self.crypto
    }
    fn rand(&self) -> &RustCrypto {
        &self.crypto
    }
}

/// A short, key-free error code for the app.
#[derive(Debug)]
pub struct Error(pub &'static str);

type R<T> = Result<T, Error>;

/// Membership approvals (ADR-031) start with this; nothing else is signed by `sign_auth`.
const AUTH_PREFIX: &str = "SKY-gauth-v1|";
const AUTH_MAX: usize = 1024;

fn b64(b: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(b)
}

fn arg_bytes(args: &Value, k: &str) -> R<Vec<u8>> {
    args[k]
        .as_str()
        .and_then(|s| URL_SAFE_NO_PAD.decode(s).ok())
        .ok_or(Error("bad_args"))
}

fn arg_str<'a>(args: &'a Value, k: &str) -> R<&'a str> {
    args[k].as_str().ok_or(Error("bad_args"))
}

/// Checks a key transparency answer from the server against the pinned keys:
/// `{signing_key, vrf_key, head: {epoch, root, signature}, username, proof}`.
/// Lookup returns `{version, epoch, entry}`; history returns `{versions: [...]}`, newest
/// first. `entry` is `{kind: "identity", key}` or `{kind: "deleted"}`.
/// The largest received photo accepted: a SKY sender makes at most 2048 px on the
/// long side (2048 × 2048 = 4.19 MP).
const JPEG_MAX_PIXELS: u64 = 4_300_000;

/// Received photos (§25.5): decoded by a memory-safe Rust decoder with a size cap and
/// re-encoded, so the phone's native image decoder only sees SKY's own JPEG.
fn jpeg_reencode(a: &Value) -> R<Value> {
    let raw = arg_bytes(a, "data")?;
    let quality = a["quality"].as_u64().unwrap_or(85).clamp(50, 95) as u8;
    let mut dec = jpeg_decoder::Decoder::new(std::io::Cursor::new(&raw));
    dec.read_info().map_err(|_| Error("bad_image"))?;
    let info = dec.info().ok_or(Error("bad_image"))?;
    let (w, h) = (u64::from(info.width), u64::from(info.height));
    if w == 0 || h == 0 || w * h > JPEG_MAX_PIXELS {
        return Err(Error("bad_image"));
    }
    dec.set_max_decoding_buffer_size((JPEG_MAX_PIXELS * 4) as usize);
    let px = dec.decode().map_err(|_| Error("bad_image"))?;
    let rgb: Vec<u8> = match info.pixel_format {
        jpeg_decoder::PixelFormat::RGB24 => px,
        jpeg_decoder::PixelFormat::L8 => px.iter().flat_map(|&l| [l, l, l]).collect(),
        jpeg_decoder::PixelFormat::L16 => px.as_chunks::<2>().0.iter().flat_map(|c| [c[0], c[0], c[0]]).collect(),
        jpeg_decoder::PixelFormat::CMYK32 => px
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|c| {
                let k = u16::from(c[3]);
                [c[0], c[1], c[2]].map(|v| ((u16::from(v) * k) / 255) as u8)
            })
            .collect(),
    };
    if rgb.len() as u64 != w * h * 3 {
        return Err(Error("bad_image"));
    }
    let mut out = Vec::with_capacity(raw.len());
    jpeg_encoder::Encoder::new(&mut out, quality)
        .encode(&rgb, info.width, info.height, jpeg_encoder::ColorType::Rgb)
        .map_err(|_| Error("bad_image"))?;
    Ok(json!({ "data": b64(&out), "width": info.width, "height": info.height }))
}

/// Limits for received GIF/WebP (the GIF provider's renditions are well inside them).
const ANIM_MAX_BYTES: usize = 4 << 20;
const ANIM_MAX_SIDE: u32 = 1024;
const ANIM_MAX_FRAMES: u32 = 500;
/// Total decoded pixels over all frames: bounds the work a small file can cause.
const ANIM_MAX_TOTAL_PIXELS: u64 = 100_000_000;

/// Received GIFs and WebP (§25.5, ADR-026): decoded by pure-Rust decoders with limits and
/// rewritten as a fresh GIF, so the phone's own decoder only ever sees SKY's output.
/// GIF frames are copied in their indexed form (lossless); WebP frames are quantised.
fn anim_reencode(a: &Value) -> R<Value> {
    let raw = arg_bytes(a, "data")?;
    if raw.len() > ANIM_MAX_BYTES {
        return Err(Error("bad_image"));
    }
    let (w, h, frames, out) = if raw.starts_with(b"GIF8") {
        gif_rewrite(&raw)?
    } else if raw.len() >= 12 && &raw[..4] == b"RIFF" && &raw[8..12] == b"WEBP" {
        webp_to_gif(&raw)?
    } else {
        return Err(Error("bad_image"));
    };
    Ok(json!({ "data": b64(&out), "width": w, "height": h, "frames": frames }))
}

fn anim_dims_ok(w: u32, h: u32) -> bool {
    (1..=ANIM_MAX_SIDE).contains(&w) && (1..=ANIM_MAX_SIDE).contains(&h)
}

fn gif_rewrite(raw: &[u8]) -> R<(u16, u16, u32, Vec<u8>)> {
    let bad = |_| Error("bad_image");
    let mut opts = gif::DecodeOptions::new();
    opts.set_color_output(gif::ColorOutput::Indexed);
    opts.set_memory_limit(gif::MemoryLimit::Bytes(
        std::num::NonZeroU64::new(u64::from(ANIM_MAX_SIDE).pow(2) * 4).unwrap(),
    ));
    opts.check_frame_consistency(true);
    let mut dec = opts.read_info(std::io::Cursor::new(raw)).map_err(bad)?;
    let (w, h) = (dec.width(), dec.height());
    if !anim_dims_ok(u32::from(w), u32::from(h)) {
        return Err(Error("bad_image"));
    }
    let global = dec.global_palette().map(<[u8]>::to_vec);
    let mut out = Vec::with_capacity(raw.len());
    let mut enc = gif::Encoder::new(&mut out, w, h, global.as_deref().unwrap_or(&[])).map_err(|_| Error("bad_image"))?;
    enc.set_repeat(gif::Repeat::Infinite).map_err(|_| Error("bad_image"))?;
    let (mut n, mut total) = (0u32, 0u64);
    while let Some(f) = dec.read_next_frame().map_err(bad)? {
        n += 1;
        total += u64::from(f.width) * u64::from(f.height);
        let inside = u32::from(f.left) + u32::from(f.width) <= u32::from(w) && u32::from(f.top) + u32::from(f.height) <= u32::from(h);
        let palette = f.palette.as_ref().or(global.as_ref());
        if n > ANIM_MAX_FRAMES || total > ANIM_MAX_TOTAL_PIXELS || !inside || palette.is_none() {
            return Err(Error("bad_image"));
        }
        let colours = palette.map_or(0, |p| p.len() / 3);
        if f.buffer.iter().any(|&i| usize::from(i) >= colours) || f.transparent.is_some_and(|t| usize::from(t) >= colours) {
            return Err(Error("bad_image"));
        }
        let frame = gif::Frame {
            delay: f.delay,
            dispose: f.dispose,
            transparent: f.transparent,
            left: f.left,
            top: f.top,
            width: f.width,
            height: f.height,
            palette: f.palette.clone(),
            buffer: std::borrow::Cow::Borrowed(&f.buffer),
            ..gif::Frame::default()
        };
        enc.write_frame(&frame).map_err(|_| Error("bad_image"))?;
    }
    if n == 0 {
        return Err(Error("bad_image"));
    }
    drop(enc);
    Ok((w, h, n, out))
}

fn webp_to_gif(raw: &[u8]) -> R<(u16, u16, u32, Vec<u8>)> {
    let bad = |_| Error("bad_image");
    let mut dec = image_webp::WebPDecoder::new(std::io::Cursor::new(raw)).map_err(bad)?;
    let (w, h) = dec.dimensions();
    let frames = if dec.is_animated() { dec.num_frames() } else { 1 };
    if !anim_dims_ok(w, h)
        || frames == 0
        || frames > ANIM_MAX_FRAMES
        || u64::from(w) * u64::from(h) * u64::from(frames) > ANIM_MAX_TOTAL_PIXELS
    {
        return Err(Error("bad_image"));
    }
    dec.set_memory_limit((ANIM_MAX_SIDE as usize).pow(2) * 4 * 2);
    let size = dec.output_buffer_size().ok_or(Error("bad_image"))?;
    let alpha = dec.has_alpha();
    let (w16, h16) = (w as u16, h as u16);
    let mut buf = vec![0u8; size];
    let mut out = Vec::with_capacity(raw.len());
    let mut enc = gif::Encoder::new(&mut out, w16, h16, &[]).map_err(|_| Error("bad_image"))?;
    enc.set_repeat(gif::Repeat::Infinite).map_err(|_| Error("bad_image"))?;
    for _ in 0..frames {
        let ms = if dec.is_animated() {
            dec.read_frame(&mut buf).map_err(bad)?
        } else {
            dec.read_image(&mut buf).map_err(bad).map(|()| 0)?
        };
        let mut rgba: Vec<u8> = if alpha {
            buf.clone()
        } else {
            buf.as_chunks::<3>().0.iter().flat_map(|p| [p[0], p[1], p[2], 255]).collect()
        };
        let mut frame = gif::Frame::from_rgba_speed(w16, h16, &mut rgba, 20);
        frame.delay = u16::try_from(ms / 10).unwrap_or(u16::MAX);
        frame.dispose = gif::DisposalMethod::Background;
        enc.write_frame(&frame).map_err(|_| Error("bad_image"))?;
    }
    drop(enc);
    Ok((w16, h16, frames, out))
}

/// Who a key package belongs to and its signature key, after checking its signature:
/// the app checks the key against key transparency before adding the device (ADR-030).
fn key_package_info(a: &Value) -> R<Value> {
    let raw = arg_bytes(a, "key_package")?;
    let (identity, key) = inspect_key_package(&raw).ok_or(Error("bad_key_package"))?;
    Ok(json!({ "identity": identity, "signature_key": b64(&key) }))
}

/// A signed head on its own, as a contact gossips it (Phase 12): checks the server's
/// signature only, so a contact can't forge one to raise a false alarm.
fn kt_head(a: &Value) -> R<Value> {
    let fixed32 = |v: Vec<u8>| -> R<[u8; 32]> { v.try_into().map_err(|_| Error("bad_args")) };
    let signing = fixed32(arg_bytes(a, "signing_key")?)?;
    let h = &a["head"];
    let head = sky_kt::Head {
        epoch: h["epoch"].as_u64().ok_or(Error("bad_args"))?,
        root: fixed32(arg_bytes(h, "root")?)?,
        signature: arg_bytes(h, "signature")?.try_into().map_err(|_| Error("bad_args"))?,
    };
    head.verify(&signing).map_err(|e| Error(e.code()))?;
    Ok(json!({ "epoch": head.epoch }))
}

fn kt_verify(a: &Value, history: bool) -> R<Value> {
    let fixed32 = |v: Vec<u8>| -> R<[u8; 32]> { v.try_into().map_err(|_| Error("bad_args")) };
    let keys = sky_kt::Keys {
        signing: fixed32(arg_bytes(a, "signing_key")?)?,
        vrf: fixed32(arg_bytes(a, "vrf_key")?)?,
    };
    let h = &a["head"];
    let head = sky_kt::Head {
        epoch: h["epoch"].as_u64().ok_or(Error("bad_args"))?,
        root: fixed32(arg_bytes(h, "root")?)?,
        signature: arg_bytes(h, "signature")?.try_into().map_err(|_| Error("bad_args"))?,
    };
    let username = arg_str(a, "username")?;
    let proof = arg_bytes(a, "proof")?;
    let version = |v: &sky_kt::Version| {
        let entry = match &v.entry {
            sky_kt::Entry::Identity(k) => json!({ "kind": "identity", "key": b64(k) }),
            sky_kt::Entry::Deleted => json!({ "kind": "deleted" }),
            sky_kt::Entry::MlsDevices(keys) => json!({ "kind": "mls_devices", "keys": keys.iter().map(|k| b64(k)).collect::<Vec<_>>() }),
        };
        json!({ "version": v.version, "epoch": v.epoch, "entry": entry })
    };
    let code = |e: sky_kt::Error| Error(e.code());
    if history {
        let vs = sky_kt::verify_history(&keys, &head, username, &proof).map_err(code)?;
        Ok(json!({ "epoch": head.epoch, "versions": vs.iter().map(version).collect::<Vec<_>>() }))
    } else {
        let v = sky_kt::verify_lookup(&keys, &head, username, &proof).map_err(code)?;
        let mut out = version(&v);
        out["head_epoch"] = json!(head.epoch);
        Ok(out)
    }
}

fn ser(m: &MlsMessageOut) -> R<String> {
    m.tls_serialize_detached().map(|b| b64(&b)).map_err(|_| Error("encode"))
}

/// `sky:<username>:<device>`, as the server enforces it.
pub fn valid_identity(id: &str) -> bool {
    let mut parts = id.split(':');
    let (Some("sky"), Some(user), Some(device), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    // Same rule as the server's accounts.username check; device ids are lowercase UUIDs.
    (3..=20).contains(&user.len())
        && user.as_bytes()[0].is_ascii_lowercase()
        && user
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'_')
        && device.len() == 36
        && device.bytes().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
            }
        })
}

fn identity_of(c: &Credential) -> String {
    String::from_utf8_lossy(c.serialized_content()).into_owned()
}

pub struct Core {
    provider: Provider,
}

impl Default for Core {
    fn default() -> Self {
        Self::new()
    }
}

impl Core {
    pub fn new() -> Self {
        Core {
            provider: Provider::default(),
        }
    }

    /// Run one operation. Never panics on bad input: returns `{"error": code}`.
    pub fn call(&mut self, op: &str, args: &Value) -> Value {
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.dispatch(op, args)));
        match r {
            Ok(Ok(v)) => v,
            Ok(Err(Error(code))) => json!({ "error": code }),
            Err(_) => json!({ "error": "internal" }),
        }
    }

    fn dispatch(&mut self, op: &str, a: &Value) -> R<Value> {
        match op {
            "load" => self.load(a),
            "save" => self.save(),
            "init" => self.init(a),
            "identity" => Ok(self.identity().map_or(
                json!({ "identity": null }),
                |(id, pk)| json!({ "identity": id, "signature_key": b64(&pk) }),
            )),
            "key_packages" => self.key_packages(a),
            "create" => self.create(a),
            "add" => self.add(a),
            "remove" => self.remove(a),
            "update" => self.update(a),
            "commit_pending" => self.commit_pending(a),
            "confirm" => self.confirm(a),
            "discard" => self.discard(a),
            "leave" => self.leave(a),
            "encrypt" => self.encrypt(a),
            "process" => self.process(a),
            "join" => self.join(a),
            "members" => self.members(a),
            "forget" => self.forget(a),
            // Key transparency (ADR-024): no MLS state involved.
            "jpeg_reencode" => jpeg_reencode(a),
            "anim_reencode" => anim_reencode(a),
            "kt_lookup" => kt_verify(a, false),
            "kt_history" => kt_verify(a, true),
            "kt_head" => kt_head(a),
            "key_package_info" => key_package_info(a),
            "sign_auth" => self.sign_auth(a),
            _ => Err(Error("unknown_op")),
        }
    }

    // ---------------------------------------------------------------- state

    fn load(&mut self, a: &Value) -> R<Value> {
        self.provider = Provider::default();
        if let Some(s) = a["state"].as_str() {
            let raw = URL_SAFE_NO_PAD.decode(s).map_err(|_| Error("bad_state"))?;
            let storage = MemoryStorage::default();
            *storage.values.write().map_err(|_| Error("bad_state"))? = decode_state(&raw).ok_or(Error("bad_state"))?;
            self.provider = Provider {
                crypto: RustCrypto::default(),
                storage,
            };
        }
        Ok(json!({ "identity": self.identity().map(|(id, _)| id) }))
    }

    fn save(&self) -> R<Value> {
        let v = self.provider.storage.values.read().map_err(|_| Error("save"))?;
        Ok(json!({ "state": b64(&encode_state(&v)) }))
    }

    fn identity(&self) -> Option<(String, Vec<u8>)> {
        let v = self.provider.storage.values.read().ok()?;
        let raw = v.get(IDENTITY_KEY)?;
        let (id, pk): (String, Vec<u8>) = serde_json::from_slice(raw).ok()?;
        Some((id, pk))
    }

    fn signer(&self) -> R<(String, SignatureKeyPair)> {
        let (id, pk) = self.identity().ok_or(Error("no_identity"))?;
        let kp = SignatureKeyPair::read(self.provider.storage(), &pk, CIPHERSUITE.signature_algorithm()).ok_or(Error("no_identity"))?;
        Ok((id, kp))
    }

    fn credential(&self) -> R<(CredentialWithKey, SignatureKeyPair)> {
        let (id, kp) = self.signer()?;
        Ok((
            CredentialWithKey {
                credential: BasicCredential::new(id.into_bytes()).into(),
                signature_key: kp.to_public_vec().into(),
            },
            kp,
        ))
    }

    /// Signs a group membership approval with this device's MLS signature key
    /// (ADR-031), so other admins' phones can check that an admin let someone in.
    /// Only payloads with SKY's approval prefix are signed: this can't be used to sign
    /// anything MLS would accept (MLS signs labelled, length-prefixed structures).
    fn sign_auth(&self, a: &Value) -> R<Value> {
        let payload = arg_str(a, "payload")?;
        if !payload.starts_with(AUTH_PREFIX) || payload.len() > AUTH_MAX {
            return Err(Error("bad_args"));
        }
        let (id, kp) = self.signer()?;
        let sig = openmls_traits::signatures::Signer::sign(&kp, payload.as_bytes()).map_err(|_| Error("sign"))?;
        Ok(json!({ "identity": id, "signature": b64(&sig) }))
    }

    /// Make (once) this device's MLS signing key for `identity`.
    fn init(&mut self, a: &Value) -> R<Value> {
        let id = arg_str(a, "identity")?;
        if !valid_identity(id) {
            return Err(Error("bad_identity"));
        }
        if let Some((have, pk)) = self.identity() {
            if have != id {
                return Err(Error("identity_mismatch"));
            }
            return Ok(json!({ "identity": have, "signature_key": b64(&pk) }));
        }
        let kp = SignatureKeyPair::new(CIPHERSUITE.signature_algorithm()).map_err(|_| Error("keygen"))?;
        kp.store(self.provider.storage()).map_err(|_| Error("store"))?;
        let rec = serde_json::to_vec(&(id, kp.to_public_vec())).map_err(|_| Error("store"))?;
        self.provider
            .storage
            .values
            .write()
            .map_err(|_| Error("store"))?
            .insert(IDENTITY_KEY.to_vec(), rec);
        Ok(json!({ "identity": id, "signature_key": b64(&kp.to_public_vec()) }))
    }

    /// `count` one-time key packages, plus one last-resort package if asked.
    fn key_packages(&mut self, a: &Value) -> R<Value> {
        let count = a["count"].as_u64().unwrap_or(0).min(100) as usize;
        let (cred, kp) = self.credential()?;
        let mut out = Vec::with_capacity(count + 1);
        let last = a["last_resort"].as_bool().unwrap_or(false);
        for i in 0..count + usize::from(last) {
            // Every package declares the LastResort extension, which a last-resort
            // package carries (RFC 9420 needs it listed in the leaf's capabilities).
            let mut b =
                KeyPackage::builder().leaf_node_capabilities(Capabilities::new(None, None, Some(&[ExtensionType::LastResort]), None, None));
            if i == count {
                b = b.mark_as_last_resort();
            }
            let bundle = b
                .build(CIPHERSUITE, &self.provider, &kp, cred.clone())
                .map_err(|_| Error("keypackage"))?;
            let bytes = MlsMessageOut::from(bundle.key_package().clone())
                .tls_serialize_detached()
                .map_err(|_| Error("encode"))?;
            out.push(b64(&bytes));
        }
        Ok(json!({ "packages": out }))
    }

    // ---------------------------------------------------------------- groups

    fn group_id(a: &Value) -> R<GroupId> {
        let raw = arg_bytes(a, "group_id")?;
        if raw.len() != 16 {
            return Err(Error("bad_group_id"));
        }
        Ok(GroupId::from_slice(&raw))
    }

    fn load_group(&self, gid: &GroupId) -> R<MlsGroup> {
        MlsGroup::load(self.provider.storage(), gid)
            .map_err(|_| Error("store"))?
            .ok_or(Error("unknown_group"))
    }

    fn create_config() -> MlsGroupCreateConfig {
        MlsGroupCreateConfig::builder()
            .ciphersuite(CIPHERSUITE)
            .use_ratchet_tree_extension(true)
            .wire_format_policy(MIXED_PLAINTEXT_WIRE_FORMAT_POLICY)
            .padding_size(256)
            // A message sent just before a commit still opens just after it.
            .max_past_epochs(2)
            .sender_ratchet_configuration(SenderRatchetConfiguration::new(20, 1000))
            .build()
    }

    fn join_config() -> MlsGroupJoinConfig {
        MlsGroupJoinConfig::builder()
            .use_ratchet_tree_extension(true)
            .wire_format_policy(MIXED_PLAINTEXT_WIRE_FORMAT_POLICY)
            .padding_size(256)
            .max_past_epochs(2)
            .sender_ratchet_configuration(SenderRatchetConfiguration::new(20, 1000))
            .build()
    }

    fn summary(g: &MlsGroup) -> Value {
        let members: Vec<String> = g.members().map(|m| identity_of(&m.credential)).collect();
        // Each device's signature key, to check against key transparency (ADR-030).
        let keys: Vec<Value> = g
            .members()
            .map(|m| json!({ "identity": identity_of(&m.credential), "signature_key": b64(&m.signature_key) }))
            .collect();
        json!({ "group_id": b64(g.group_id().as_slice()), "epoch": g.epoch().as_u64(), "members": members, "member_keys": keys })
    }

    fn create(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        let (cred, kp) = self.credential()?;
        if MlsGroup::load(self.provider.storage(), &gid).map_err(|_| Error("store"))?.is_some() {
            return Err(Error("group_exists"));
        }
        let g = MlsGroup::new_with_group_id(&self.provider, &kp, &Self::create_config(), gid, cred).map_err(|_| Error("create"))?;
        Ok(Self::summary(&g))
    }

    /// Add devices by their key packages. Leaves a pending commit: `confirm` once the
    /// server accepted it, `discard` if it didn't.
    fn add(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        let mut g = self.load_group(&gid)?;
        let (_, kp) = self.signer()?;
        let list = a["key_packages"].as_array().ok_or(Error("bad_args"))?;
        if list.is_empty() || g.members().count() + list.len() > MAX_LEAVES {
            return Err(Error("too_many"));
        }
        let mut kps = Vec::with_capacity(list.len());
        for v in list {
            let raw = v.as_str().and_then(|s| URL_SAFE_NO_PAD.decode(s).ok()).ok_or(Error("bad_args"))?;
            let msg = MlsMessageIn::tls_deserialize_exact(raw).map_err(|_| Error("bad_key_package"))?;
            let MlsMessageBodyIn::KeyPackage(kpi) = msg.extract() else {
                return Err(Error("bad_key_package"));
            };
            let kp_ok = kpi
                .validate(self.provider.crypto(), ProtocolVersion::Mls10)
                .map_err(|_| Error("bad_key_package"))?;
            if kp_ok.ciphersuite() != CIPHERSUITE || !valid_identity(&identity_of(kp_ok.leaf_node().credential())) {
                return Err(Error("bad_key_package"));
            }
            kps.push(kp_ok);
        }
        let (commit, welcome, _) = g.add_members(&self.provider, &kp, &kps).map_err(|_| Error("commit"))?;
        Ok(json!({ "commit": ser(&commit)?, "welcome": ser(&welcome)?, "epoch": g.epoch().as_u64() }))
    }

    /// Remove every device of these people (`sky:<username>:` prefixes) or exact identities.
    fn remove(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        let mut g = self.load_group(&gid)?;
        let (me, kp) = self.signer()?;
        let who: Vec<String> = a["identities"]
            .as_array()
            .ok_or(Error("bad_args"))?
            .iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect();
        let matches = |id: &str| {
            who.iter()
                .any(|w| if w.ends_with(':') { id.starts_with(w.as_str()) } else { id == w })
        };
        let leaves: Vec<LeafNodeIndex> = g
            .members()
            .filter(|m| matches(&identity_of(&m.credential)))
            .map(|m| m.index)
            .collect();
        if leaves.is_empty() {
            return Err(Error("not_members"));
        }
        if g.members()
            .any(|m| m.index == g.own_leaf_index() && matches(&identity_of(&m.credential)))
            || who.iter().any(|w| w == &me)
        {
            return Err(Error("cannot_remove_self"));
        }
        let (commit, _, _) = g.remove_members(&self.provider, &kp, &leaves).map_err(|_| Error("commit"))?;
        Ok(json!({ "commit": ser(&commit)?, "removed": leaves.len() }))
    }

    /// Fresh keys for my leaf (post-compromise security). Pending until confirmed.
    fn update(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        let mut g = self.load_group(&gid)?;
        let (_, kp) = self.signer()?;
        let bundle = g
            .self_update(&self.provider, &kp, LeafNodeParameters::default())
            .map_err(|_| Error("commit"))?;
        let (commit, _, _) = bundle.into_contents();
        Ok(json!({ "commit": ser(&commit)? }))
    }

    /// Commit proposals others sent (e.g. someone leaving). Null if there are none.
    fn commit_pending(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        let mut g = self.load_group(&gid)?;
        if g.pending_proposals().next().is_none() {
            return Ok(json!({ "commit": null }));
        }
        let (_, kp) = self.signer()?;
        let (commit, welcome, _) = g.commit_to_pending_proposals(&self.provider, &kp).map_err(|_| Error("commit"))?;
        if welcome.is_some() {
            // Adds only travel in our own `add` commits.
            g.clear_pending_commit(self.provider.storage()).map_err(|_| Error("store"))?;
            return Err(Error("unexpected_add"));
        }
        Ok(json!({ "commit": ser(&commit)? }))
    }

    fn confirm(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        let mut g = self.load_group(&gid)?;
        if g.pending_commit().is_none() {
            return Err(Error("no_pending_commit"));
        }
        g.merge_pending_commit(&self.provider).map_err(|_| Error("merge"))?;
        Ok(Self::summary(&g))
    }

    fn discard(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        let mut g = self.load_group(&gid)?;
        g.clear_pending_commit(self.provider.storage()).map_err(|_| Error("store"))?;
        Ok(Self::summary(&g))
    }

    /// A proposal to remove myself; another member commits it.
    fn leave(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        let mut g = self.load_group(&gid)?;
        let (_, kp) = self.signer()?;
        let p = g.leave_group(&self.provider, &kp).map_err(|_| Error("leave"))?;
        Ok(json!({ "proposal": ser(&p)? }))
    }

    fn encrypt(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        let mut g = self.load_group(&gid)?;
        if g.pending_commit().is_some() {
            return Err(Error("pending_commit"));
        }
        let (_, kp) = self.signer()?;
        let pt = arg_bytes(a, "plaintext")?;
        if pt.len() > 60_000 {
            return Err(Error("too_big"));
        }
        let m = g.create_message(&self.provider, &kp, &pt).map_err(|_| Error("encrypt"))?;
        Ok(json!({ "message": ser(&m)?, "epoch": g.epoch().as_u64() }))
    }

    /// Open anything a group member sent: an application message, a commit (merged at
    /// once) or a proposal (kept for the next commit).
    fn process(&mut self, a: &Value) -> R<Value> {
        let raw = arg_bytes(a, "message")?;
        let msg = MlsMessageIn::tls_deserialize_exact(raw).map_err(|_| Error("bad_message"))?;
        let pm = msg.try_into_protocol_message().map_err(|_| Error("bad_message"))?;
        let gid = pm.group_id().clone();
        let mut g = self.load_group(&gid)?;
        let processed = g.process_message(&self.provider, pm).map_err(|e| match e {
            ProcessMessageError::ValidationError(ValidationError::WrongEpoch) => Error("wrong_epoch"),
            ProcessMessageError::ValidationError(ValidationError::UnableToDecrypt(_)) => Error("undecryptable"),
            _ => Error("invalid"),
        })?;
        let sender = identity_of(processed.credential());
        let group = b64(gid.as_slice());
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(m) => Ok(json!({
                "kind": "app", "group_id": group, "sender": sender, "plaintext": b64(&m.into_bytes()), "epoch": g.epoch().as_u64(),
            })),
            ProcessedMessageContent::ProposalMessage(p) => {
                // Only removals (people leaving) are kept; anything else waits for a commit.
                let leaving = matches!(p.proposal(), Proposal::Remove(_));
                if leaving {
                    g.store_pending_proposal(self.provider.storage(), *p).map_err(|_| Error("store"))?;
                }
                Ok(json!({ "kind": "proposal", "group_id": group, "sender": sender, "kept": leaving }))
            }
            ProcessedMessageContent::StagedCommitMessage(staged) => {
                let added: Vec<String> = staged
                    .add_proposals()
                    .map(|p| identity_of(p.add_proposal().key_package().leaf_node().credential()))
                    .collect();
                let added_keys: Vec<Value> = staged
                    .add_proposals()
                    .map(|p| {
                        let leaf = p.add_proposal().key_package().leaf_node();
                        json!({ "identity": identity_of(leaf.credential()), "signature_key": b64(leaf.signature_key().as_slice()) })
                    })
                    .collect();
                let removed_leaves: Vec<LeafNodeIndex> = staged.remove_proposals().map(|p| p.remove_proposal().removed()).collect();
                let removed: Vec<String> = g
                    .members()
                    .filter(|m| removed_leaves.contains(&m.index))
                    .map(|m| identity_of(&m.credential))
                    .collect();
                let self_removed = staged.self_removed();
                g.merge_staged_commit(&self.provider, *staged).map_err(|_| Error("merge"))?;
                let mut out = Self::summary(&g);
                out["kind"] = json!("commit");
                out["sender"] = json!(sender);
                out["added"] = json!(added);
                out["added_keys"] = json!(added_keys);
                out["removed"] = json!(removed);
                out["self_removed"] = json!(self_removed);
                Ok(out)
            }
            // Our own messages echoed back: the app already has them.
            ProcessedMessageContent::OwnPendingCommit | ProcessedMessageContent::OwnPrivateMessage => Err(Error("own_message")),
            ProcessedMessageContent::ExternalJoinProposalMessage(_) => Err(Error("unsupported")),
        }
    }

    fn join(&mut self, a: &Value) -> R<Value> {
        let raw = arg_bytes(a, "welcome")?;
        let msg = MlsMessageIn::tls_deserialize_exact(raw).map_err(|_| Error("bad_message"))?;
        let MlsMessageBodyIn::Welcome(welcome) = msg.extract() else {
            return Err(Error("bad_message"));
        };
        let staged = StagedWelcome::new_from_welcome(&self.provider, &Self::join_config(), welcome, None).map_err(|_| Error("join"))?;
        let mut g = staged.into_group(&self.provider).map_err(|_| Error("join"))?;
        if g.ciphersuite() != CIPHERSUITE || g.members().count() > MAX_LEAVES {
            // Only our suite is allowed; a group in any other is dropped at once.
            let _ = g.delete(self.provider.storage());
            return Err(Error("join"));
        }
        Ok(Self::summary(&g))
    }

    fn members(&self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        Ok(Self::summary(&self.load_group(&gid)?))
    }

    fn forget(&mut self, a: &Value) -> R<Value> {
        let gid = Self::group_id(a)?;
        if let Ok(mut g) = self.load_group(&gid) {
            g.delete(self.provider.storage()).map_err(|_| Error("store"))?;
        }
        Ok(json!({ "ok": true }))
    }
}

/// For the server: who a key package belongs to, after checking its signature.
/// Returns the credential identity and the leaf's signature key.
pub fn inspect_key_package(raw: &[u8]) -> Option<(String, Vec<u8>)> {
    let msg = MlsMessageIn::tls_deserialize_exact(raw).ok()?;
    let MlsMessageBodyIn::KeyPackage(kpi) = msg.extract() else {
        return None;
    };
    let kp = kpi.validate(&RustCrypto::default(), ProtocolVersion::Mls10).ok()?;
    if kp.ciphersuite() != CIPHERSUITE {
        return None;
    }
    let id = identity_of(kp.leaf_node().credential());
    valid_identity(&id).then(|| (id, kp.leaf_node().signature_key().as_slice().to_vec()))
}

/// For the server: the routing facts of a handshake message (sent as a PublicMessage),
/// read without any group secrets. `None` for application messages or anything else.
pub struct HandshakeView {
    pub group_id: Vec<u8>,
    pub epoch: u64,
    pub is_commit: bool,
}

pub fn inspect_handshake(raw: &[u8]) -> Option<HandshakeView> {
    let msg = MlsMessageIn::tls_deserialize_exact(raw).ok()?;
    let MlsMessageBodyIn::PublicMessage(pm) = msg.extract() else {
        return None;
    };
    let is_commit = match pm.content_type() {
        ContentType::Commit => true,
        ContentType::Proposal => false,
        _ => return None,
    };
    Some(HandshakeView {
        group_id: pm.group_id().as_slice().to_vec(),
        epoch: pm.epoch().as_u64(),
        is_commit,
    })
}

/// For the server: the group and epoch of an application message (PrivateMessage).
pub fn inspect_application(raw: &[u8]) -> Option<(Vec<u8>, u64)> {
    let msg = MlsMessageIn::tls_deserialize_exact(raw).ok()?;
    let MlsMessageBodyIn::PrivateMessage(pm) = msg.extract() else {
        return None;
    };
    (pm.content_type() == ContentType::Application).then(|| (pm.group_id().as_slice().to_vec(), pm.epoch().as_u64()))
}

/// State export: "SKYMLS1", count, then (len, key, len, value) entries in key order.
const STATE_MAGIC: &[u8] = b"SKYMLS1";

fn encode_state(v: &HashMap<Vec<u8>, Vec<u8>>) -> Vec<u8> {
    let mut keys: Vec<&Vec<u8>> = v.keys().collect();
    keys.sort();
    let mut out = STATE_MAGIC.to_vec();
    out.extend_from_slice(&(keys.len() as u32).to_be_bytes());
    for k in keys {
        for part in [k, &v[k]] {
            out.extend_from_slice(&(part.len() as u32).to_be_bytes());
            out.extend_from_slice(part);
        }
    }
    out
}

fn decode_state(raw: &[u8]) -> Option<HashMap<Vec<u8>, Vec<u8>>> {
    let mut rest = raw.strip_prefix(STATE_MAGIC)?;
    let mut take = |n: usize| -> Option<&[u8]> {
        if rest.len() < n {
            return None;
        }
        let (a, b) = rest.split_at(n);
        rest = b;
        Some(a)
    };
    let count = u32::from_be_bytes(take(4)?.try_into().ok()?) as usize;
    let mut map = HashMap::with_capacity(count.min(100_000));
    for _ in 0..count {
        let kl = u32::from_be_bytes(take(4)?.try_into().ok()?) as usize;
        let k = take(kl)?.to_vec();
        let vl = u32::from_be_bytes(take(4)?.try_into().ok()?) as usize;
        let val = take(vl)?.to_vec();
        map.insert(k, val);
    }
    take(1).is_none().then_some(map)
}

// ---------------------------------------------------------------- bindings

mod ffi {
    use super::Core;
    use std::sync::Mutex;

    /// The app's single MLS state (one per process).
    pub static CORE: Mutex<Option<Core>> = Mutex::new(None);

    pub fn call_global(op: &str, args: &str) -> String {
        let args: serde_json::Value = serde_json::from_str(args).unwrap_or(serde_json::Value::Null);
        let mut g = CORE.lock().unwrap_or_else(|p| p.into_inner());
        g.get_or_insert_with(Core::new).call(op, &args).to_string()
    }
}

/// C ABI (iOS): returns a string the caller frees with `sky_mls_free`.
///
/// # Safety
/// `op` and `args` must be valid NUL-terminated UTF-8 strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sky_mls_call(op: *const std::os::raw::c_char, args: *const std::os::raw::c_char) -> *mut std::os::raw::c_char {
    use std::ffi::{CStr, CString};
    if op.is_null() || args.is_null() {
        return std::ptr::null_mut();
    }
    // SAFETY: the caller promises valid C strings.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- C ABI boundary, reviewed; see the SAFETY note
    let (op, args) = unsafe { (CStr::from_ptr(op).to_string_lossy(), CStr::from_ptr(args).to_string_lossy()) };
    CString::new(ffi::call_global(&op, &args))
        .map(CString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

/// # Safety
/// `s` must come from `sky_mls_call` and be freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sky_mls_free(s: *mut std::os::raw::c_char) {
    if !s.is_null() {
        // SAFETY: allocated by CString::into_raw in sky_mls_call.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- C ABI boundary, reviewed; see the SAFETY note
        drop(unsafe { std::ffi::CString::from_raw(s) });
    }
}

/// JNI (Android): `expo.modules.skymls.SkyMlsNative.call(op, args)`.
#[cfg(any(target_os = "android", feature = "jni"))]
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_skymls_SkyMlsNative_call<'l>(
    mut env: jni::JNIEnv<'l>,
    _class: jni::objects::JClass<'l>,
    op: jni::objects::JString<'l>,
    args: jni::objects::JString<'l>,
) -> jni::sys::jstring {
    let op: String = env.get_string(&op).map(Into::into).unwrap_or_default();
    let args: String = env.get_string(&args).map(Into::into).unwrap_or_default();
    let out = ffi::call_global(&op, &args);
    env.new_string(out).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}
