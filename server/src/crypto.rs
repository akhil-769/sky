//! Thin wrappers over audited crates. Nothing here implements a primitive:
//! Ed25519 is ed25519-dalek, hashing is sha2, MACs are hmac, password hashing is
//! argon2, randomness is the OS CSPRNG via rand_core/getrandom.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signature, VerifyingKey};
use hmac::{Hmac, Mac};
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};

pub const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    OsRng.fill_bytes(&mut b);
    b
}

pub fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

/// HMAC-SHA256 under the server secret. Used for low-entropy codes (pairing codes),
/// so a database dump alone is not enough to brute-force them offline.
pub fn hmac(key: &[u8; 32], parts: &[&[u8]]) -> [u8; 32] {
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("hmac accepts any key length");
    for p in parts {
        m.update(p);
    }
    m.finalize().into_bytes().into()
}

pub fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn unb64(s: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(s).ok()
}

pub fn unb64_fixed<const N: usize>(s: &str) -> Option<[u8; N]> {
    unb64(s)?.try_into().ok()
}

pub fn crockford(bytes: &[u8], len: usize) -> String {
    let mut out = String::new();
    let (mut buf, mut bits) = (0u32, 0u32);
    for &b in bytes {
        buf = (buf << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            out.push(CROCKFORD[((buf >> (bits - 5)) & 31) as usize] as char);
            bits -= 5;
        }
        buf &= (1 << bits) - 1;
    }
    if bits > 0 {
        out.push(CROCKFORD[((buf << (5 - bits)) & 31) as usize] as char);
    }
    out.truncate(len);
    out
}

/// Normalise a user-typed Crockford code: uppercase, drop separators, map confusables.
pub fn normalize_crockford(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c.to_ascii_uppercase() {
            'I' | 'L' => '1',
            'O' => '0',
            c => c,
        })
        .collect()
}

/// SKY ID: a short, human-comparable fingerprint of the account's first device key.
/// SKY-XXXX-XXXX-XXXX = 60 bits of SHA-256("SKY-ID-v1" || pubkey).
/// The client computes the same value (src/features/identity/skyId.ts).
pub fn sky_id(public_key: &[u8; 32]) -> String {
    let d = sha256(&[b"SKY-ID-v1", public_key]);
    let c = crockford(&d, 12);
    format!("SKY-{}-{}-{}", &c[0..4], &c[4..8], &c[8..12])
}

pub fn verify_ed25519(public_key: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
    let Ok(key) = VerifyingKey::from_bytes(public_key) else {
        return false;
    };
    // verify_strict rejects small-order keys and malleable signatures.
    key.verify_strict(message, &Signature::from_bytes(signature))
        .is_ok()
}

/// Server-side Argon2id over the client's Registration Lock verifier.
/// The client already stretched the PIN with Argon2id; this second hash means a
/// leaked table does not hand out verifiers that can be replayed directly.
pub fn argon2_hash(secret: &[u8]) -> Result<String, String> {
    use argon2::password_hash::{PasswordHasher, SaltString};
    let salt = SaltString::generate(&mut OsRng);
    argon2::Argon2::default()
        .hash_password(secret, &salt)
        .map(|h| h.to_string())
        .map_err(|e| e.to_string())
}

pub fn argon2_verify(secret: &[u8], phc: &str) -> bool {
    use argon2::password_hash::{PasswordHash, PasswordVerifier};
    let Ok(parsed) = PasswordHash::new(phc) else {
        return false;
    };
    argon2::Argon2::default()
        .verify_password(secret, &parsed)
        .is_ok()
}

pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    use subtle::ConstantTimeEq;
    a.len() == b.len() && bool::from(a.ct_eq(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crockford_matches_client_vectors() {
        // Same vectors as __tests__/domain.test.ts.
        assert_eq!(crockford(&[0xff], 2), "ZW");
        assert_eq!(crockford(&[0, 0, 0, 0, 0], 8), "00000000");
        assert_eq!(crockford(&[0xff; 5], 8), "ZZZZZZZZ");
    }

    #[test]
    fn sky_id_is_stable_and_well_formed() {
        let id = sky_id(&[7u8; 32]);
        assert_eq!(id, sky_id(&[7u8; 32]));
        assert_ne!(id, sky_id(&[8u8; 32]));
        assert_eq!(id.len(), 18);
        // Shared vector with __tests__/identity.test.ts (computed independently in Python).
        assert_eq!(id, "SKY-S5G0-R061-ZC1Y");
        assert!(id.starts_with("SKY-"));
    }

    #[test]
    fn normalizes_confusables() {
        assert_eq!(
            normalize_crockford("ab1l-oO i"),
            "AB1100 1".replace(' ', "")
        );
    }

    #[test]
    fn argon2_round_trip() {
        let h = argon2_hash(b"verifier").unwrap();
        assert!(h.starts_with("$argon2id$"));
        assert!(argon2_verify(b"verifier", &h));
        assert!(!argon2_verify(b"other", &h));
    }
}
