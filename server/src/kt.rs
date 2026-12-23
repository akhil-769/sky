//! Key transparency (ADR-024): an Auditable Key Directory (Meta's AKD) over Postgres.
//!
//! - Labels: the username, and `mls:<username>` for its MLS device keys (ADR-030).
//!   Value: `sky_kt::Entry`, the account's Signal identity key, its device keys, or a
//!   tombstone. Queued in `kt_pending` by the request that changes it, in its own
//!   transaction; published in batches by `publish_pending` (one epoch per batch).
//! - Each epoch's root hash is signed (Ed25519, `sky_kt::head_message`) and kept in
//!   `kt_heads`. Phones pin the signing key and the VRF public key.
//! - Storage: AKD's `Database` trait, implemented here over `kt_store` / `kt_values`,
//!   with no cache, so every server instance reads the same tree. Only one instance
//!   publishes at a time (a Postgres advisory lock).
//!
//! The directory holds nothing secret; the VRF private key (which hides labels in
//! proofs) and the head-signing key come from the environment and are never logged.

use std::collections::HashMap;
use std::sync::Arc;

#[cfg(test)]
use akd::Azks;
use akd::ecvrf::{VRFKeyStorage, VrfError};
use akd::errors::StorageError;
use akd::storage::types::{
    DbRecord, KeyData, StorageType, ValueState, ValueStateKey, ValueStateRetrievalFlag,
};
use akd::storage::{Database, DbSetState, Storable, StorageManager};
#[cfg(test)]
use akd::tree_node::TreeNodeWithPreviousValue;
use akd::tree_node::{TreeNode, TreeNodeType};
use akd::{AkdLabel, AkdValue, AzksParallelismConfig, HistoryParams, NodeLabel};
use ed25519_dalek::{Signer, SigningKey};
use sqlx::PgPool;

use crate::crypto::{b64, random_bytes};
use crate::db::{self, Tx};

pub use sky_kt::{Config, Entry};

type Dir = akd::Directory<Config, PgDb, Vrf>;

/// Advisory-lock key for publishing ("SKY-KT" in ASCII).
pub const PUBLISH_LOCK: i64 = 0x534b_592d_4b54;
/// Most changes published in one epoch.
const MAX_BATCH: i64 = 5_000;

// ------------------------------------------------------------------ keys

/// The two secrets of the directory.
#[derive(Clone)]
pub struct KtKeys {
    signing: SigningKey,
    vrf: [u8; 32],
}

impl KtKeys {
    pub fn from_env_values(signing: &str, vrf: &str) -> Result<KtKeys, String> {
        let s: [u8; 32] = crate::crypto::unb64_fixed(signing.trim())
            .ok_or("SKY_KT_SIGNING_KEY must be 32 bytes, base64url")?;
        let v: [u8; 32] = crate::crypto::unb64_fixed(vrf.trim())
            .ok_or("SKY_KT_VRF_KEY must be 32 bytes, base64url")?;
        Ok(KtKeys {
            signing: SigningKey::from_bytes(&s),
            vrf: v,
        })
    }

    /// From SKY_KT_SIGNING_KEY and SKY_KT_VRF_KEY.
    pub fn from_env() -> Result<KtKeys, String> {
        let s = std::env::var("SKY_KT_SIGNING_KEY").map_err(|_| "SKY_KT_SIGNING_KEY is not set")?;
        let v = std::env::var("SKY_KT_VRF_KEY").map_err(|_| "SKY_KT_VRF_KEY is not set")?;
        Self::from_env_values(&s, &v)
    }

    /// The public halves (base64url), for the app build.
    pub fn public_parts(&self) -> (String, String) {
        let vrf = akd::ecvrf::VRFPrivateKey::try_from(&self.vrf[..])
            .map(|k| akd::ecvrf::VRFPublicKey::from(&k).to_bytes());
        (
            b64(&self.signing.verifying_key().to_bytes()),
            vrf.map(|v| b64(&v)).unwrap_or_default(),
        )
    }

    /// Fixed, publicly known keys for development and tests, so every local server and
    /// test shares one consistent directory. Never for production: apps built with
    /// pinned keys refuse them, and anyone can sign heads with them.
    pub fn development() -> KtKeys {
        KtKeys {
            signing: SigningKey::from_bytes(&crate::crypto::sha256(&[
                b"SKY-KT development signing key (public, never production)",
            ])),
            vrf: crate::crypto::sha256(&[b"SKY-KT development VRF key (public, never production)"]),
        }
    }

    /// `sky-server kt-keys`: new keys, as environment lines.
    pub fn generate_env() -> (String, String) {
        (b64(&random_bytes::<32>()), b64(&random_bytes::<32>()))
    }
}

