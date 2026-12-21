//! Sealed sender (ADR-018): short-lived sender certificates.
//!
//! A sealed message hides its sender from the relay. Inside it, the recipient
//! finds a sender certificate: "username X, device N, identity key K, valid
//! until T", signed by this server's certificate key, whose own certificate is
//! signed by an offline trust root that the app pins. All of it is Signal's
//! code (libsignal-protocol); this file only loads keys and issues certificates.
//!
//! Keys (see `sky-server sealed-keys`):
//!   SKY_SEALED_SENDER_KEY   the server certificate's private key, base64
//!   SKY_SEALED_SENDER_CERT  the server certificate (signed by the trust root), base64
//! The trust root's private key is printed once and never given to the server.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use libsignal_protocol::{
    DeviceId, KeyPair, PrivateKey, PublicKey, SenderCertificate, ServerCertificate, Timestamp,
};

/// How long a sender certificate is valid. Clients fetch a new one well before.
pub const CERT_TTL_MS: u64 = 24 * 3600 * 1000;

pub struct Issuer {
    key: PrivateKey,
    cert: ServerCertificate,
    trust_root: Vec<u8>,
}

#[derive(Debug, thiserror::Error)]
pub enum SealedError {
    #[error("sealed sender keys are malformed")]
    Malformed,
    #[error("sealed sender key does not match its certificate")]
    Mismatch,
}

impl Issuer {
    /// Load the server key and certificate. The certificate names the trust
    /// root's signature, not the root key itself, so the root public key is
    /// passed too and the certificate is checked against it.
    pub fn from_parts(
        key_b64: &str,
        cert_b64: &str,
        trust_root_b64: &str,
    ) -> Result<Self, SealedError> {
        let dec = |s: &str| {
            STANDARD
                .decode(s.trim())
                .map_err(|_| SealedError::Malformed)
        };
        let key = PrivateKey::deserialize(&dec(key_b64)?).map_err(|_| SealedError::Malformed)?;
        let cert =
            ServerCertificate::deserialize(&dec(cert_b64)?).map_err(|_| SealedError::Malformed)?;
        let root =
            PublicKey::deserialize(&dec(trust_root_b64)?).map_err(|_| SealedError::Malformed)?;
        if !cert.validate(&root).map_err(|_| SealedError::Malformed)? {
            return Err(SealedError::Mismatch);
        }
        let public = key.public_key().map_err(|_| SealedError::Malformed)?;
        if cert.public_key().map_err(|_| SealedError::Malformed)? != public {
            return Err(SealedError::Mismatch);
        }
        Ok(Issuer {
            key,
            cert,
            trust_root: root.serialize().to_vec(),
        })
    }

    /// A throwaway root, for development and tests only: certificates from it
    /// are trusted only by an app built with this run's trust root.
    pub fn ephemeral() -> Self {
        let k = generate();
        Issuer::from_parts(&k.server_key, &k.server_cert, &k.trust_root)
            .expect("fresh keys are valid")
    }

    /// The trust root's public key (33 bytes), for EXPO_PUBLIC_SKY_TRUST_ROOT.
    pub fn trust_root(&self) -> &[u8] {
        &self.trust_root
    }

    /// Issue a certificate naming `username`'s Signal device `device`, with the
    /// account's identity key, valid from now for CERT_TTL_MS.
    pub fn issue(
        &self,
        username: &str,
        device: i32,
        identity_key: &[u8],
        now_ms: u64,
    ) -> Option<(Vec<u8>, u64)> {
        let key = PublicKey::deserialize(identity_key).ok()?;
        let device = DeviceId::try_from(device).ok()?;
        let expires = now_ms + CERT_TTL_MS;
        let c = SenderCertificate::new(
            username.to_owned(),
            None,
            key,
            device,
            Timestamp::from_epoch_millis(expires),
            self.cert.clone(),
            &self.key,
            &mut rand::rng(),
        )
        .ok()?;
        Some((c.serialized().ok()?.to_vec(), expires))
    }
}

/// Fresh keys, all base64 (standard).
pub struct Generated {
    pub trust_root_private: String,
    pub trust_root: String,
    pub server_key: String,
    pub server_cert: String,
}

pub fn generate() -> Generated {
    let mut rng = rand::rng();
    let root = KeyPair::generate(&mut rng);
    let server = KeyPair::generate(&mut rng);
    let cert = ServerCertificate::new(1, server.public_key, &root.private_key, &mut rng)
        .expect("certificate");
    Generated {
        trust_root_private: STANDARD.encode(root.private_key.serialize()),
        trust_root: STANDARD.encode(root.public_key.serialize()),
        server_key: STANDARD.encode(server.private_key.serialize()),
        server_cert: STANDARD.encode(cert.serialized().expect("serialized")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issues_certificates_that_validate_against_the_root() {
        let i = Issuer::ephemeral();
        let id = KeyPair::generate(&mut rand::rng());
        let (bytes, exp) = i
            .issue("mira.k", 2, &id.public_key.serialize(), 1_000)
            .unwrap();
        let c = SenderCertificate::deserialize(&bytes).unwrap();
        let root = PublicKey::deserialize(i.trust_root()).unwrap();
        assert!(
            c.validate(&root, Timestamp::from_epoch_millis(exp - 1))
                .unwrap()
        );
        assert!(
            !c.validate(&root, Timestamp::from_epoch_millis(exp + 1))
                .unwrap()
        );
        assert_eq!(c.sender_uuid().unwrap(), "mira.k");
        assert_eq!(u32::from(c.sender_device_id().unwrap()), 2);
        let other = KeyPair::generate(&mut rand::rng()).public_key;
        assert!(
            !c.validate(&other, Timestamp::from_epoch_millis(exp - 1))
                .unwrap()
        );
    }

    #[test]
    fn refuses_a_server_cert_from_another_root_or_key() {
        let a = generate();
        let b = generate();
        assert!(Issuer::from_parts(&a.server_key, &a.server_cert, &a.trust_root).is_ok());
        assert!(matches!(
            Issuer::from_parts(&a.server_key, &a.server_cert, &b.trust_root),
            Err(SealedError::Mismatch)
        ));
        assert!(matches!(
            Issuer::from_parts(&b.server_key, &a.server_cert, &a.trust_root),
            Err(SealedError::Mismatch)
        ));
        assert!(matches!(
            Issuer::from_parts("x", &a.server_cert, &a.trust_root),
            Err(SealedError::Malformed)
        ));
    }
}
