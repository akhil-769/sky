//! sky-server binary.
//!
//! Environment:
//!   DATABASE_URL           runtime connection, as the unprivileged `sky_app` role
//!   MIGRATE_DATABASE_URL   optional; if set, migrations run first as the schema owner
//!   SKY_MIGRATE_ONLY       if "1": run the migrations, then exit (no secret or DATABASE_URL
//!                          needed). Production runs this as a separate OS user so the
//!                          live server can never act as the schema owner.
//!   SKY_SERVER_SECRET      32 bytes, base64url; HMAC key for pairing codes (required)
//!   SKY_BIND               listen address, default 127.0.0.1:8787
//!   SKY_CORS_ORIGINS       optional, exact origins for the web preview, comma-separated
//!   SKY_TRUSTED_PROXIES    optional, exact proxy IPs (e.g. 127.0.0.1) whose X-Forwarded-For
//!                          gives the real client address for rate limits
//!   RUST_LOG               tracing filter, default "info"

use std::net::SocketAddr;
use std::time::Duration;

use sky_server::{AppState, app, crypto, sweep};
use sqlx::postgres::PgPoolOptions;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    if let Ok(url) = std::env::var("MIGRATE_DATABASE_URL") {
        let owner = PgPoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await?;
        sqlx::migrate!("./migrations").run(&owner).await?;
        owner.close().await;
        tracing::info!("migrations applied");
    }
    if std::env::var("SKY_MIGRATE_ONLY").as_deref() == Ok("1") {
        if std::env::var("MIGRATE_DATABASE_URL").is_err() {
            return Err("SKY_MIGRATE_ONLY needs MIGRATE_DATABASE_URL".into());
        }
        return Ok(());
    }

    let secret: [u8; 32] = std::env::var("SKY_SERVER_SECRET")
        .ok()
        .and_then(|s| crypto::unb64_fixed(s.trim()))
        .ok_or("SKY_SERVER_SECRET must be 32 random bytes, base64url (see server/README.md)")?;

    let db = PgPoolOptions::new()
        .max_connections(20)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&std::env::var("DATABASE_URL")?)
        .await?;

    let sweeper = db.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(300));
        loop {
            tick.tick().await;
            if let Err(e) = sweep(&sweeper).await {
                tracing::warn!(error = %e, "sweep failed");
            }
        }
    });

    let state = AppState::new(db, secret);
    let bind: SocketAddr = std::env::var("SKY_BIND")
        .unwrap_or_else(|_| "127.0.0.1:8787".into())
        .parse()?;
    let listener = tokio::net::TcpListener::bind(bind).await?;
    tracing::info!(%bind, "sky-server listening");
    let proxies = std::env::var("SKY_TRUSTED_PROXIES")
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.parse())
        .collect::<Result<Vec<std::net::IpAddr>, _>>()
        .map_err(|_| "SKY_TRUSTED_PROXIES must be comma-separated IP addresses")?;
    let router = sky_server::with_trusted_proxies(
        sky_server::with_cors(
            app(state),
            &std::env::var("SKY_CORS_ORIGINS").unwrap_or_default(),
        ),
        proxies,
    );
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    Ok(())
}

/// Stop on Ctrl-C or SIGTERM (what systemd sends), finishing in-flight requests.
async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("shutting down");
}