#[derive(Clone)]
struct Vrf([u8; 32]);

#[async_trait::async_trait]
impl VRFKeyStorage for Vrf {
    async fn retrieve(&self) -> Result<Vec<u8>, VrfError> {
        Ok(self.0.to_vec())
    }
}

// ------------------------------------------------------------------ the directory

/// A signed head as served.
#[derive(Debug, Clone)]
pub struct Head {
    pub epoch: u64,
    pub root: [u8; 32],
    pub signature: [u8; 64],
}

impl Head {
    pub fn as_kt(&self) -> sky_kt::Head {
        sky_kt::Head {
            epoch: self.epoch,
            root: self.root,
            signature: self.signature,
        }
    }

    pub fn json(&self) -> serde_json::Value {
        serde_json::json!({ "epoch": self.epoch, "root": b64(&self.root), "signature": b64(&self.signature) })
    }
}

pub struct Kt {
    dir: Dir,
    db: PgPool,
    signing: SigningKey,
    signing_pub: [u8; 32],
    vrf_pub: [u8; 32],
}

#[derive(Debug)]
pub enum KtError {
    NotFound,
    Busy,
    Other(String),
}

impl From<akd::errors::AkdError> for KtError {
    fn from(e: akd::errors::AkdError) -> Self {
        match e {
            akd::errors::AkdError::Storage(StorageError::NotFound(_)) => KtError::NotFound,
            other => KtError::Other(other.to_string()),
        }
    }
}

impl From<StorageError> for KtError {
    fn from(e: StorageError) -> Self {
        match e {
            StorageError::NotFound(_) => KtError::NotFound,
            other => KtError::Other(other.to_string()),
        }
    }
}

impl From<sqlx::Error> for KtError {
    fn from(e: sqlx::Error) -> Self {
        KtError::Other(e.to_string())
    }
}

impl Kt {
    pub async fn new(db: PgPool, keys: KtKeys) -> Result<Arc<Kt>, KtError> {
        let storage = StorageManager::new_no_cache(PgDb { pool: db.clone() });
        let dir = Dir::new(storage, Vrf(keys.vrf), AzksParallelismConfig::default()).await?;
        let vrf_pub = dir.get_public_key().await?.to_bytes();
        let signing_pub = keys.signing.verifying_key().to_bytes();
        check_keys(&db, &signing_pub, &vrf_pub).await?;
        backfill(&db).await?;
        let kt = Arc::new(Kt {
            dir,
            db,
            signing: keys.signing,
            signing_pub,
            vrf_pub,
        });
        // A head the last publisher didn't get to sign (it stopped in between).
        kt.sign_latest().await?;
        Ok(kt)
    }

    pub fn signing_public(&self) -> [u8; 32] {
        self.signing_pub
    }

    pub fn vrf_public(&self) -> [u8; 32] {
        self.vrf_pub
    }

    fn sign(&self, epoch: u64, root: [u8; 32]) -> Head {
        let signature = self
            .signing
            .sign(&sky_kt::head_message(epoch, &root))
            .to_bytes();
        Head {
            epoch,
            root,
            signature,
        }
    }

    /// Stores the head for the current epoch if it isn't stored yet, and returns it.
    /// Refuses to serve a root that differs from the one already signed for that epoch.
    async fn sign_latest(&self) -> Result<Head, KtError> {
        let h = self.dir.get_epoch_hash().await?;
        let head = self.sign(h.0, h.1);
        if head.epoch == 0 {
            return Ok(head);
        }
        let mut tx = db::begin_system(&self.db).await?;
        sqlx::query("INSERT INTO kt_heads (epoch, root, signature) VALUES ($1, $2, $3) ON CONFLICT (epoch) DO NOTHING")
            .bind(head.epoch as i64)
            .bind(&head.root[..])
            .bind(&head.signature[..])
            .execute(&mut *tx)
            .await?;
        let stored: Vec<u8> = sqlx::query_scalar("SELECT root FROM kt_heads WHERE epoch = $1")
            .bind(head.epoch as i64)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        if stored != head.root {
            tracing::error!(
                epoch = head.epoch,
                "key transparency root differs from the signed head"
            );
            return Err(KtError::Other("root mismatch".into()));
        }
        Ok(head)
    }

    /// Publishes everything queued, as one epoch. Returns the new epoch, or None if
    /// nothing was queued or another instance is publishing.
    pub async fn publish_pending(&self) -> Result<Option<u64>, KtError> {
        let mut lock = self.db.acquire().await?;
        let got: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
            .bind(PUBLISH_LOCK)
            .fetch_one(&mut *lock)
            .await?;
        if !got {
            return Ok(None);
        }
        let r = self.publish_locked().await;
        let _ = sqlx::query("SELECT pg_advisory_unlock($1)")
            .bind(PUBLISH_LOCK)
            .execute(&mut *lock)
            .await;
        r
    }

