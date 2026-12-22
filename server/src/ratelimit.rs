//! Fixed-window in-memory rate limiter.
//!
//! State lives in the one active process (ADR-025: a second instance waits as a
//! standby, so limits can't multiply). A restart resets these counters; limits that
//! must survive one (recovery PIN backoff, auto-delete, VIBE cooldowns) are in the
//! database.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::error::ApiError;

#[derive(Default)]
pub struct RateLimiter {
    buckets: Mutex<HashMap<String, (Instant, u32)>>,
}

impl RateLimiter {
    /// Count one hit against `key`; error once more than `limit` hits fall in `window`.
    pub fn hit(&self, key: &str, limit: u32, window: Duration) -> Result<(), ApiError> {
        let now = Instant::now();
        let mut map = self.buckets.lock().unwrap_or_else(|p| p.into_inner());
        if map.len() > 100_000 {
            map.retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(86_400));
        }
        let entry = map.entry(key.to_owned()).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 0);
        }
        entry.1 += 1;
        if entry.1 > limit {
            let left = window.saturating_sub(now.duration_since(entry.0));
            return Err(ApiError::RateLimited {
                retry_after_secs: left.as_secs().max(1),
            });
        }
        Ok(())
    }

    /// Check without counting (for "N failures" limits that only count failures).
    pub fn check(&self, key: &str, limit: u32, window: Duration) -> Result<(), ApiError> {
        let now = Instant::now();
        let map = self.buckets.lock().unwrap_or_else(|p| p.into_inner());
        match map.get(key) {
            Some((start, n)) if now.duration_since(*start) < window && *n >= limit => {
                let left = window.saturating_sub(now.duration_since(*start));
                Err(ApiError::RateLimited {
                    retry_after_secs: left.as_secs().max(1),
                })
            }
            _ => Ok(()),
        }
    }

    pub fn record(&self, key: &str, window: Duration) {
        let _ = self.hit(key, u32::MAX, window);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_and_reports_retry() {
        let rl = RateLimiter::default();
        let w = Duration::from_secs(60);
        for _ in 0..3 {
            rl.hit("k", 3, w).unwrap();
        }
        assert!(matches!(
            rl.hit("k", 3, w),
            Err(ApiError::RateLimited { .. })
        ));
        rl.hit("other", 3, w).unwrap();
    }

    #[test]
    fn failure_counting() {
        let rl = RateLimiter::default();
        let w = Duration::from_secs(60);
        rl.check("f", 2, w).unwrap();
        rl.record("f", w);
        rl.record("f", w);
        assert!(rl.check("f", 2, w).is_err());
    }
}
