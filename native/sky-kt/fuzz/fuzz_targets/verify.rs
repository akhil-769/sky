//! Key transparency proofs from a hostile server: verification returns an error or a
//! result, never a panic, whatever the proof, keys or username. The target signs the
//! head itself so mutated proofs get past the signature check (seeds: tests/verify.rs).
#![no_main]
use ed25519_dalek::{Signer, SigningKey};
use libfuzzer_sys::fuzz_target;
use sky_kt::{Entry, Head, Keys, head_message, verify_history, verify_lookup};

fuzz_target!(|data: &[u8]| {
    let _ = Entry::decode(data);
    if data.len() < 1 + 32 + 8 + 32 + 1 {
        return;
    }
    let (mode, rest) = (data[0], &data[1..]);
    let vrf: [u8; 32] = rest[..32].try_into().unwrap();
    let epoch = u64::from_be_bytes(rest[32..40].try_into().unwrap());
    let root: [u8; 32] = rest[40..72].try_into().unwrap();
    let ulen = usize::from(rest[72]);
    let rest = &rest[73..];
    if rest.len() < ulen {
        return;
    }
    let Ok(user) = std::str::from_utf8(&rest[..ulen]) else { return };
    let proof = &rest[ulen..];
    let signer = SigningKey::from_bytes(&[7u8; 32]);
    let head = Head {
        epoch,
        root,
        signature: signer.sign(&head_message(epoch, &root)).to_bytes(),
    };
    let keys = Keys {
        signing: signer.verifying_key().to_bytes(),
        vrf,
    };
    if mode & 1 == 0 {
        let _ = verify_lookup(&keys, &head, user, proof);
    } else {
        let _ = verify_history(&keys, &head, user, proof);
    }
});