    async fn publish_locked(&self) -> Result<Option<u64>, KtError> {
        self.sign_latest().await?;
        let mut tx = db::begin_system(&self.db).await?;
        let queued: Vec<(Vec<u8>, Vec<u8>, time::OffsetDateTime)> = sqlx::query_as(
            "SELECT label, value, queued_at FROM kt_pending ORDER BY queued_at LIMIT $1",
        )
        .bind(MAX_BATCH)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        if queued.is_empty() {
            return Ok(None);
        }
        // Skip what the directory already says (e.g. a retry after a crash).
        let labels: Vec<AkdLabel> = queued.iter().map(|(l, _, _)| AkdLabel(l.clone())).collect();
        let current = PgDb {
            pool: self.db.clone(),
        }
        .get_user_state_versions(&labels, ValueStateRetrievalFlag::MaxEpoch)
        .await?;
        let updates: Vec<(AkdLabel, AkdValue)> = queued
            .iter()
            .filter(|(l, v, _)| {
                current
                    .get(&AkdLabel(l.clone()))
                    .is_none_or(|(_, cur)| cur.0 != *v)
            })
            .map(|(l, v, _)| (AkdLabel(l.clone()), AkdValue(v.clone())))
            .collect();
        let epoch = if updates.is_empty() {
            None
        } else {
            let h = self.dir.publish(updates).await?;
            let head = self.sign(h.0, h.1);
            let mut tx = db::begin_system(&self.db).await?;
            sqlx::query("INSERT INTO kt_heads (epoch, root, signature) VALUES ($1, $2, $3)")
                .bind(head.epoch as i64)
                .bind(&head.root[..])
                .bind(&head.signature[..])
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Some(head.epoch)
        };
        // Done with these, unless they changed again meanwhile.
        let mut tx = db::begin_system(&self.db).await?;
        for (l, v, at) in &queued {
            sqlx::query(
                "DELETE FROM kt_pending WHERE label = $1 AND value = $2 AND queued_at = $3",
            )
            .bind(l)
            .bind(v)
            .bind(at)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(epoch)
    }

    fn public_keys(&self) -> sky_kt::Keys {
        sky_kt::Keys {
            signing: self.signing_pub,
            vrf: self.vrf_pub,
        }
    }

    /// The latest entry for `username`, with its proof (AKD protobuf) and signed head.
    /// Every proof is verified here before it is served, and rebuilt if a publish by
    /// another instance changed the tree under it.
    pub async fn lookup(&self, username: &str) -> Result<(Head, Vec<u8>), KtError> {
        for _ in 0..5 {
            let (proof, h) = self.dir.lookup(sky_kt::label(username)).await?;
            let head = self.sign(h.0, h.1);
            let raw = sky_kt::encode_lookup(&proof);
            if sky_kt::verify_lookup(&self.public_keys(), &head.as_kt(), username, &raw).is_ok() {
                return Ok((head, raw));
            }
        }
        Err(KtError::Busy)
    }

    /// Every version ever published for `username`, with its proof and signed head.
    pub async fn history(&self, username: &str) -> Result<(Head, Vec<u8>), KtError> {
        for _ in 0..5 {
            let (proof, h) = self
                .dir
                .key_history(&sky_kt::label(username), HistoryParams::Complete)
                .await?;
            let head = self.sign(h.0, h.1);
            let raw = sky_kt::encode_history(&proof);
            if sky_kt::verify_history(&self.public_keys(), &head.as_kt(), username, &raw).is_ok() {
                return Ok((head, raw));
            }
        }
        Err(KtError::Busy)
    }

    /// Proof that the directory only grew from `start` to `end` (AKD protobuf).
    pub async fn audit(&self, start: u64, end: u64) -> Result<Vec<u8>, KtError> {
        use protobuf::Message;
        let p = self.dir.audit(start, end).await?;
        akd::proto::specs::types::AppendOnlyProof::from(&p)
            .write_to_bytes()
            .map_err(|e| KtError::Other(e.to_string()))
    }

    /// Whether a change for `username` is waiting for the next epoch.
    pub async fn is_pending(&self, username: &str) -> Result<bool, KtError> {
        let mut tx = db::begin_system(&self.db).await?;
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM kt_pending WHERE label = $1")
            .bind(username.as_bytes())
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(n > 0)
    }
}

/// Queues the stored identity key of every account that isn't in the log at all
/// (accounts from before key transparency, or after the tables were reset).
async fn backfill(db: &PgPool) -> Result<u64, KtError> {
    let mut tx = db::begin_system(db).await?;
    let n = sqlx::query(
        "INSERT INTO kt_pending (label, value)
         SELECT DISTINCT ON (a.id) convert_to(a.username, 'UTF8'),
                convert_to('SKY-KT1', 'UTF8') || '\\x00'::bytea || d.signal_identity_key
           FROM accounts a JOIN devices d ON d.account_id = a.id
          WHERE d.revoked_at IS NULL AND d.signal_identity_key IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM kt_values v WHERE v.label = convert_to(a.username, 'UTF8'))
          ORDER BY a.id, d.created_at
         ON CONFLICT (label) DO NOTHING",
    )
    .execute(&mut *tx)
    .await?
    .rows_affected();
    // Accounts with MLS device keys but no `mls:` entry yet (ADR-030).
    let missing: Vec<uuid::Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT a.id FROM accounts a JOIN devices d ON d.account_id = a.id
          WHERE d.revoked_at IS NULL AND d.mls_signature_key IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM kt_values v WHERE v.label = convert_to('mls:' || a.username, 'UTF8'))
            AND NOT EXISTS (SELECT 1 FROM kt_pending p WHERE p.label = convert_to('mls:' || a.username, 'UTF8'))",
    )
    .fetch_all(&mut *tx)
    .await?;
    for account in &missing {
        enqueue_devices(&mut tx, *account).await?;
    }
    let n = n + missing.len() as u64;
    tx.commit().await?;
    if n > 0 {
        tracing::info!(
            accounts = n,
            "key transparency: queued accounts missing from the log"
        );
    }
    Ok(n)
}

