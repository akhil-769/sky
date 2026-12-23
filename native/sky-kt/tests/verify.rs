//! sky-kt against a real AKD directory (in memory): what the server publishes, a
//! phone can verify, and what a lying server serves, it can't.

use akd::ecvrf::{VRFKeyStorage, VrfError};
use akd::storage::StorageManager;
use akd::storage::memory::AsyncInMemoryDatabase;
use akd::{AzksParallelismConfig, Directory, HistoryParams};
use ed25519_dalek::{Signer, SigningKey};
use sky_kt::{
    Config, Entry, Error, Head, Keys, MAX_MLS_DEVICES, encode_history, encode_lookup, head_message, label, mls_label, verify_history,
    verify_lookup,
};

#[derive(Clone)]
struct Vrf([u8; 32]);

#[async_trait::async_trait]
impl VRFKeyStorage for Vrf {
    async fn retrieve(&self) -> Result<Vec<u8>, VrfError> {
        Ok(self.0.to_vec())
    }
}

type Dir = Directory<Config, AsyncInMemoryDatabase, Vrf>;

struct Server {
    dir: Dir,
    signer: SigningKey,
    keys: Keys,
}

impl Server {
    async fn new() -> Server {
        let vrf = Vrf(rand::random());
        let signer = SigningKey::generate(&mut rand::rngs::OsRng);
        let dir = Dir::new(
            StorageManager::new_no_cache(AsyncInMemoryDatabase::new()),
            vrf.clone(),
            AzksParallelismConfig::default(),
        )
        .await
        .unwrap();
        let vrf_pub = dir.get_public_key().await.unwrap().to_bytes();
        let keys = Keys {
            signing: signer.verifying_key().to_bytes(),
            vrf: vrf_pub,
        };
        Server { dir, signer, keys }
    }

    async fn publish(&self, updates: &[(&str, Entry)]) {
        self.dir
            .publish(updates.iter().map(|(u, e)| (label(u), akd::AkdValue(e.encode()))).collect())
            .await
            .unwrap();
    }

    async fn head(&self) -> Head {
        let h = self.dir.get_epoch_hash().await.unwrap();
        Head {
            epoch: h.0,
            root: h.1,
            signature: self.signer.sign(&head_message(h.0, &h.1)).to_bytes(),
        }
    }

    async fn lookup(&self, u: &str) -> (Head, Vec<u8>) {
        let (p, h) = self.dir.lookup(label(u)).await.unwrap();
        (
            Head {
                epoch: h.0,
                root: h.1,
                signature: self.signer.sign(&head_message(h.0, &h.1)).to_bytes(),
            },
            encode_lookup(&p),
        )
    }

    async fn history(&self, u: &str) -> (Head, Vec<u8>) {
        let (p, h) = self.dir.key_history(&label(u), HistoryParams::Complete).await.unwrap();
        (
            Head {
                epoch: h.0,
                root: h.1,
                signature: self.signer.sign(&head_message(h.0, &h.1)).to_bytes(),
            },
            encode_history(&p),
        )
    }
}

fn key(b: u8) -> Entry {
    let mut k = [b; 33];
    k[0] = 0x05;
    Entry::Identity(k)
}

#[tokio::test]
async fn lookups_and_histories_verify_and_show_every_change() {
    let s = Server::new().await;
    s.publish(&[("alice", key(1)), ("bob", key(2))]).await;
    s.publish(&[("carol", key(3))]).await;

    let (head, proof) = s.lookup("alice").await;
    let v = verify_lookup(&s.keys, &head, "alice", &proof).unwrap();
    assert_eq!((v.version, v.epoch, v.entry), (1, 1, key(1)));
    assert_eq!(head.epoch, 2);

    // Alice recovers her account with a new key, then deletes it.
    s.publish(&[("alice", key(9))]).await;
    s.publish(&[("alice", Entry::Deleted)]).await;
    let (head, proof) = s.lookup("alice").await;
    assert_eq!(verify_lookup(&s.keys, &head, "alice", &proof).unwrap().entry, Entry::Deleted);

    let (head, proof) = s.history("alice").await;
    let h = verify_history(&s.keys, &head, "alice", &proof).unwrap();
    let seen: Vec<_> = h.iter().map(|v| (v.version, v.epoch, v.entry.clone())).collect();
    assert_eq!(seen, vec![(3, 4, Entry::Deleted), (2, 3, key(9)), (1, 1, key(1))]);
}

