# sky-server — identity service (Phase 2)

Rust (axum + sqlx) over PostgreSQL. It handles accounts, device keys, sessions,
usernames, the directory, connection requests, QR tokens, pairing codes, blocks,
and recovery with Registration Lock.

The server **never sees message plaintext or private keys**. This phase has no
message endpoints. Every identity action is proved by an Ed25519 signature made
on the device.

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
GET|PATCH|DELETE /v1/me
PUT|DELETE /v1/me/registration-lock
GET    /v1/directory/{username}      exact match, uniform 404
GET|POST /v1/requests ; POST /v1/requests/{id}/accept ; DELETE /v1/requests/{id}
GET    /v1/connections ; DELETE /v1/connections/{username}
GET|POST /v1/blocks ; DELETE /v1/blocks/{username}
POST   /v1/qr ; POST /v1/qr/resolve ; POST /v1/qr/redeem
POST|DELETE /v1/pairing ; POST /v1/pairing/redeem
```

## Limits (per process; see the threat model for the multi-instance caveat)

| what | limit |
|---|---|
| request body | 16 KiB |
| registration | 30 / hour / IP (shared school/carrier IPs) |
| availability, challenge | 60 / min / IP |
| directory | 30 / min / device, 500 / day / account |
| connection requests | 50 / hour / account |
| pairing redeem failures | 5 / 10 min / device, 20 / 10 min / IP |
| recovery | 10 / hour / IP, plus per-account backoff 2ⁿ s (max 24 h) |
| access token | 15 min; refresh token idle limit 30 days |