/// Records the directory's keys on first use; refuses different keys afterwards.
async fn check_keys(db: &PgPool, signing: &[u8; 32], vrf: &[u8; 32]) -> Result<(), KtError> {
    let mut tx = db::begin_system(db).await?;
    sqlx::query("INSERT INTO kt_meta (id, signing_key, vrf_key) VALUES (1, $1, $2) ON CONFLICT (id) DO NOTHING")
        .bind(&signing[..])
        .bind(&vrf[..])
        .execute(&mut *tx)
        .await?;
    let (s, v): (Vec<u8>, Vec<u8>) =
        sqlx::query_as("SELECT signing_key, vrf_key FROM kt_meta WHERE id = 1")
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    if s != signing || v != vrf {
        return Err(KtError::Other(
            "SKY_KT_* keys don't match this directory's keys (they must never change)".into(),
        ));
    }
    Ok(())
}

/// Queues the account's current MLS device keys under `mls:<username>` (ADR-030):
/// every live device that has registered one. Call last: it elevates the transaction.
pub async fn enqueue_devices(tx: &mut Tx, account: uuid::Uuid) -> Result<(), sqlx::Error> {
    db::elevate(tx).await?;
    let username: Option<String> =
        sqlx::query_scalar("SELECT username FROM accounts WHERE id = $1")
            .bind(account)
            .fetch_optional(&mut **tx)
            .await?;
    let Some(username) = username else {
        return Ok(()); // deleted in this transaction: the caller queues the tombstone
    };
    let keys: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT mls_signature_key FROM devices
          WHERE account_id = $1 AND revoked_at IS NULL AND mls_signature_key IS NOT NULL",
    )
    .bind(account)
    .fetch_all(&mut **tx)
    .await?;
    let keys: Vec<[u8; 32]> = keys.into_iter().filter_map(|k| k.try_into().ok()).collect();
    enqueue(tx, &sky_kt::mls_label(&username), &Entry::MlsDevices(keys)).await
}

/// Queues tombstones for both of a deleted account's labels.
pub async fn enqueue_deleted(tx: &mut Tx, username: &str) -> Result<(), sqlx::Error> {
    enqueue(tx, username, &Entry::Deleted).await?;
    enqueue(tx, &sky_kt::mls_label(username), &Entry::Deleted).await
}

