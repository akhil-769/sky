# sky-server — identity, relay, push and MLS delivery (Phases 2–9)

Rust (axum + sqlx) over PostgreSQL. It handles accounts, device keys, sessions,
usernames, the directory, connection requests, QR tokens, pairing codes, blocks,
and recovery with Registration Lock.

The server **never sees message plaintext or private keys**. It relays ciphertext
envelopes it can't read, and deletes them on acknowledgement or at expiry,
whichever comes first. Every identity action is proved by an Ed25519 signature
made on the device.

## Run locally

```bash
scripts/dev-db.sh start                     # Postgres 16 on 127.0.0.1:54329
cargo test                                  # unit + end-to-end tests (real DB, sky_app role)
export SKY_SERVER_SECRET=$(head -c32 /dev/urandom | basenc --base64url | tr -d '=')
MIGRATE_DATABASE_URL=postgres://sky_owner@127.0.0.1:54329/sky \
DATABASE_URL=postgres://sky_app@127.0.0.1:54329/sky cargo run
```

The dev cluster trusts local connections on 127.0.0.1 only. Never use that setup
outside a dev box.

Configuration (all in `src/main.rs`): `DATABASE_URL`, `MIGRATE_DATABASE_URL`,
`SKY_SERVER_SECRET` (required), `SKY_BIND` (default 127.0.0.1:8787), `SKY_CORS_ORIGINS`
(web preview only), `SKY_TRUSTED_PROXIES` (exact proxy IPs whose `X-Forwarded-For`
gives the real client address; everyone else's header is ignored), `SKY_MIGRATE_ONLY=1`
(run migrations and exit), `SKY_FCM_SERVICE_ACCOUNT` and `SKY_APNS_*` (push, optional:
see `src/main.rs` and deploy/README.md), `SKY_KT_SIGNING_KEY` and `SKY_KT_VRF_KEY` (key
transparency; development keys if unset, never in production), `SKY_KT_INTERVAL_S`
(default 10), `SKY_MIN_APP_VERSION`, `SKY_SECURITY_CONTACT`, `RUST_LOG`. Stops cleanly
on SIGTERM.

One instance is active per database; a second waits as a standby and takes over
(ADR-025). Subcommands: `kt-keys`, `kt-public`, `kt-audit <url> [from]`,
`revoke-sessions <username>|--everyone`, plus the sealed-sender key tools.

Deploying: see [`deploy/README.md`](../deploy/README.md) (ADR-016).

## Roles

| role | used for | can bypass RLS |
|---|---|---|
| `sky_owner` | owns the schema, runs migrations | no (tables use `FORCE ROW LEVEL SECURITY`) |
| `sky_app` | the running server | no; it has no DDL and owns nothing |

Each request runs in a transaction that sets `sky.account_id`. Postgres policies
then hide or block other people's rows, even if a handler query is wrong.
Operations that must touch another person's row call `db::elevate` for that one
transaction. They are listed in `docs/security/THREAT_MODEL.md`.

## Signed proofs

The message is `SKY-v1|<purpose>|<nonce>|…`. Each nonce comes from
`POST /v1/auth/challenge`, is single use, and lasts 120 s.

| purpose | fields after nonce | signed by |
|---|---|---|
| `register` | username, public key (b64url) | new device key |
| `login` | device id | device key |
| `refresh` | b64url(SHA-256(refresh token)) | device key |
| `recover` | username, new public key | new device key |

## Endpoints

```
POST   /v1/auth/challenge            {purpose}
GET    /v1/usernames/{u}/availability
POST   /v1/accounts                  register
POST   /v1/auth/session              sign in with device key
POST   /v1/auth/refresh              rotate (reuse ⇒ session revoked)
POST   /v1/auth/logout
POST   /v1/recovery/params           {username} → Registration Lock salt + KDF
POST   /v1/recovery                  recovery key (+ PIN verifier) → new device
GET|PATCH|DELETE /v1/me          (DELETE needs a fresh 'delete' challenge signed by the device key)
PUT|DELETE /v1/me/registration-lock   (needs current_verifier when a lock is set)
GET    /v1/directory/{username}      exact match, uniform 404
GET|POST /v1/requests ; POST /v1/requests/{id}/accept ; DELETE /v1/requests/{id}
GET    /v1/connections ; DELETE /v1/connections/{username}
GET|POST /v1/blocks ; DELETE /v1/blocks/{username}
POST   /v1/qr ; POST /v1/qr/resolve ; POST /v1/qr/redeem
POST|DELETE /v1/pairing ; POST /v1/pairing/redeem
PUT    /v1/keys                      X25519 key, signed "SKY-v1|kx|<device>|<key>"
GET    /v1/keys/{username}           connections only
POST   /v1/messages                  {to, kind: message|receipt, body (b64 ciphertext ≤ 64 KiB), ttl 5 s–7 d}
GET    /v1/messages ; POST /v1/messages/ack
POST   /v1/blobs?to=&ttl= ; GET /v1/blobs/{id}   encrypted attachments ≤ 2 MiB
PUT    /v1/ghost/{username}          {receipts, typing, active} that I grant them
GET    /v1/active                    connections online now who put me in Close Circle
GET    /v1/ws                        WebSocket; first frame {"type":"auth","token":…}

# Groups (Phase 9, MLS delivery service; see ADR-023)
PUT    /v1/mls/key-packages          ≤ 100 one-time + 1 last resort, bound to this device
GET    /v1/mls/key-packages/count
GET|PUT /v1/groups/settings          {from_strangers}
POST   /v1/groups ; GET /v1/groups ; GET|PATCH /v1/groups/{id}
POST   /v1/groups/{id}/invites ; DELETE /v1/groups/{id}/invites/{username}
POST   /v1/group-invites/{id}/accept ; DELETE /v1/group-invites/{id}
POST   /v1/groups/{id}/links ; DELETE /v1/groups/{id}/links/{link}
POST   /v1/group-links/resolve ; POST /v1/group-links/join
POST   /v1/groups/{id}/requests/{u}/approve ; DELETE /v1/groups/{id}/requests/{u}
PUT|DELETE /v1/groups/{id}/members/{u}   role / remove (admin, or yourself)
POST   /v1/groups/{id}/leave ; POST /v1/groups/{id}/block
POST   /v1/groups/{id}/key-packages  claim for devices that aren't leaves yet
POST   /v1/groups/{id}/commit        {epoch, commit, welcome?, adds, removes}; first per epoch wins
POST   /v1/groups/{id}/messages      MLS application message for the current epoch
GET    /v1/groups/inbox ; POST /v1/groups/ack
POST   /v1/reports                   group or account, with evidence the reporter chose

# Key transparency (Phase 10, AKD; see ADR-024). Answers carry {head, proof, pending}.
GET    /v1/kt/keys                   public: head-signing and VRF public keys
GET    /v1/kt/lookup/{username}      yourself or a connection
GET    /v1/kt/history                your own name's full history
GET    /v1/kt/heads?after=&limit=    public: signed heads
GET    /v1/kt/audit?start=&end=      public: append-only proof, span ≤ 64 epochs
GET    /.well-known/security.txt     when SKY_SECURITY_CONTACT is set
```

Every request may carry `X-Sky-App: <version>`; below `SKY_MIN_APP_VERSION` the answer
is 426 `upgrade_required`. Every response has no-store, nosniff, no-referrer, DENY and a
`default-src 'none'` CSP.

### Ghost Mode on the server

| Signal | Relayed when | Stored |
|---|---|---|
| Read receipt (encrypted envelope, `kind: receipt`) | both people granted `receipts` to each other | until ack/expiry; otherwise dropped silently |
| Typing (WebSocket) | both people granted `typing` | never |
| Active now | the subject put the viewer in Close Circle **and** has a socket open | never: live sockets only, no history |
| Delivered (to sender) | when the recipient acks | never |

## Limits (in memory, one active instance; ADR-025)

| what | limit |
|---|---|
| request body | 16 KiB |
| registration | 30 / hour / IP (shared school/carrier IPs), 120 / hour / network range (/24, /48) |
| availability, challenge | 60 / min / IP; challenges also 600 / min / range |
| directory | 30 / min / device, 500 / day / account |
| connection requests | 50 / hour / account |
| pairing redeem failures | 5 / 10 min / device, 20 / 10 min / IP |
| recovery | 10 / hour / IP, 40 / hour / range. Per-account backoff 2ⁿ s (max 24 h) counts only wrong PINs with a correct recovery key, so strangers can't lock an owner out |
| Registration Lock change | Same per-account PIN backoff as recovery |
| access token | 15 min; refresh token idle limit 30 days |
| messages | 120 / min / account; body ≤ 64 KiB; TTL 5 s – 7 days |
| blobs | 60 uploads / hour / account; ≤ 2 MiB |
| typing | 60 / min / account |
| WebSocket frames | ≤ 16 KiB; auth within 10 s; session re-checked every 60 s |
| groups | 10 new / hour, 30 / day, 300 per account; 256 members |
| group invites, links, joins | 60 invites / hour; 20 links / hour and 20 live per group; 20 joins / hour; 60 link look-ups / hour |
| group messages | 120 / min / account; ≤ 64 KiB; commits ≤ 128 KiB; expire with the group timer (handshakes after 7 days) |
| MLS key packages | 30 uploads / hour / device; 60 claims / hour / account |
| key transparency | lookups 120 / min / account; history 30 / min; heads 60 / min / IP; audit 30 / min / IP |
