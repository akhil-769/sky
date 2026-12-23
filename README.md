# sky.

A privacy-first messenger for Gen Z: expressive like a sticker app, private like Signal,
with a look of its own. **You start invisible.**

> **Status: Phase 12: closing tracked gaps.** 1:1 chats use the Signal protocol
> (libsignal: PQXDH, Double Ratchet, sealed sender, safety numbers) on up to five
> devices, and every identity key is in a public, verifiable log (Meta's AKD), so the
> app notices if the server swaps someone's key, and contacts compare logs to catch a
> server showing them different ones. Group chats use MLS (RFC 9420) through
> the audited OpenMLS library, and removed members can't read anything new. SKY is not
> yet independently audited (see [`SECURITY.md`](SECURITY.md)). Also built: ephemeral media, locked chats and Vault, decoy PIN, Tor
> routing, encrypted push and Remote VIBEs. The Android build is built and tested in CI;
> SKY's iOS code compiles in CI but the iOS app doesn't link yet, and nothing has run on
> physical phones yet. There is no
> sample or demo content: a new install starts empty. Release preparation is done: the release build and its checks run in CI,
> along with DAST, a load test, the privacy review and the [whitepaper](docs/WHITEPAPER.md).
> The audit, the pen test and device testing still need outside parties and real phones.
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

<img src="docs/screens/phase3-read-typing.png" width="260" alt="Phase 3: typing and read receipts shown only when both people share them"> <img src="docs/screens/phase3-voice.png" width="260" alt="Phase 3: an encrypted voice note, decrypted on tap">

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