/// Queues `entry` for `username` in the caller's transaction (elevates it: call last).
pub async fn enqueue(tx: &mut Tx, username: &str, entry: &Entry) -> Result<(), sqlx::Error> {
    db::elevate(tx).await?;
    sqlx::query(
        "INSERT INTO kt_pending (label, value) VALUES ($1, $2)
         ON CONFLICT (label) DO UPDATE SET value = EXCLUDED.value, queued_at = clock_timestamp()",
    )
    .bind(username.as_bytes())
    .bind(entry.encode())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

// ------------------------------------------------------------------ storage

#[derive(Clone)]
pub struct PgDb {
    pool: PgPool,
}

fn other(e: impl std::fmt::Display) -> StorageError {
    StorageError::Other(e.to_string())
}

const FORMAT: u8 = 1;

fn put_label(v: &mut Vec<u8>, l: &NodeLabel) {
    v.extend_from_slice(&l.label_val);
    v.extend_from_slice(&l.label_len.to_be_bytes());
}

fn put_opt_label(v: &mut Vec<u8>, l: &Option<NodeLabel>) {
    match l {
        Some(l) => {
            v.push(1);
            put_label(v, l);
        }
        None => v.push(0),
    }
}

fn node_type(t: TreeNodeType) -> u8 {
    match t {
        TreeNodeType::Leaf => 1,
        TreeNodeType::Root => 2,
        TreeNodeType::Interior => 3,
    }
}

fn put_node(v: &mut Vec<u8>, n: &TreeNode) {
    v.extend_from_slice(&n.last_epoch.to_be_bytes());
    v.extend_from_slice(&n.min_descendant_epoch.to_be_bytes());
    put_label(v, &n.parent);
    v.push(node_type(n.node_type));
    put_opt_label(v, &n.left_child);
    put_opt_label(v, &n.right_child);
    v.extend_from_slice(&n.hash.0);
}

/// SKY's encoding of AKD's aZKS and tree-node records (format byte first).
fn encode(r: &DbRecord) -> Vec<u8> {
    let mut v = vec![FORMAT];
    match r {
        DbRecord::Azks(a) => {
            v.extend_from_slice(&a.latest_epoch.to_be_bytes());
            v.extend_from_slice(&a.num_nodes.to_be_bytes());
        }
        DbRecord::TreeNode(t) => {
            put_label(&mut v, &t.label);
            put_node(&mut v, &t.latest_node);
            match &t.previous_node {
                Some(p) => {
                    v.push(1);
                    put_node(&mut v, p);
                }
                None => v.push(0),
            }
        }
        DbRecord::ValueState(_) => unreachable!("value states live in kt_values"),
    }
    v
}

struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N], StorageError> {
        if self.0.len() < N {
            return Err(other("truncated record"));
        }
        let (a, b) = self.0.split_at(N);
        self.0 = b;
        Ok(a.try_into().expect("length checked"))
    }
    fn u64(&mut self) -> Result<u64, StorageError> {
        Ok(u64::from_be_bytes(self.take()?))
    }
    fn u8(&mut self) -> Result<u8, StorageError> {
        Ok(self.take::<1>()?[0])
    }
    fn label(&mut self) -> Result<([u8; 32], u32), StorageError> {
        Ok((self.take()?, u32::from_be_bytes(self.take()?)))
    }
    fn opt_label(&mut self) -> Result<Option<NodeLabel>, StorageError> {
        Ok(match self.u8()? {
            0 => None,
            1 => {
                let (v, l) = self.label()?;
                Some(NodeLabel::new(v, l))
            }
            _ => return Err(other("bad record")),
        })
    }
}

type NodeParts = (
    u64,
    u64,
    ([u8; 32], u32),
    u8,
    Option<NodeLabel>,
    Option<NodeLabel>,
    [u8; 32],
);

fn read_node(r: &mut Reader) -> Result<NodeParts, StorageError> {
    Ok((
        r.u64()?,
        r.u64()?,
        r.label()?,
        r.u8()?,
        r.opt_label()?,
        r.opt_label()?,
        r.take()?,
    ))
}

fn decode(kind: StorageType, raw: &[u8]) -> Result<DbRecord, StorageError> {
    let mut r = Reader(raw);
    if r.u8()? != FORMAT {
        return Err(other("unknown record format"));
    }
    let rec = match kind {
        StorageType::Azks => DbRecord::Azks(DbRecord::build_azks(r.u64()?, r.u64()?)),
        StorageType::TreeNode => {
            let (lv, ll) = r.label()?;
            let n = read_node(&mut r)?;
            let p = match r.u8()? {
                0 => None,
                1 => Some(read_node(&mut r)?),
                _ => return Err(other("bad record")),
            };
            DbRecord::TreeNode(DbRecord::build_tree_node_with_previous_value(
                lv,
                ll,
                n.0,
                n.1,
                n.2.0,
                n.2.1,
                n.3,
                n.4,
                n.5,
                n.6,
                p.as_ref().map(|p| p.0),
                p.as_ref().map(|p| p.1),
                p.as_ref().map(|p| p.2.0),
                p.as_ref().map(|p| p.2.1),
                p.as_ref().map(|p| p.3),
                p.as_ref().and_then(|p| p.4),
                p.as_ref().and_then(|p| p.5),
                p.as_ref().map(|p| p.6),
            ))
        }
        StorageType::ValueState => return Err(other("value states live in kt_values")),
    };
    if !r.0.is_empty() {
        return Err(other("trailing bytes in record"));
    }
    Ok(rec)
}

