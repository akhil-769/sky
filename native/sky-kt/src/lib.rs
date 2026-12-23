//! SKY key transparency: what the log says and how a phone checks it (ADR-024).
//!
//! The directory is Meta's Auditable Key Directory (AKD), with WhatsApp's production
//! configuration. This crate adds no cryptography of its own. It only fixes:
//! - the labels and values: under the username, the account's Signal identity key; under
//!   `mls:<username>`, the MLS signature keys of its devices (Phase 12, ADR-030); a
//!   tombstone under both once the account is deleted;
//! - the signed epoch head: the server signs `(epoch, root hash)` with its Ed25519
//!   key, so a phone that is shown two different roots for one epoch holds proof;
//! - the wire encoding of proofs (AKD's own protobuf messages);
//! - verification, which runs on the phone, through `akd_core`.

use akd_core::configuration::Configuration;
use akd_core::proto::specs::types as pb;
use akd_core::verify::history::{HistoryParams, HistoryVerificationParams};
use akd_core::{AkdLabel, AkdValue, HistoryProof, LookupProof};
use protobuf::Message;

pub use akd_core::configuration::WhatsAppV1Configuration as Config;
pub use akd_core::{AkdLabel as Label, AkdValue as Value};

/// Prefix of every value SKY puts in the directory.
const TAG: &[u8] = b"SKY-KT1";
const IDENTITY: u8 = 0;
const DELETED: u8 = 1;
const MLS_DEVICES: u8 = 2;
/// Most MLS device keys one entry may hold (accounts have up to 5 devices).
pub const MAX_MLS_DEVICES: usize = 16;
/// Prefix of the label holding an account's MLS device keys. Usernames can't contain
/// ':', so these labels never collide with a username.
pub const MLS_PREFIX: &str = "mls:";
/// libsignal identity keys: a type byte (0x05) and 32 bytes.
pub const IDENTITY_LEN: usize = 33;
/// Largest proof the phone will try to parse.
pub const MAX_PROOF: usize = 1 << 20;

/// What the log holds for a username.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Entry {
    /// The account's Signal identity key.
    Identity([u8; IDENTITY_LEN]),
    /// The account was deleted.
    Deleted,
    /// The MLS signature keys (Ed25519) of the account's current devices, sorted
    /// ascending with no repeats (one canonical encoding per set).
    MlsDevices(Vec<[u8; 32]>),
}

impl Entry {
    pub fn encode(&self) -> Vec<u8> {
        let mut v = TAG.to_vec();
        match self {
            Entry::Identity(k) => {
                v.push(IDENTITY);
                v.extend_from_slice(k);
            }
            Entry::Deleted => v.push(DELETED),
            Entry::MlsDevices(keys) => {
                let mut keys = keys.clone();
                keys.sort_unstable();
                keys.dedup();
                v.push(MLS_DEVICES);
                v.push(keys.len().min(MAX_MLS_DEVICES) as u8);
                for k in keys.iter().take(MAX_MLS_DEVICES) {
                    v.extend_from_slice(k);
                }
            }
        }
        v
    }

    pub fn decode(raw: &[u8]) -> Option<Entry> {
        let rest = raw.strip_prefix(TAG)?;
        match rest.split_first()? {
            (&IDENTITY, k) if k.len() == IDENTITY_LEN && k[0] == 0x05 => Some(Entry::Identity(k.try_into().ok()?)),
            (&DELETED, []) => Some(Entry::Deleted),
            (&MLS_DEVICES, rest) => {
                let (&n, keys) = rest.split_first()?;
                let n = usize::from(n);
                if n > MAX_MLS_DEVICES || keys.len() != n * 32 {
                    return None;
                }
                let (chunks, rest) = keys.as_chunks::<32>();
                if !rest.is_empty() {
                    return None;
                }
                let keys: Vec<[u8; 32]> = chunks.to_vec();
                // Only the canonical form: strictly ascending.
                keys.windows(2).all(|w| w[0] < w[1]).then_some(Entry::MlsDevices(keys))
            }
            _ => None,
        }
    }
}

/// The directory label for a username (usernames never change in SKY), or for
/// `mls:<username>`.
pub fn label(username: &str) -> AkdLabel {
    AkdLabel::from(username)
}

/// The label holding `username`'s MLS device keys.
pub fn mls_label(username: &str) -> String {
    format!("{MLS_PREFIX}{username}")
}

/// Which entries a label may hold: identity keys under a username, device keys under
/// `mls:`, tombstones under both. Anything else is refused as `bad_value`.
fn fits(label: &str, e: &Entry) -> bool {
    match e {
        Entry::Deleted => true,
        Entry::Identity(_) => !label.starts_with(MLS_PREFIX),
        Entry::MlsDevices(_) => label.starts_with(MLS_PREFIX),
    }
}

