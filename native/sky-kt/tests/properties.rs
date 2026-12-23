//! Property tests: the verifier reads proofs and heads from an untrusted server, so
//! arbitrary bytes must be refused with an error, never a panic or a success.

use ed25519_dalek::{Signer, SigningKey};
use proptest::prelude::*;
use sky_kt::{Entry, Head, Keys, head_message, verify_history, verify_lookup};

fn signed_head(sk: &SigningKey, epoch: u64, root: [u8; 32]) -> Head {
    Head {
        epoch,
        root,
        signature: sk.sign(&head_message(epoch, &root)).to_bytes(),
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    #[test]
    fn entries_decode_or_refuse(raw in proptest::collection::vec(any::<u8>(), 0..140)) {
        if let Some(e) = Entry::decode(&raw) {
            // Anything accepted is canonical: it encodes back to the same bytes.
            prop_assert_eq!(e.encode(), raw);
        }
    }

    #[test]
    fn identity_entries_round_trip(v in proptest::collection::vec(any::<u8>(), 33)) {
        let mut key: [u8; 33] = v.try_into().unwrap();
        key[0] = 0x05; // Signal's key type byte; decode refuses anything else

        prop_assert_eq!(Entry::decode(&Entry::Identity(key).encode()), Some(Entry::Identity(key)));
    }

    #[test]
    fn garbage_proofs_under_a_genuine_head_are_refused(
        epoch in 1u64..1_000_000,
        root in proptest::array::uniform32(any::<u8>()),
        vrf in proptest::array::uniform32(any::<u8>()),
        name in "[a-z][a-z0-9._]{2,19}",
        proof in proptest::collection::vec(any::<u8>(), 0..2048),
    ) {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let keys = Keys { signing: sk.verifying_key().to_bytes(), vrf };
        let head = signed_head(&sk, epoch, root);
        prop_assert!(verify_lookup(&keys, &head, &name, &proof).is_err());
        prop_assert!(verify_history(&keys, &head, &name, &proof).is_err());
    }

    #[test]
    fn heads_signed_by_anyone_else_are_refused(
        epoch in any::<u64>(),
        root in proptest::array::uniform32(any::<u8>()),
        seed in proptest::array::uniform32(any::<u8>()),
    ) {
        let ours = SigningKey::from_bytes(&[7u8; 32]);
        let theirs = SigningKey::from_bytes(&seed);
        prop_assume!(theirs.verifying_key() != ours.verifying_key());
        let head = signed_head(&theirs, epoch, root);
        prop_assert!(head.verify(&ours.verifying_key().to_bytes()).is_err());
        prop_assert!(signed_head(&ours, epoch, root).verify(&ours.verifying_key().to_bytes()).is_ok());
    }
}