type ValueRow = (Vec<u8>, i64, i64, Vec<u8>, i32, Vec<u8>);

fn value_state(row: ValueRow) -> Result<ValueState, StorageError> {
    let (label, epoch, version, node, len, value) = row;
    let node: [u8; 32] = node.try_into().map_err(|_| other("bad node label"))?;
    Ok(DbRecord::build_user_state(
        label,
        value,
        version as u64,
        len as u32,
        node,
        epoch as u64,
    ))
}

impl PgDb {
    async fn tx(&self) -> Result<Tx, StorageError> {
        db::begin_system(&self.pool)
            .await
            .map_err(|e| StorageError::Connection(e.to_string()))
    }

    async fn get_one(&self, kind: StorageType, bin: Vec<u8>) -> Result<DbRecord, StorageError> {
        let mut tx = self.tx().await?;
        if kind == StorageType::ValueState {
            let ValueStateKey(label, epoch) =
                ValueState::key_from_full_binary(&bin).map_err(other)?;
            let row: Option<ValueRow> = sqlx::query_as(
                "SELECT label, epoch, version, node_label, node_len, value FROM kt_values WHERE label = $1 AND epoch = $2",
            )
                .bind(&label)
                .bind(epoch as i64)
                .fetch_optional(&mut *tx)
                .await
                .map_err(other)?;
            return row
                .map(value_state)
                .transpose()?
                .map(DbRecord::ValueState)
                .ok_or(StorageError::NotFound("value state".into()));
        }
        let raw: Option<Vec<u8>> = sqlx::query_scalar("SELECT data FROM kt_store WHERE id = $1")
            .bind(&bin)
            .fetch_optional(&mut *tx)
            .await
            .map_err(other)?;
        decode(
            kind,
            &raw.ok_or(StorageError::NotFound(format!("{kind:?}")))?,
        )
    }
}

#[async_trait::async_trait]
impl Database for PgDb {
    async fn set(&self, record: DbRecord) -> Result<(), StorageError> {
        self.batch_set(vec![record], DbSetState::General).await
    }

    async fn batch_set(
        &self,
        records: Vec<DbRecord>,
        _state: DbSetState,
    ) -> Result<(), StorageError> {
        // Last write per id wins; the aZKS record goes last (as AKD orders it), all in
        // one transaction, so readers never see a new epoch before its nodes.
        let mut nodes: HashMap<Vec<u8>, Vec<u8>> = HashMap::new();
        let mut azks = None;
        let mut values = Vec::new();
        for r in records {
            match &r {
                DbRecord::ValueState(v) => values.push(v.clone()),
                DbRecord::Azks(_) => azks = Some((r.get_full_binary_id(), encode(&r))),
                DbRecord::TreeNode(_) => {
                    nodes.insert(r.get_full_binary_id(), encode(&r));
                }
            }
        }
        let mut tx = self.tx().await?;
        let (ids, data): (Vec<Vec<u8>>, Vec<Vec<u8>>) = nodes.into_iter().chain(azks).unzip();
        if !ids.is_empty() {
            sqlx::query(
                "INSERT INTO kt_store (id, data) SELECT * FROM UNNEST($1::bytea[], $2::bytea[])
                 ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data",
            )
            .bind(&ids)
            .bind(&data)
            .execute(&mut *tx)
            .await
            .map_err(other)?;
        }
        for v in values {
            // Published values never change: a second write of the same (label, epoch)
            // must be identical, or the batch fails.
            let r = sqlx::query(
                "INSERT INTO kt_values (label, epoch, version, node_label, node_len, value)
                 VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (label, epoch) DO NOTHING",
            )
            .bind(&v.username.0)
            .bind(v.epoch as i64)
            .bind(v.version as i64)
            .bind(&v.label.label_val[..])
            .bind(v.label.label_len as i32)
            .bind(&v.value.0)
            .execute(&mut *tx)
            .await
            .map_err(other)?;
            if r.rows_affected() == 0 {
                let same: bool = sqlx::query_scalar(
                    "SELECT version = $3 AND node_label = $4 AND node_len = $5 AND value = $6
                       FROM kt_values WHERE label = $1 AND epoch = $2",
                )
                .bind(&v.username.0)
                .bind(v.epoch as i64)
                .bind(v.version as i64)
                .bind(&v.label.label_val[..])
                .bind(v.label.label_len as i32)
                .bind(&v.value.0)
                .fetch_one(&mut *tx)
                .await
                .map_err(other)?;
                if !same {
                    return Err(StorageError::Transaction(
                        "published value would change".into(),
                    ));
                }
            }
        }
        tx.commit()
            .await
            .map_err(|e| StorageError::Transaction(e.to_string()))
    }

