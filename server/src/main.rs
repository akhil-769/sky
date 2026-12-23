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
//!   SKY_KT_SIGNING_KEY, SKY_KT_VRF_KEY
//!                          key transparency keys (32 bytes each, base64url), from
//!                          `sky-server kt-keys` (ADR-024). If neither is set, fixed and
//!                          publicly known development keys are used (never in production:
//!                          apps with pinned keys refuse them). The keys must never change
//!                          on a live directory; the server refuses to open it with others.
//!   SKY_KT_INTERVAL_S      seconds between publishing epochs, default 10
//!   SKY_MIN_APP_VERSION    optional, e.g. 0.10.0: older apps get 426 upgrade_required
//!   SKY_SECURITY_CONTACT   optional, e.g. mailto:security@example.com: served in
//!                          /.well-known/security.txt (RFC 9116); without it, 404
//!
//! `sky-server sealed-keys` prints a new trust root and server certificate and exits.
//! `sky-server kt-keys` prints new key transparency keys and exits.
//! `sky-server revoke-sessions <username>|--everyone` signs devices out (incident
//! response): sessions are revoked, access tokens deleted, open sockets close within
//! a minute. Devices stay linked and sign in again with their device keys.
//! `sky-server kt-public` prints the public halves of SKY_KT_* (what apps pin) and exits.
//! `sky-server kt-audit <url> [from]` audits a server's directory (needs
//! SKY_KT_SIGNING_KEY_PUBLIC) and exits non-zero if anything doesn't verify.

use std::net::SocketAddr;
use std::time::Duration;

use sky_server::{AppState, app, crypto, sealed, sweep};
use sqlx::Connection;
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
    if std::env::args().nth(1).as_deref() == Some("kt-public") {
        let keys = sky_server::kt::KtKeys::from_env()?;
        let (sp, vp) = keys.public_parts();
        println!("EXPO_PUBLIC_SKY_KT_SIGNING_KEY={sp}");
        println!("EXPO_PUBLIC_SKY_KT_VRF_KEY={vp}");
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("kt-audit") {
        let base = std::env::args()
            .nth(2)
            .ok_or("usage: sky-server kt-audit <https://api…> [from-epoch]")?;
        let from: u64 = std::env::args()
            .nth(3)
            .and_then(|s| s.parse().ok())
            .unwrap_or(1)
            .max(1);
        let pinned = std::env::var("SKY_KT_SIGNING_KEY_PUBLIC")
            .ok()
            .and_then(|s| crypto::unb64_fixed::<32>(s.trim()))
            .ok_or("set SKY_KT_SIGNING_KEY_PUBLIC to the pinned head-signing key (base64url)")?;
        let last = sky_server::kt::audit_remote(&base, &pinned, from).await?;
        println!(
            "ok: every signed head from epoch {from} to {last} verifies, and each epoch only added to the last"
        );
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("revoke-sessions") {
        let who = std::env::args()
            .nth(2)
            .ok_or("usage: sky-server revoke-sessions <username>|--everyone")?;
        let db = PgPoolOptions::new()
            .max_connections(1)
            .connect(&std::env::var("DATABASE_URL")?)
            .await?;
        let n = sky_server::revoke_sessions(
            &db,
            if who == "--everyone" {
                None
            } else {
                Some(who.as_str())
            },
        )
        .await?;
        println!("revoked {n} session(s); open sockets close within a minute");
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("kt-keys") {
        let (signing, vrf) = sky_server::kt::KtKeys::generate_env();
        let keys = sky_server::kt::KtKeys::from_env_values(&signing, &vrf)?;
        let (sp, vp) = keys.public_parts();
        println!("# Server environment (keep secret; never change on a live directory):");
        println!("SKY_KT_SIGNING_KEY={signing}");
        println!("SKY_KT_VRF_KEY={vrf}");
        println!();
        println!("# App build (pinned in the app):");
        println!("EXPO_PUBLIC_SKY_KT_SIGNING_KEY={sp}");
        println!("EXPO_PUBLIC_SKY_KT_VRF_KEY={vp}");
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
    let kt_keys = match (
        std::env::var("SKY_KT_SIGNING_KEY"),
        std::env::var("SKY_KT_VRF_KEY"),
    ) {
        (Ok(s), Ok(v)) => sky_server::kt::KtKeys::from_env_values(&s, &v)?,
        (Err(_), Err(_)) => {
            tracing::warn!(
                "no key transparency keys set: using the public DEVELOPMENT keys (never in production)"
            );
            sky_server::kt::KtKeys::development()
        }
        _ => return Err("set both SKY_KT_SIGNING_KEY and SKY_KT_VRF_KEY, or neither".into()),
    };
    let interval: u64 = std::env::var("SKY_KT_INTERVAL_S")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(10)
        .clamp(1, 3600);
    let state = AppState::with_kt(
        db,
        secret,
        issuer,
        gifs,
        sky_server::push::Push::new(fcm, apns),
        kt_keys,
    );
    *state
        .min_app_version
        .write()
        .unwrap_or_else(|p| p.into_inner()) = match std::env::var("SKY_MIN_APP_VERSION") {
        Ok(v) if !v.trim().is_empty() => {
            Some(sky_server::parse_version(&v).ok_or("SKY_MIN_APP_VERSION must look like 1.2.3")?)
        }
        _ => None,
    };
    *state
        .security_contact
        .write()
        .unwrap_or_else(|p| p.into_inner()) = std::env::var("SKY_SECURITY_CONTACT")
        .ok()
        .map(|c| c.trim().to_owned())
        .filter(|c| c.starts_with("mailto:") || c.starts_with("https://"));
    // Key transparency: publish queued changes as a new epoch (one instance at a time).
    let publisher = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(interval));
        loop {
            tick.tick().await;
            match publisher.kt().await {
                Ok(kt) => match kt.publish_pending().await {
                    Ok(Some(epoch)) => tracing::info!(epoch, "key transparency epoch published"),
                    Ok(None) => {}
                    Err(e) => tracing::warn!(error = ?e, "key transparency publish failed"),
                },
                Err(e) => tracing::warn!(error = ?e, "key transparency unavailable"),
            }
        }
    });
    // One active instance (ADR-025): socket fan-out, presence and rate limits live in
    // this process. A second instance waits here as a standby and takes over when the
    // active one stops (also how a deploy hands over without two serving at once).
    let mut active = sqlx::postgres::PgConnection::connect(&std::env::var("DATABASE_URL")?).await?;
    if !sky_server::take_active_lock(&mut active, false).await? {
        tracing::warn!("another sky-server instance is active: waiting as a standby");
        sky_server::take_active_lock(&mut active, true).await?;
        tracing::info!("now the active instance");
    }
    // If the lock's connection drops (database restart), stop: another instance may
    // already be active. systemd starts this one again, as a standby if need be.
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(5));
        loop {
            tick.tick().await;
            if sqlx::query("SELECT 1").execute(&mut active).await.is_err() {
                tracing::error!("lost the active-instance lock: exiting");
                std::process::exit(75);
            }
        }
    });
    // Auto-delete reminders (Phase 12): a push a week before an inactive account goes.
    let reminder = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(3600));
        loop {
            tick.tick().await;
            if let Err(e) = sky_server::push::send_auto_delete_reminders(&reminder).await {
                tracing::warn!(error = %e, "auto-delete reminders failed");
            }
        }
    });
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
