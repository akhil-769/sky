mod devices;
pub mod gifs;
mod group_blobs;
mod groups;
pub mod identity;
pub mod kt;
pub mod messaging;
mod profile;
mod sealed;
mod signal;
mod social;
mod vibes;
mod ws;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, post, put};
use tower_http::limit::RequestBodyLimitLayer;

use crate::Shared;

/// Most routes take small JSON bodies (16 KiB). Message sends, Signal key uploads
/// (ML-KEM public keys are 1.5 KB each) and blob uploads get their own, larger limits.
pub fn router() -> Router<Shared> {
    let big = Router::new()
        .route("/v1/messages", post(messaging::send).get(messaging::inbox))
        .route("/v1/messages/sealed", post(sealed::send_sealed))
        .layer(RequestBodyLimitLayer::new(128 * 1024))
        .merge(
            Router::new()
                .route("/v1/links/{id}/approve", post(devices::approve_link))
                .layer(RequestBodyLimitLayer::new(128 * 1024)),
        )
        .merge(
            Router::new()
                .route("/v1/mls/key-packages", put(groups::put_key_packages))
                .route("/v1/groups/{id}/commit", post(groups::commit))
                .route("/v1/groups/{id}/messages", post(groups::post_message))
                .layer(RequestBodyLimitLayer::new(groups::MAX_BIG_BODY)),
        )
        .merge(
            Router::new()
                .route("/v1/keys", put(signal::upload))
                .layer(RequestBodyLimitLayer::new(signal::MAX_UPLOAD)),
        )
        .merge(
            Router::new()
                .route("/v1/blobs", post(messaging::put_blob))
                .layer(DefaultBodyLimit::max(messaging::MAX_BLOB))
                .layer(RequestBodyLimitLayer::new(messaging::MAX_BLOB)),
        )
        .merge(
            Router::new()
                .route("/v1/groups/{id}/blobs", post(group_blobs::put))
                .layer(DefaultBodyLimit::max(group_blobs::MAX_GROUP_BLOB))
                .layer(RequestBodyLimitLayer::new(group_blobs::MAX_GROUP_BLOB)),
        );
    small()
        .layer(RequestBodyLimitLayer::new(16 * 1024))
        .merge(big)
        .fallback(|| async { crate::error::ApiError::NotFound })
}