    async fn get<St: Storable>(&self, id: &St::StorageKey) -> Result<DbRecord, StorageError> {
        self.get_one(St::data_type(), St::get_full_binary_key_id(id))
            .await
    }

    async fn batch_get<St: Storable>(
        &self,
        ids: &[St::StorageKey],
    ) -> Result<Vec<DbRecord>, StorageError> {
        let kind = St::data_type();
        if kind == StorageType::ValueState {
            let mut out = Vec::new();
            for id in ids {
                match self.get_one(kind, St::get_full_binary_key_id(id)).await {
                    Ok(r) => out.push(r),
                    Err(StorageError::NotFound(_)) => {}
                    Err(e) => return Err(e),
                }
            }
            return Ok(out);
        }
        let bins: Vec<Vec<u8>> = ids.iter().map(St::get_full_binary_key_id).collect();
        let mut tx = self.tx().await?;
        let rows: Vec<Vec<u8>> = sqlx::query_scalar("SELECT data FROM kt_store WHERE id = ANY($1)")
            .bind(&bins)
            .fetch_all(&mut *tx)
            .await
            .map_err(other)?;
        rows.iter().map(|d| decode(kind, d)).collect()
    }

    async fn get_user_data(&self, label: &AkdLabel) -> Result<KeyData, StorageError> {
        let mut tx = self.tx().await?;
        let rows: Vec<ValueRow> = sqlx::query_as(
            "SELECT label, epoch, version, node_label, node_len, value FROM kt_values WHERE label = $1 ORDER BY epoch",
        )
            .bind(&label.0)
            .fetch_all(&mut *tx)
            .await
            .map_err(other)?;
        if rows.is_empty() {
            return Err(StorageError::NotFound("label".into()));
        }
        Ok(KeyData {
            states: rows
                .into_iter()
                .map(value_state)
                .collect::<Result<_, _>>()?,
        })
    }

    async fn get_user_state(
        &self,
        label: &AkdLabel,
        flag: ValueStateRetrievalFlag,
    ) -> Result<ValueState, StorageError> {
        // 0: version = n; 1: epoch = n; 2: latest epoch <= n; 3: latest; 4: earliest.
        let (mode, n): (i32, i64) = match flag {
            ValueStateRetrievalFlag::SpecificVersion(v) => (0, v as i64),
            ValueStateRetrievalFlag::SpecificEpoch(e) => (1, e as i64),
            ValueStateRetrievalFlag::LeqEpoch(e) => (2, e as i64),
            ValueStateRetrievalFlag::MaxEpoch => (3, 0),
            ValueStateRetrievalFlag::MinEpoch => (4, 0),
        };
        let mut tx = self.tx().await?;
        let row: Option<ValueRow> = sqlx::query_as(
            "SELECT label, epoch, version, node_label, node_len, value FROM kt_values
              WHERE label = $1
                AND (($2 = 0 AND version = $3) OR ($2 = 1 AND epoch = $3) OR ($2 = 2 AND epoch <= $3) OR $2 >= 3)
              ORDER BY CASE WHEN $2 = 4 THEN epoch ELSE -epoch END
              LIMIT 1",
        )
        .bind(&label.0)
        .bind(mode)
        .bind(n)
        .fetch_optional(&mut *tx)
        .await
        .map_err(other)?;
        row.map(value_state)
            .transpose()?
            .ok_or(StorageError::NotFound("value state".into()))
    }

    async fn get_user_state_versions(
        &self,
        labels: &[AkdLabel],
        flag: ValueStateRetrievalFlag,
    ) -> Result<HashMap<AkdLabel, (u64, AkdValue)>, StorageError> {
        let mut map = HashMap::new();
        for l in labels {
            match self.get_user_state(l, flag).await {
                Ok(s) => {
                    map.insert(
                        AkdLabel(s.username.0.clone()),
                        (s.version, AkdValue(s.value.0.clone())),
                    );
                }
                Err(StorageError::NotFound(_)) => {}
                Err(e) => return Err(e),
            }
        }
        Ok(map)
    }
}

// ------------------------------------------------------------------ remote auditor

