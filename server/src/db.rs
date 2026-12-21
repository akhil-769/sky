//! Database access. Every request runs inside a transaction that tells Postgres
//! who is asking (`sky.account_id`), so row-level security applies as a second
//! layer behind the handlers' own checks. The runtime role (sky_app) owns no
//! tables and cannot bypass RLS.
//!
//! The few operations that must touch someone else's rows (registration,
//! redeeming another person's QR/pairing code, accepting a request, recovery,
//! token lookup) call `elevate`, which sets `sky.system` for that transaction only.
//! Every such call site is listed in docs/security/THREAT_MODEL.md.

use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

pub type Tx = Transaction<'static, Postgres>;

pub async fn begin_as(pool: &PgPool, account: Uuid) -> Result<Tx, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('sky.account_id', $1, true)")
        .bind(account.to_string())
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

pub async fn begin_anon(pool: &PgPool) -> Result<Tx, sqlx::Error> {
    pool.begin().await
}

/// Lift RLS for the rest of this transaction. Keep elevated sections small.
pub async fn elevate(tx: &mut Tx) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT set_config('sky.system', 'on', true)")
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn begin_system(pool: &PgPool) -> Result<Tx, sqlx::Error> {
    let mut tx = pool.begin().await?;
    elevate(&mut tx).await?;
    Ok(tx)
}

/// True if either account has blocked the other. Runs elevated because a user
/// can only see their own block rows, and the answer is never returned verbatim.
pub async fn blocked_between(tx: &mut Tx, a: Uuid, b: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query("SELECT set_config('sky.system', 'on', true)")
        .execute(&mut **tx)
        .await?;
    let blocked: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM blocks WHERE (blocker = $1 AND blocked = $2) OR (blocker = $2 AND blocked = $1))",
    )
    .bind(a)
    .bind(b)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("SELECT set_config('sky.system', '', true)")
        .execute(&mut **tx)
        .await?;
    Ok(blocked)
}
