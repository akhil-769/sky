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
//!   SKY_SEALED_SENDER_KEY, SKY_SEALED_SENDER_CERT, SKY_SEALED_SENDER_TRUST_ROOT
//!                          sealed-sender certificate keys, from `sky-server sealed-keys`
//!                          (ADR-018). If none is set, a throwaway root is made at start:
//!                          fine for development, but apps built with a pinned trust
//!                          root will refuse its certificates and fall back to sending
//!                          with the sender visible.
//!   SKY_GIPHY_KEY          optional; GIPHY API key for GIF search (proxied, ADR-020).
//!                          Without it, GIF search answers 503 gifs_not_configured.
//!   SKY_FCM_SERVICE_ACCOUNT  optional; path to a Firebase service-account JSON file
//!                          (Android push). Keep it out of git; readable by the server only.
//!   SKY_APNS_KEY_FILE, SKY_APNS_KEY_ID, SKY_APNS_TEAM_ID, SKY_APNS_TOPIC
//!                          optional; Apple push (.p8 key file, its id, team id, app bundle id).
//!   SKY_APNS_SANDBOX       "1" for development builds (api.sandbox.push.apple.com)
//!                          Without a provider, nothing is pushed: open apps still get
//!                          everything over their socket.
//!   RUST_LOG               tracing filter, default "info"
//!
//! `sky-server sealed-keys` prints a new trust root and server certificate and exits.

use std::net::SocketAddr;
use std::time::Duration;

use sky_server::{AppState, app, crypto, sealed, sweep};
use sqlx::postgres::PgPoolOptions;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() == Some("sealed-keys") {
        let k = sealed::generate();
        println!("# Keep the trust root PRIVATE key offline (it signs new server certificates).");
        println!("# Never put it on the server.");
        println!("TRUST_ROOT_PRIVATE_KEY={}", k.trust_root_private);
        println!();
        println!("# Server environment:");
        println!("SKY_SEALED_SENDER_KEY={}", k.server_key);
        println!("SKY_SEALED_SENDER_CERT={}", k.server_cert);
        println!("SKY_SEALED_SENDER_TRUST_ROOT={}", k.trust_root);
        println!();
        println!("# App build (pinned in the app):");
        println!("EXPO_PUBLIC_SKY_TRUST_ROOT={}", k.trust_root);
        return Ok(());
    }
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

    let issuer = match (
        std::env::var("SKY_SEALED_SENDER_KEY"),
        std::env::var("SKY_SEALED_SENDER_CERT"),
        std::env::var("SKY_SEALED_SENDER_TRUST_ROOT"),
    ) {
        (Ok(k), Ok(c), Ok(r)) => sealed::Issuer::from_parts(&k, &c, &r)?,
        (Err(_), Err(_), Err(_)) => {
            tracing::warn!(
                "no sealed-sender keys set: using a throwaway trust root (development only)"
            );
            sealed::Issuer::ephemeral()
        }
        _ => return Err("set all three SKY_SEALED_SENDER_* variables, or none".into()),
    };
    let gifs = std::env::var("SKY_GIPHY_KEY")
        .ok()
        .filter(|k| !k.is_empty())
        .map(sky_server::routes::gifs::Gifs::giphy);
    let fcm = match std::env::var("SKY_FCM_SERVICE_ACCOUNT") {
        Ok(path) if !path.is_empty() => Some(sky_server::push::Fcm::from_service_account(
            &std::fs::read_to_string(&path)?,
            None,
        )?),
        _ => None,
    };
    let apns = match std::env::var("SKY_APNS_KEY_FILE") {
        Ok(path) if !path.is_empty() => {
            let var = |k: &str| {
                std::env::var(k).map_err(|_| format!("{k} is needed with SKY_APNS_KEY_FILE"))
            };
            let base = if std::env::var("SKY_APNS_SANDBOX").as_deref() == Ok("1") {
                "https://api.sandbox.push.apple.com"
            } else {
                "https://api.push.apple.com"
            };
            Some(sky_server::push::Apns::new(
                &std::fs::read_to_string(&path)?,
                var("SKY_APNS_KEY_ID")?,
                var("SKY_APNS_TEAM_ID")?,
                var("SKY_APNS_TOPIC")?,
                base.into(),
            )?)
        }
        _ => None,
    };
    tracing::info!(fcm = fcm.is_some(), apns = apns.is_some(), "push providers");
    let state = AppState::with_push(
        db,
        secret,
        issuer,
        gifs,
        sky_server::push::Push::new(fcm, apns),
    );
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