/// Audits a SKY server's directory from outside (`sky-server kt-audit <url>`): checks
/// every signed head after `from` against the pinned signing key, and that each epoch
/// only added to the previous one (AKD append-only proofs). Returns the last epoch
/// verified. Anyone can run this; it needs no account.
pub async fn audit_remote(base: &str, signing_key: &[u8; 32], from: u64) -> Result<u64, String> {
    use protobuf::Message;
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let get = |path: String| {
        let http = http.clone();
        let url = format!("{}{path}", base.trim_end_matches('/'));
        async move {
            let r = http.get(&url).send().await.map_err(|e| e.to_string())?;
            if !r.status().is_success() {
                return Err(format!("{url}: {}", r.status()));
            }
            r.json::<serde_json::Value>()
                .await
                .map_err(|e| e.to_string())
        }
    };
    let field = |v: &serde_json::Value, k: &str| -> Result<Vec<u8>, String> {
        v[k].as_str()
            .and_then(crate::crypto::unb64)
            .ok_or(format!("bad {k}"))
    };
    // Every head after `from - 1` (the start of the first proof).
    let mut heads: Vec<sky_kt::Head> = Vec::new();
    let mut after = from.saturating_sub(1);
    loop {
        let v = get(format!("/v1/kt/heads?after={after}&limit=500")).await?;
        let page = v["heads"].as_array().cloned().unwrap_or_default();
        if page.is_empty() {
            break;
        }
        for h in &page {
            let head = sky_kt::Head {
                epoch: h["epoch"].as_u64().ok_or("bad epoch")?,
                root: field(h, "root")?.try_into().map_err(|_| "bad root")?,
                signature: field(h, "signature")?
                    .try_into()
                    .map_err(|_| "bad signature")?,
            };
            head.verify(signing_key)
                .map_err(|_| format!("epoch {}: head signature doesn't verify", head.epoch))?;
            if heads.last().is_some_and(|p| p.epoch + 1 != head.epoch) {
                return Err(format!("epoch {}: missing heads before it", head.epoch));
            }
            after = head.epoch;
            heads.push(head);
        }
    }
    if heads.len() < 2 {
        return Ok(heads.last().map_or(from.saturating_sub(1), |h| h.epoch));
    }
    let span = crate::routes::kt::MAX_AUDIT_SPAN as usize;
    let mut i = 0;
    while i + 1 < heads.len() {
        let j = (i + span).min(heads.len() - 1);
        let (start, end) = (heads[i].epoch, heads[j].epoch);
        let v = get(format!("/v1/kt/audit?start={start}&end={end}")).await?;
        let raw = field(&v, "proof")?;
        let pb = akd::proto::specs::types::AppendOnlyProof::parse_from_bytes(&raw)
            .map_err(|e| e.to_string())?;
        let proof = akd::AppendOnlyProof::try_from(&pb).map_err(|e| format!("{e:?}"))?;
        let roots = heads[i..=j].iter().map(|h| h.root).collect();
        akd::auditor::audit_verify::<Config>(roots, proof)
            .await
            .map_err(|e| format!("epochs {start}-{end}: not append-only: {e}"))?;
        i = j;
    }
    Ok(heads.last().map(|h| h.epoch).unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_round_trip_and_reject_damage() {
        let label = NodeLabel::new([7; 32], 200);
        let node = |e: u64| TreeNode {
            label,
            last_epoch: e,
            min_descendant_epoch: e - 1,
            parent: NodeLabel::new([1; 32], 3),
            node_type: TreeNodeType::Interior,
            left_child: Some(NodeLabel::new([2; 32], 4)),
            right_child: None,
            hash: akd::AzksValue([9; 32]),
        };
        for r in [
            DbRecord::TreeNode(TreeNodeWithPreviousValue {
                label,
                latest_node: node(5),
                previous_node: Some(node(3)),
            }),
            DbRecord::TreeNode(TreeNodeWithPreviousValue {
                label,
                latest_node: node(2),
                previous_node: None,
            }),
        ] {
            let raw = encode(&r);
            let back = decode(StorageType::TreeNode, &raw).unwrap();
            assert_eq!(format!("{back:?}"), format!("{r:?}"));
            assert!(decode(StorageType::TreeNode, &raw[..raw.len() - 1]).is_err());
            assert!(decode(StorageType::TreeNode, &[raw.clone(), vec![0]].concat()).is_err());
        }
        let a = DbRecord::Azks(Azks {
            latest_epoch: 12,
            num_nodes: 99,
        });
        assert_eq!(
            format!("{:?}", decode(StorageType::Azks, &encode(&a)).unwrap()),
            format!("{a:?}")
        );
        assert!(decode(StorageType::Azks, &[2, 0]).is_err());
    }
}
