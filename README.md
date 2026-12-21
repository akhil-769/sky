# sky.

A privacy-first messenger for Gen Z: expressive like a sticker app, private like Signal,
with a look of its own. **You start invisible.**

> **Status: Phase 2: real identity.** Accounts, device keys, usernames, QR, pairing
> codes, requests, blocks and recovery run against the SKY server. Chats are still a
> local prototype: nothing is encrypted or sent yet. Every screen says what is real.
> See [`docs/PHASES.md`](docs/PHASES.md).

## Run it

Server (Rust + PostgreSQL 16; details in [`server/README.md`](server/README.md)):

```bash
cd server && scripts/dev-db.sh start && cargo test
```

```bash
cd server && SKY_SERVER_SECRET=$(head -c32 /dev/urandom | basenc --base64url | tr -d '=') \
  MIGRATE_DATABASE_URL=postgres://sky_owner@127.0.0.1:54329/sky \
  DATABASE_URL=postgres://sky_app@127.0.0.1:54329/sky \
  SKY_CORS_ORIGINS=http://localhost:8081 cargo run
```

App:

```bash
npm install
EXPO_PUBLIC_SKY_API=http://127.0.0.1:8787 npx expo start   # w for the web preview
npm test && npm run typecheck && npx eslint src __tests__
```

On a phone, point `EXPO_PUBLIC_SKY_API` at an address the phone can reach. The keystore
and camera need a development build (`npx expo run:android` / `run:ios`). The web
preview keeps your identity in memory only, so a reload signs you out.

![Phase 2 identity screens](docs/screens/phase2-identity.png)

## Docs
- [Architecture](docs/ARCHITECTURE.md)
- [Design system](docs/DESIGN_SYSTEM.md)
- [Threat model](docs/security/THREAT_MODEL.md) · [Security decisions](docs/security/DECISIONS.md) · [Dependencies](docs/security/DEPENDENCIES.md)
- [Server](server/README.md)
- [Phases & status](docs/PHASES.md)

## Principles
No phone number, email or real name. No permissions at setup. Messages fade after 24 h.
Ghost Mode for everyone. No homemade crypto. No claim without an implementation and a test.

## License
[AGPL-3.0-only](LICENSE). SKY uses [libsignal](https://github.com/signalapp/libsignal) for
end-to-end encryption, which is AGPL too. See ADR-013 in `docs/security/DECISIONS.md`.
