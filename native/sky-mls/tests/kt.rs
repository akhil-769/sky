//! Key transparency verification through the core's JSON API, as the apps call it,
//! with proofs from a real (in-memory) AKD directory.

use akd::ecvrf::{VRFKeyStorage, VrfError};
use akd::storage::StorageManager;
use akd::storage::memory::AsyncInMemoryDatabase;
use akd::{AzksParallelismConfig, Directory, HistoryParams};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{Value, json};
use sky_kt::{Config, Entry, head_message, label};
use sky_mls::Core;

#[derive(Clone)]
struct Vrf([u8; 32]);

#[async_trait::async_trait]
impl VRFKeyStorage for Vrf {
    async fn retrieve(&self) -> Result<Vec<u8>, VrfError> {
        Ok(self.0.to_vec())
    }
}

fn b64(b: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(b)
}

fn key(n: u8) -> [u8; 33] {
    let mut k = [n; 33];
    k[0] = 0x05;
    k
}

#[tokio::test]
async fn the_core_verifies_lookups_and_histories_and_refuses_lies() {
    let dir = Directory::<Config, _, _>::new(
        StorageManager::new_no_cache(AsyncInMemoryDatabase::new()),
        Vrf(rand::random()),
        AzksParallelismConfig::default(),
    )
    .await
    .unwrap();
    let signer = SigningKey::generate(&mut rand::rngs::OsRng);
    let vrf = dir.get_public_key().await.unwrap().to_bytes();
    for (u, e) in [
        ("alice", Entry::Identity(key(1))),
        ("alice", Entry::Identity(key(2))),
        ("bob", Entry::Deleted),
        ("mls:alice", Entry::MlsDevices(vec![[3u8; 32], [4u8; 32]])),
    ] {
        dir.publish(vec![(label(u), akd::AkdValue(e.encode()))]).await.unwrap();
    }
    let head =
        |h: akd::EpochHash| json!({ "epoch": h.0, "root": b64(&h.1), "signature": b64(&signer.sign(&head_message(h.0, &h.1)).to_bytes()) });
    let args = |h: Value, user: &str, proof: Vec<u8>| json!({ "signing_key": b64(signer.verifying_key().as_bytes()), "vrf_key": b64(&vrf), "head": h, "username": user, "proof": b64(&proof) });
    let mut core = Core::new();

    let (p, h) = dir.lookup(label("alice")).await.unwrap();
    let a = args(head(h), "alice", sky_kt::encode_lookup(&p));
    let v = core.call("kt_lookup", &a);
    assert_eq!(v["entry"], json!({ "kind": "identity", "key": b64(&key(2)) }), "{v}");
    assert_eq!(
        (v["version"].as_u64(), v["epoch"].as_u64(), v["head_epoch"].as_u64()),
        (Some(2), Some(2), Some(4))
    );

    let (p, h) = dir.key_history(&label("alice"), HistoryParams::Complete).await.unwrap();
    let v = core.call("kt_history", &args(head(h), "alice", sky_kt::encode_history(&p)));
    let keys: Vec<Value> = v["versions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["entry"]["key"].clone())
        .collect();
    assert_eq!(keys, vec![json!(b64(&key(2))), json!(b64(&key(1)))], "{v}");

    let (p, h) = dir.lookup(label("bob")).await.unwrap();
    assert_eq!(
        core.call("kt_lookup", &args(head(h), "bob", sky_kt::encode_lookup(&p)))["entry"]["kind"],
        "deleted"
    );

    // Alice's MLS device keys (ADR-030).
    let (p, h) = dir.lookup(label("mls:alice")).await.unwrap();
    assert_eq!(
        core.call("kt_lookup", &args(head(h), "mls:alice", sky_kt::encode_lookup(&p)))["entry"],
        json!({ "kind": "mls_devices", "keys": [b64(&[3u8; 32]), b64(&[4u8; 32])] })
    );

    // A head alone (gossiped by a contact): the signature is all that's checked.
    let sk = json!(b64(signer.verifying_key().as_bytes()));
    let hv = a["head"].clone();
    assert_eq!(core.call("kt_head", &json!({ "signing_key": sk, "head": hv }))["epoch"], 4);
    let mut other_root = hv.clone();
    other_root["root"] = json!(b64(&[9u8; 32]));
    assert_eq!(
        core.call("kt_head", &json!({ "signing_key": sk, "head": other_root }))["error"],
        "bad_head"
    );
    let stranger = SigningKey::generate(&mut rand::rngs::OsRng);
    assert_eq!(
        core.call(
            "kt_head",
            &json!({ "signing_key": b64(stranger.verifying_key().as_bytes()), "head": hv })
        )["error"],
        "bad_head"
    );
    for bad in [
        json!({}),
        json!({ "signing_key": sk }),
        json!({ "signing_key": sk, "head": { "epoch": -1 } }),
    ] {
        assert_eq!(core.call("kt_head", &bad)["error"], "bad_args");
    }

    // Lies and garbage come back as error codes, never a panic.
    let mut wrong_user = a.clone();
    wrong_user["username"] = json!("bob");
    assert_eq!(core.call("kt_lookup", &wrong_user)["error"], "invalid_proof");
    let mut forged = a.clone();
    forged["head"]["root"] = json!(b64(&[0u8; 32]));
    assert_eq!(core.call("kt_lookup", &forged)["error"], "bad_head");
    let mut junk = a.clone();
    junk["proof"] = json!(b64(b"junk"));
    assert_eq!(core.call("kt_lookup", &junk)["error"], "bad_proof");
    for bad in [
        json!({}),
        json!(null),
        json!({ "head": 3 }),
        json!({ "signing_key": "!!", "vrf_key": 1 }),
    ] {
        assert_eq!(core.call("kt_lookup", &bad)["error"], "bad_args");
        assert_eq!(core.call("kt_history", &bad)["error"], "bad_args");
    }
    // Also through the C ABI the iOS module uses.
    let op = std::ffi::CString::new("kt_lookup").unwrap();
    let raw = std::ffi::CString::new(a.to_string()).unwrap();
    // SAFETY: valid C strings in; the result is freed with sky_mls_free.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- C ABI boundary, reviewed; see the SAFETY note
    let out = unsafe {
        let p = sky_mls::sky_mls_call(op.as_ptr(), raw.as_ptr());
        let s = std::ffi::CStr::from_ptr(p).to_str().unwrap().to_owned();
        sky_mls::sky_mls_free(p);
        s
    };
    assert!(out.contains("\"identity\""), "{out}");
}