#[tokio::test]
async fn a_lying_server_is_caught() {
    let s = Server::new().await;
    s.publish(&[("alice", key(1)), ("bob", key(2))]).await;
    let (head, proof) = s.lookup("alice").await;

    // Bob's proof passed off as Alice's.
    let (_, bobs) = s.lookup("bob").await;
    assert!(matches!(verify_lookup(&s.keys, &head, "alice", &bobs), Err(Error::Invalid(_))));
    // A head with another root, or re-signed by someone else.
    let mut forged = head.clone();
    forged.root[0] ^= 1;
    assert_eq!(verify_lookup(&s.keys, &forged, "alice", &proof), Err(Error::BadHead));
    let other = SigningKey::generate(&mut rand::rngs::OsRng);
    forged.signature = other.sign(&head_message(forged.epoch, &forged.root)).to_bytes();
    assert_eq!(verify_lookup(&s.keys, &forged, "alice", &proof), Err(Error::BadHead));
    // A correctly signed head for a different tree (a split view) doesn't fit the proof.
    let s2 = Server {
        dir: Server::new().await.dir,
        signer: s.signer.clone(),
        keys: s.keys.clone(),
    };
    s2.publish(&[("alice", key(7))]).await;
    let head2 = s2.head().await;
    assert!(verify_lookup(&s.keys, &head2, "alice", &proof).is_err());
    // The wrong VRF key.
    let wrong = Keys {
        signing: s.keys.signing,
        vrf: Server::new().await.keys.vrf,
    };
    assert!(verify_lookup(&wrong, &head, "alice", &proof).is_err());
    // Garbage and flipped bytes.
    assert_eq!(verify_lookup(&s.keys, &head, "alice", b"\xff\x00junk"), Err(Error::BadProof));
    // No change to the proof changes what it proves. (A few bytes are slack: fields that
    // verification recomputes, such as a sibling's direction, so proofs aren't unique
    // byte strings. Nothing compares them as bytes.)
    let truth = verify_lookup(&s.keys, &head, "alice", &proof).unwrap();
    let mut failed = 0;
    for i in 0..proof.len() {
        for bit in [0x01, 0x40, 0x80] {
            let mut p = proof.clone();
            p[i] ^= bit;
            match verify_lookup(&s.keys, &head, "alice", &p) {
                Ok(v) => assert_eq!(v, truth, "byte {i} bit {bit:#x} changed the result"),
                Err(_) => failed += 1,
            }
        }
    }
    assert!(
        failed > proof.len() * 3 * 9 / 10,
        "only {failed} of {} changes were refused",
        proof.len() * 3
    );
    // Someone who was never published.
    assert!(s.dir.lookup(label("mallory")).await.is_err());
}

#[tokio::test]
async fn mls_device_keys_are_logged_per_account_and_bound_to_their_label() {
    let s = Server::new().await;
    let mls = mls_label("alice");
    s.publish(&[("alice", key(1)), (&mls, Entry::MlsDevices(vec![[2; 32]]))]).await;
    // A second device links; later the first is removed.
    s.publish(&[(&mls, Entry::MlsDevices(vec![[2; 32], [7; 32]]))]).await;
    s.publish(&[(&mls, Entry::MlsDevices(vec![[7; 32]]))]).await;

    let (head, proof) = s.lookup(&mls).await;
    assert_eq!(
        verify_lookup(&s.keys, &head, &mls, &proof).unwrap().entry,
        Entry::MlsDevices(vec![[7; 32]])
    );
    let (head, proof) = s.history(&mls).await;
    let sets: Vec<Entry> = verify_history(&s.keys, &head, &mls, &proof)
        .unwrap()
        .into_iter()
        .map(|v| v.entry)
        .collect();
    assert_eq!(
        sets,
        vec![
            Entry::MlsDevices(vec![[7; 32]]),
            Entry::MlsDevices(vec![[2; 32], [7; 32]]),
            Entry::MlsDevices(vec![[2; 32]])
        ]
    );
    // The identity entry is untouched by device changes.
    let (head, proof) = s.lookup("alice").await;
    assert_eq!(verify_lookup(&s.keys, &head, "alice", &proof).unwrap().entry, key(1));

    // A server that puts device keys under a username, or an identity key under mls:,
    // is refused: each label holds only its own kind (and tombstones).
    s.publish(&[("bob", Entry::MlsDevices(vec![[3; 32]])), ("mls:carol", key(4))]).await;
    let (head, proof) = s.lookup("bob").await;
    assert_eq!(verify_lookup(&s.keys, &head, "bob", &proof), Err(Error::BadValue));
    let (head, proof) = s.lookup("mls:carol").await;
    assert_eq!(verify_lookup(&s.keys, &head, "mls:carol", &proof), Err(Error::BadValue));
    s.publish(&[(&mls, Entry::Deleted)]).await;
    let (head, proof) = s.lookup(&mls).await;
    assert_eq!(verify_lookup(&s.keys, &head, &mls, &proof).unwrap().entry, Entry::Deleted);
}