fn small() -> Router<Shared> {
    Router::new()
        .route("/healthz", get(|| async { "ok" }))
        // identity & sessions
        .route("/v1/auth/challenge", post(identity::challenge))
        .route(
            "/v1/usernames/{username}/availability",
            get(identity::availability),
        )
        .route("/v1/accounts", post(identity::register))
        .route("/v1/auth/session", post(identity::session))
        .route("/v1/auth/refresh", post(identity::refresh))
        .route("/v1/auth/logout", post(identity::logout))
        .route("/v1/recovery/params", post(identity::recovery_params))
        .route("/v1/recovery", post(identity::recover))
        // linked devices
        .route("/v1/links", post(devices::create_link))
        .route("/v1/links/{id}", get(devices::poll_link))
        .route("/v1/links/{id}/info", get(devices::link_info))
        .route("/v1/devices", get(devices::list_devices))
        .route("/v1/devices/{id}", delete(devices::revoke))
        .route("/v1/security-events", get(devices::security_events))
        // sealed sender
        .route("/v1/certificate", get(sealed::certificate))
        .route("/v1/access-key", put(sealed::set_access_key))
        // profile
        .route(
            "/v1/me",
            get(profile::me)
                .patch(profile::update_me)
                .delete(profile::delete_me),
        )
        .route(
            "/v1/me/registration-lock",
            put(profile::set_lock).delete(profile::clear_lock),
        )
        .route("/v1/directory/{username}", get(profile::directory))
        // social graph
        .route(
            "/v1/requests",
            get(social::list_requests).post(social::send_request),
        )
        .route("/v1/requests/{id}/accept", post(social::accept_request))
        .route("/v1/requests/{id}", delete(social::drop_request))
        .route("/v1/connections", get(social::list_connections))
        .route(
            "/v1/connections/{username}",
            delete(social::remove_connection),
        )
        .route("/v1/blocks", get(social::list_blocks).post(social::block))
        .route("/v1/blocks/{username}", delete(social::unblock))
        .route("/v1/qr", post(social::rotate_qr))
        .route("/v1/qr/resolve", post(social::resolve_qr))
        .route("/v1/qr/redeem", post(social::redeem_qr))
        .route(
            "/v1/pairing",
            post(social::create_pairing).delete(social::cancel_pairing),
        )
        .route("/v1/pairing/redeem", post(social::redeem_pairing))
        // messaging
        .route("/v1/keys/count", get(signal::count))
        .route("/v1/keys/{username}", get(signal::bundles))
        // key transparency (ADR-024)
        .route("/v1/kt/keys", get(kt::keys))
        .route("/v1/kt/lookup/{username}", get(kt::lookup))
        .route("/v1/kt/history", get(kt::history))
        .route("/v1/kt/lookup/{username}/devices", get(kt::lookup_devices))
        .route("/v1/kt/history/devices", get(kt::history_devices))
        .route("/v1/kt/heads", get(kt::heads))
        .route("/v1/kt/audit", get(kt::audit))
        .route("/v1/messages/ack", post(messaging::ack))
        .route(
            "/v1/blobs/{id}",
            get(messaging::get_blob).delete(messaging::delete_blob),
        )
        .route("/v1/blobs/{id}/open", post(messaging::open_blob))
        .route("/v1/ghost/{username}", put(messaging::put_ghost))
        .route("/v1/active", get(messaging::active))
        .route("/v1/gifs", get(gifs::search))
        .route("/v1/gifs/media", get(gifs::media))
        .route("/v1/ws", get(ws::upgrade))
        // push and Remote Vibe
        .route(
            "/v1/devices/me/push",
            put(vibes::put_push).delete(vibes::delete_push),
        )
        .route("/v1/vibes", get(vibes::list).post(vibes::send))
        .route("/v1/vibes/ack", post(vibes::ack))
        .route(
            "/v1/vibes/settings",
            get(vibes::get_settings).put(vibes::put_settings),
        )
        .route("/v1/vibes/grants/{username}", put(vibes::put_grant))
        // groups (MLS delivery and membership)
        .route("/v1/mls/key-packages/count", get(groups::key_package_count))
        .route("/v1/groups", get(groups::list).post(groups::create))
        .route(
            "/v1/groups/settings",
            get(groups::get_settings).put(groups::put_settings),
        )
        .route("/v1/groups/inbox", get(groups::inbox))
        .route("/v1/groups/ack", post(groups::ack))
        .route("/v1/groups/{id}", get(groups::get).patch(groups::patch))
        .route(
            "/v1/groups/{id}/key-packages",
            post(groups::claim_key_packages),
        )
        .route("/v1/groups/{id}/invites", post(groups::invite))
        .route("/v1/groups/{id}/auths", post(groups::put_auth))
        .route("/v1/groups/{id}/rejoin", post(groups::rejoin))
        .route("/v1/group-blobs/{id}/open", post(group_blobs::open))
        .route(
            "/v1/group-blobs/{id}",
            get(group_blobs::get).delete(group_blobs::delete),
        )
        .route(
            "/v1/groups/{id}/invites/{username}",
            delete(groups::revoke_invite),
        )
        .route("/v1/groups/{id}/links", post(groups::create_link))
        .route("/v1/groups/{id}/links/{link}", delete(groups::revoke_link))
        .route(
            "/v1/groups/{id}/requests/{username}/approve",
            post(groups::approve_request),
        )
        .route(
            "/v1/groups/{id}/requests/{username}",
            delete(groups::deny_request),
        )
        .route(
            "/v1/groups/{id}/members/{username}",
            put(groups::set_role).delete(groups::remove_member),
        )
        .route("/v1/groups/{id}/leave", post(groups::leave))
        .route("/v1/groups/{id}/block", post(groups::block_group))
        .route("/v1/group-invites/{id}/accept", post(groups::accept_invite))
        .route("/v1/group-invites/{id}", delete(groups::decline_invite))
        .route("/v1/group-links/resolve", post(groups::resolve_link))
        .route("/v1/group-links/join", post(groups::join_link))
        .route("/v1/reports", post(groups::report))
}

/// Account row with only the fields a profile response can contain.
#[derive(sqlx::FromRow, Clone)]
pub struct AccountRow {
    pub id: uuid::Uuid,
    pub username: String,
    pub sky_id: String,
    pub discoverable: bool,
    pub display_name: Option<String>,
    pub bio: Option<String>,
    pub avatar: Option<serde_json::Value>,
    pub strangers_see: serde_json::Value,
}

/// Profile columns, as a macro so queries stay `&'static str` (sqlx refuses
/// runtime-built SQL; every value goes through a bind parameter).
#[macro_export]
macro_rules! account_cols {
    () => {
        "id, username, sky_id, discoverable, display_name, bio, avatar, strangers_see"
    };
}

/// What another person may see. Connections see the full profile; strangers see
/// only the fields the owner opted to show them.
pub fn public_profile(a: &AccountRow, connected: bool) -> serde_json::Value {
    let show = |k: &str| {
        connected
            || a.strangers_see
                .get(k)
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
    };
    serde_json::json!({
        "username": a.username,
        "sky_id": a.sky_id,
        "display_name": if show("displayName") { a.display_name.clone() } else { None },
        "bio": if show("bio") { a.bio.clone() } else { None },
        "avatar": if show("avatar") { a.avatar.clone() } else { None },
        "connected": connected,
    })
}
