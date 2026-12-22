// Fixtures for `semgrep --test .semgrep/`.
async fn bad(db: &PgPool, name: &str, token: &str) {
    // ruleid: sky-no-dynamic-sql
    sqlx::query(&format!("SELECT * FROM accounts WHERE username = '{name}'")).execute(db).await;
    // ok: sky-no-dynamic-sql
    sqlx::query("SELECT * FROM accounts WHERE username = $1").bind(name).execute(db).await;
    // ruleid: sky-no-secret-fields-in-logs
    tracing::info!(token = %token, "signed in");
    // ok: sky-no-secret-fields-in-logs
    tracing::info!(target: "audit", kind, "security event");
}

// ruleid: sky-no-unwrap-on-request-input
pub async fn handler(State(st): State<Shared>, Json(req): Json<Req>) -> ApiResult<Json<Value>> { let x = req.count.unwrap(); todo!() }
