# Performance (Phase 11)

Measured on the development container (8 vCPU, PostgreSQL 16 on the same machine).
Phone measurements (start-up, frame rate, battery, background delivery) need real
devices and are in `docs/security/DEVICE_TEST_PLAN.md`.

## Server relay

`relay_load` in `server/tests/api.rs` (ignored by default). Run it with the production
pool settings:

```bash
cd server && SKY_TEST_POOL=20 cargo test --release --test api relay_load -- --ignored --nocapture
```

It sets up 50 connected pairs (100 accounts, each with a live WebSocket). Every sender
then posts 40 messages back to back, all pairs at once, 2,000 messages in total. Latency
runs from starting the POST to the frame arriving on the recipient's socket.

| | Result |
|---|---|
| Throughput | **2,945 messages/s** (2,000 in 0.68 s) |
| Send → delivered | p50 13.4 ms · p95 25.3 ms · p99 38.9 ms · max 55 ms |
| POST (accept + store + fan-out) | p50 13.3 ms · p95 24.8 ms · p99 38.6 ms |
| Setup: register, connect, upload keys for 100 accounts | 0.6 s |

### Found by the load test: a connection-pool deadlock
On its first run the load test failed: requests got 500s after the pool's timeout, and
WebSocket sign-ins failed too. The cause was the send handler (and sealed send):
- they held their transaction, one connection, while looking up the recipient's devices;
- that lookup used a *second* connection from the pool;
- with 20 sends in flight, all 20 connections were held and every request waited for
  another, until the 5 s acquire timeout.

In production this would have taken the relay down at about 20 simultaneous senders.

Fixed in migration 0014: `sky_live_devices()` reads inside the caller's transaction,
with elevation scoped to that one statement. The regression test
`concurrent_sends_never_exhaust_the_pool` runs 16 concurrent senders on the test suite's
5-connection pool in CI. It fails against the old code and passes in under a second
with the fix.

## Client: re-encoding received photos

Received photos are decoded by a memory-safe decoder and re-encoded before the native
decoder sees them (§25.5). Worst-case input is a noise-filled JPEG, far less
compressible than a real photo:

| Path | 2048 × 1536 | 1024 × 768 |
|---|---|---|
| Rust core (`jpeg_reencode`: jpeg-decoder + jpeg-encoder, release build) | **85 ms** | — |
| jpeg-js in Node (V8 JIT) | 1,275 ms | 302 ms |

jpeg-js would be several times slower again on Hermes, too slow for every photo. So the
app uses the Rust core and keeps jpeg-js only as a fallback where the core isn't built in
(web preview, tests). The 85 ms was measured on x86-64; on a mid-range phone expect
roughly two to three times that. That's to be confirmed on devices (D-10).

## Not measured yet
- App start-up time, scroll frame rate in long chats, memory, battery, and push
  delivery latency on real phones (device plan D-10 to D-12).
- Server behaviour beyond one machine. One active instance is the design (ADR-025);
  the relay figure above is the per-instance budget.
- Key-transparency verification cost on phones (the proofs verify in milliseconds in
  the core's tests on x86-64).
