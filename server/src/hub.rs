//! Live WebSocket connections, in memory only.
//!
//! The hub is what lets the server push envelopes, typing and delivery signals the
//! moment they happen. It is also the only place that knows a device is online, and
//! it keeps no history: when a socket closes, every trace of it is gone. Nothing
//! here is written to the database or to logs (ADR-006: presence is never stored).
//!
//! One process by design (ADR-025): the server holds an advisory lock so only one
//! instance is active; others wait as standbys. Sharing sockets across instances
//! would mean storing presence somewhere, which ADR-006 rules out.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use tokio::sync::mpsc;
use uuid::Uuid;

/// Frames waiting for a slow client. Beyond this, frames are dropped; envelopes are
/// still in the database and the client fetches them on reconnect.
const QUEUE: usize = 256;

struct Conn {
    id: u64,
    session: Uuid,
    device: Uuid,
    tx: mpsc::Sender<String>,
}

#[derive(Default)]
pub struct Hub {
    conns: Mutex<HashMap<Uuid, Vec<Conn>>>,
    next: AtomicU64,
}

pub struct Registration {
    pub id: u64,
    pub rx: mpsc::Receiver<String>,
}

impl Hub {
    pub fn add(&self, account: Uuid, session: Uuid, device: Uuid) -> Registration {
        let (tx, rx) = mpsc::channel(QUEUE);
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.lock().entry(account).or_default().push(Conn {
            id,
            session,
            device,
            tx,
        });
        Registration { id, rx }
    }

    pub fn remove(&self, account: Uuid, id: u64) {
        let mut map = self.lock();
        if let Some(list) = map.get_mut(&account) {
            list.retain(|c| c.id != id);
            if list.is_empty() {
                map.remove(&account);
            }
        }
    }

    /// Send a frame to every live connection of `account`. Returns true if any took it.
    pub fn send(&self, account: Uuid, frame: &str) -> bool {
        let map = self.lock();
        let Some(list) = map.get(&account) else {
            return false;
        };
        let mut any = false;
        for c in list {
            any |= c.tx.try_send(frame.to_owned()).is_ok();
        }
        any
    }

    /// Send a frame only to the sockets of these devices of `account` (envelopes go
    /// to the devices they were encrypted for, never back to the sending device).
    pub fn send_devices(&self, account: Uuid, devices: &[Uuid], frame: &str) -> bool {
        let map = self.lock();
        let Some(list) = map.get(&account) else {
            return false;
        };
        let mut any = false;
        for c in list.iter().filter(|c| devices.contains(&c.device)) {
            any |= c.tx.try_send(frame.to_owned()).is_ok();
        }
        any
    }

    /// Whether this device has a live socket (used only to skip a wake push).
    pub fn device_online(&self, account: Uuid, device: Uuid) -> bool {
        self.lock()
            .get(&account)
            .is_some_and(|l| l.iter().any(|c| c.device == device))
    }

    pub fn online(&self, account: Uuid) -> bool {
        self.lock().get(&account).is_some_and(|l| !l.is_empty())
    }

    /// Close every socket that belongs to a revoked session (its senders are dropped,
    /// so the socket loop sees its channel end and exits).
    pub fn drop_sessions(&self, sessions: &[Uuid]) {
        let mut map = self.lock();
        for list in map.values_mut() {
            list.retain(|c| !sessions.contains(&c.session));
        }
        map.retain(|_, l| !l.is_empty());
    }

    pub fn drop_account(&self, account: Uuid) {
        self.lock().remove(&account);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<Uuid, Vec<Conn>>> {
        self.conns.lock().unwrap_or_else(|p| p.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn routes_frames_and_forgets_on_remove() {
        let hub = Hub::default();
        let (a, s) = (Uuid::new_v4(), Uuid::new_v4());
        let mut r = hub.add(a, s, Uuid::new_v4());
        assert!(hub.online(a));
        assert!(hub.send(a, "hi"));
        assert_eq!(r.rx.recv().await.unwrap(), "hi");
        assert!(!hub.send(Uuid::new_v4(), "nobody"));
        hub.remove(a, r.id);
        assert!(!hub.online(a));
    }

    #[tokio::test]
    async fn revoking_a_session_closes_its_sockets() {
        let hub = Hub::default();
        let a = Uuid::new_v4();
        let (s1, s2) = (Uuid::new_v4(), Uuid::new_v4());
        let mut r1 = hub.add(a, s1, Uuid::new_v4());
        let _r2 = hub.add(a, s2, Uuid::new_v4());
        hub.drop_sessions(&[s1]);
        assert!(r1.rx.recv().await.is_none(), "channel closed");
        assert!(hub.online(a));
    }

    #[tokio::test]
    async fn device_frames_reach_only_those_devices() {
        let hub = Hub::default();
        let a = Uuid::new_v4();
        let (d1, d2) = (Uuid::new_v4(), Uuid::new_v4());
        let mut r1 = hub.add(a, Uuid::new_v4(), d1);
        let mut r2 = hub.add(a, Uuid::new_v4(), d2);
        assert!(hub.send_devices(a, &[d2], "x"));
        assert_eq!(r2.rx.recv().await.unwrap(), "x");
        assert!(r1.rx.try_recv().is_err());
    }
}