/// The bytes the server signs for an epoch head.
pub fn head_message(epoch: u64, root: &[u8; 32]) -> Vec<u8> {
    let mut m = b"SKY-KT-v1|head|".to_vec();
    m.extend_from_slice(&epoch.to_be_bytes());
    m.extend_from_slice(root);
    m
}

/// A signed epoch head as served.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Head {
    pub epoch: u64,
    pub root: [u8; 32],
    pub signature: [u8; 64],
}

impl Head {
    /// Checks the server's signature (strict Ed25519 verification).
    pub fn verify(&self, signing_key: &[u8; 32]) -> Result<(), Error> {
        let key = ed25519_dalek::VerifyingKey::from_bytes(signing_key).map_err(|_| Error::BadKey)?;
        let sig = ed25519_dalek::Signature::from_bytes(&self.signature);
        key.verify_strict(&head_message(self.epoch, &self.root), &sig)
            .map_err(|_| Error::BadHead)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// A pinned key is malformed.
    BadKey,
    /// The head's signature doesn't verify.
    BadHead,
    /// The proof doesn't parse.
    BadProof,
    /// The proof doesn't verify against the head.
    Invalid(String),
    /// The proof verifies but the value isn't a SKY entry.
    BadValue,
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Error::BadKey => "bad_key",
            Error::BadHead => "bad_head",
            Error::BadProof => "bad_proof",
            Error::Invalid(_) => "invalid_proof",
            Error::BadValue => "bad_value",
        }
    }
}

/// One verified version of a username's entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    pub version: u64,
    /// The epoch this version was published in.
    pub epoch: u64,
    pub entry: Entry,
}

fn entry(label: &str, v: &AkdValue) -> Result<Entry, Error> {
    Entry::decode(&v.0).filter(|e| fits(label, e)).ok_or(Error::BadValue)
}

pub fn encode_lookup(p: &LookupProof) -> Vec<u8> {
    pb::LookupProof::from(p).write_to_bytes().unwrap_or_default()
}

pub fn encode_history(p: &HistoryProof) -> Vec<u8> {
    pb::HistoryProof::from(p).write_to_bytes().unwrap_or_default()
}

fn decode_lookup(raw: &[u8]) -> Result<LookupProof, Error> {
    if raw.len() > MAX_PROOF {
        return Err(Error::BadProof);
    }
    let p = pb::LookupProof::parse_from_bytes(raw).map_err(|_| Error::BadProof)?;
    LookupProof::try_from(&p).map_err(|_| Error::BadProof)
}

fn decode_history(raw: &[u8]) -> Result<HistoryProof, Error> {
    if raw.len() > MAX_PROOF {
        return Err(Error::BadProof);
    }
    let p = pb::HistoryProof::parse_from_bytes(raw).map_err(|_| Error::BadProof)?;
    HistoryProof::try_from(&p).map_err(|_| Error::BadProof)
}

/// Pinned keys: the server's head-signing key and its VRF public key.
#[derive(Debug, Clone)]
pub struct Keys {
    pub signing: [u8; 32],
    pub vrf: [u8; 32],
}

/// Verifies the latest entry for `username` against a signed head.
pub fn verify_lookup(keys: &Keys, head: &Head, username: &str, proof: &[u8]) -> Result<Version, Error> {
    head.verify(&keys.signing)?;
    let proof = decode_lookup(proof)?;
    let r = akd_core::verify::lookup_verify::<Config>(&keys.vrf, head.root, head.epoch, label(username), proof)
        .map_err(|e| Error::Invalid(format!("{e:?}")))?;
    Ok(Version {
        version: r.version,
        epoch: r.epoch,
        entry: entry(username, &r.value)?,
    })
}

/// Verifies every version ever published for `username`, newest first.
pub fn verify_history(keys: &Keys, head: &Head, username: &str, proof: &[u8]) -> Result<Vec<Version>, Error> {
    head.verify(&keys.signing)?;
    let proof = decode_history(proof)?;
    let params = HistoryVerificationParams::Default {
        history_params: HistoryParams::Complete,
    };
    let rs = akd_core::verify::key_history_verify::<Config>(&keys.vrf, head.root, head.epoch, label(username), proof, params)
        .map_err(|e| Error::Invalid(format!("{e:?}")))?;
    rs.iter()
        .map(|r| {
            Ok(Version {
                version: r.version,
                epoch: r.epoch,
                entry: entry(username, &r.value)?,
            })
        })
        .collect()
}

/// The empty tree's root, for checks that epoch 0 is untouched.
pub fn empty_root() -> [u8; 32] {
    <Config as Configuration>::empty_root_value().0
}