#[test]
fn device_key_sets_have_one_encoding() {
    // Encoding sorts and drops repeats; decoding accepts only that form.
    let e = Entry::MlsDevices(vec![[9; 32], [1; 32], [9; 32]]);
    assert_eq!(Entry::decode(&e.encode()), Some(Entry::MlsDevices(vec![[1; 32], [9; 32]])));
    assert_eq!(Entry::decode(&Entry::MlsDevices(vec![]).encode()), Some(Entry::MlsDevices(vec![])));
    let mut unsorted = b"SKY-KT1\x02\x02".to_vec();
    unsorted.extend_from_slice(&[9; 32]);
    unsorted.extend_from_slice(&[1; 32]);
    assert_eq!(Entry::decode(&unsorted), None);
    let mut short = b"SKY-KT1\x02\x02".to_vec();
    short.extend_from_slice(&[1; 32]);
    assert_eq!(Entry::decode(&short), None);
    let mut too_many = b"SKY-KT1\x02".to_vec();
    too_many.push(MAX_MLS_DEVICES as u8 + 1);
    for i in 0..=MAX_MLS_DEVICES {
        too_many.extend_from_slice(&[i as u8; 32]);
    }
    assert_eq!(Entry::decode(&too_many), None);
}

#[test]
fn entries_round_trip_and_reject_anything_else() {
    for e in [key(4), Entry::Deleted] {
        assert_eq!(Entry::decode(&e.encode()), Some(e));
    }
    let mut bad = key(4).encode();
    bad[8] = 0x04; // not a libsignal key type
    assert_eq!(Entry::decode(&bad), None);
    assert_eq!(Entry::decode(b"SKY-KT1\x01\x00"), None);
    assert_eq!(Entry::decode(b"SKY-KT2\x01"), None);
    assert_eq!(Entry::decode(b""), None);
}

/// Writes seed inputs for `fuzz/fuzz_targets/verify.rs` from a real directory:
/// `cargo test --test verify write_fuzz_seeds -- --ignored`. Layout: mode (0 lookup,
/// 1 history), VRF public key (32), epoch (8, big-endian), root (32), username length,
/// username, proof. The fuzz target signs the head itself.
#[tokio::test]
#[ignore]
async fn write_fuzz_seeds() {
    let s = Server::new().await;
    s.publish(&[("alice", key(1)), ("bob", key(2))]).await;
    s.publish(&[("alice", key(9)), ("carol", key(3))]).await;
    s.publish(&[("alice", Entry::Deleted)]).await;
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("fuzz/seeds/verify");
    std::fs::create_dir_all(&dir).unwrap();
    for (mode, user) in [(0u8, "alice"), (0, "bob"), (1, "alice"), (1, "carol")] {
        let (head, proof) = if mode == 0 { s.lookup(user).await } else { s.history(user).await };
        let mut seed = vec![mode];
        seed.extend(s.keys.vrf);
        seed.extend(head.epoch.to_be_bytes());
        seed.extend(head.root);
        seed.push(user.len() as u8);
        seed.extend(user.as_bytes());
        seed.extend(&proof);
        std::fs::write(dir.join(format!("{}-{user}.bin", ["lookup", "history"][mode as usize])), seed).unwrap();
    }
}
