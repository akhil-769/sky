//! Real-time channel: GET /v1/ws.
//!
//! - The access token arrives in the first frame, never in the URL, so it can't
//!   end up in proxy or access logs. No frame within 10 s closes the socket.
//! - Server → client: `envelope`, `delivered`, `typing`, `revoked`.
//! - Client → server: `ack`, `typing`, `ping`.
//! - Every 60 s the session is re-checked; a revoked session is closed at once
//!   (recovery and logout also close sockets directly through the hub).

use std::time::Duration;

use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::response::Response;
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use super::messaging::{ack_ids, connected_peer, mutual, my_username};
use crate::{Shared, auth, db};

const MAX_FRAME: usize = 16 * 1024;

pub async fn upgrade(State(st): State<Shared>, ws: WebSocketUpgrade) -> Response {
    ws.max_message_size(MAX_FRAME)
        .max_frame_size(MAX_FRAME)
        .on_upgrade(move |sock| run(st, sock))
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum In {
    Auth { token: String },
    Ack { ids: Vec<Uuid> },
    Typing { to: String, on: bool },
    Ping,
}

fn parse(m: Message) -> Option<In> {
    match m {
        Message::Text(t) => serde_json::from_str(t.as_str()).ok(),
        _ => None,
    }
}

async fn run(st: Shared, mut sock: WebSocket) {
    let first = tokio::time::timeout(Duration::from_secs(10), sock.recv()).await;
    let Ok(Some(Ok(frame))) = first else { return };
    let Some(In::Auth { token }) = parse(frame) else {
        let _ = sock
            .send(Message::Text(
                json!({ "type": "error", "error": "auth_required" })
                    .to_string()
                    .into(),
            ))
            .await;
        return;
    };
    let Ok(me) = auth::lookup(&st, &token).await else {
        let _ = sock
            .send(Message::Text(
                json!({ "type": "error", "error": "unauthorized" })
                    .to_string()
                    .into(),
            ))
            .await;
        return;
    };
    let my_name = match db::begin_as(&st.db, me.account).await {
        Ok(mut tx) => {
            let n = my_username(&mut tx, me.account).await;
            let _ = tx.commit().await;
            match n {
                Ok(n) => n,
                Err(_) => return,
            }
        }
        Err(_) => return,
    };

    let mut reg = st.hub.add(me.account, me.session, me.device);
    if sock
        .send(Message::Text(json!({ "type": "ready" }).to_string().into()))
        .await
        .is_err()
    {
        st.hub.remove(me.account, reg.id);
        return;
    }
    let mut check = tokio::time::interval(Duration::from_secs(60));
    check.tick().await;

    loop {
        tokio::select! {
            out = reg.rx.recv() => match out {
                Some(frame) => { if sock.send(Message::Text(frame.into())).await.is_err() { break } }
                None => { // the hub dropped us: session revoked
                    let _ = sock.send(Message::Text(json!({ "type": "revoked" }).to_string().into())).await;
                    break;
                }
            },
            inc = sock.recv() => {
                let Some(Ok(m)) = inc else { break };
                if matches!(m, Message::Close(_)) { break }
                match parse(m) {
                    Some(In::Ack { ids }) => { let _ = ack_ids(&st, &me, &ids).await; }
                    Some(In::Typing { to, on }) => typing(&st, me.account, &my_name, &to, on).await,
                    Some(In::Ping) if sock.send(Message::Text(json!({ "type": "pong" }).to_string().into())).await.is_err() => break,
                    _ => {}
                }
            },
            _ = check.tick() => {
                if !auth::session_live(&st, me.session).await.unwrap_or(false) {
                    let _ = sock.send(Message::Text(json!({ "type": "revoked" }).to_string().into())).await;
                    break;
                }
            }
        }
    }
    st.hub.remove(me.account, reg.id);
}

/// Typing is never stored: forwarded live only if both people allowed it for each other.
async fn typing(st: &Shared, me: Uuid, my_name: &str, to: &str, on: bool) {
    if st
        .limiter
        .hit(&format!("typing:{me}"), 60, Duration::from_secs(60))
        .is_err()
    {
        return;
    }
    let Ok(mut tx) = db::begin_as(&st.db, me).await else {
        return;
    };
    let Ok(peer) = connected_peer(&mut tx, me, to).await else {
        return;
    };
    let allowed = mutual(&mut tx, me, peer, "typing").await.unwrap_or(false);
    let _ = tx.commit().await;
    if allowed {
        st.hub.send(
            peer,
            &json!({ "type": "typing", "from": my_name, "on": on }).to_string(),
        );
    }
}
