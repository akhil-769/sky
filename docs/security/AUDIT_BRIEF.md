# Independent cryptography audit: brief (Phase 11)

**Status: not yet commissioned.** §33 requires an independent cryptography audit before
launch. This brief is what we send to firms when asking for a quote (NCC Group, Trail of
Bits, Cure53, Quarkslab, Least Authority, or similar, with published messaging-protocol
work). The final report is published in full under `docs/security/audits/`, with our
response to each finding.

## What SKY is
A privacy-first messenger:
- React Native app (Expo SDK 58, TypeScript);
- Rust server (axum, sqlx, PostgreSQL 16);
- two Rust native cores built into the app.

All cryptography uses established libraries. SKY writes no primitives or protocols of its
own. The audit should confirm that, and find where the glue between those libraries is
wrong.

Repository: `akhil-769/sky` (AGPL-3.0-only; access granted to the auditors). Read
`docs/WHITEPAPER.md` first, then `docs/security/THREAT_MODEL.md` and
`docs/security/DECISIONS.md` (ADR-002, 009–011, 017–019, 021–024, 026).

## In scope, by priority

### 1. 1:1 messaging on libsignal (highest)
Signal's libsignal: 0.86.x in the apps (`org.signal:libsignal-android`,
`LibSignalClient`) and `libsignal-protocol` 0.110 on the server for sealed-sender
certificates. Review:
- **The bridge.** `modules/sky-signal/` (Kotlin, Swift) and its TypeScript side
  `src/features/security/signal/` (`manager.ts`, `store.ts`, `bridge.ts`, `wire.ts`), with
  `src/features/messaging/signalSend.ts` and `sealedSender.ts`:
  - serialisation;
  - store implementations (identity, prekeys, sessions, sender keys) backed by
    SQLCipher;
  - concurrency (two sends to one session).
- **Identity binding.**
  - The Signal identity key is signed by the device's SKY Ed25519 key, and the server
    checks it before publishing (`SKY-v1|signal-id|…`).
  - Safety-number display and the key-change approval flow.
- **Sealed sender** (ADR-018):
  - certificate issuance and expiry (24 h);
  - the server's trust root and how the app pins it;
  - access keys;
  - what the server can still learn.
- **Prekeys.** Top-up and rotation (100 EC and 20 ML-KEM one-time keys, last-resort keys,
  signed-prekey rotation every 2 days).
- **Linked devices.** The encrypted hand-over in `device_links` and the self-sync of
  sent messages.
- **Retry receipts** and session reset: can an attacker force a session reset or a
  downgrade?

### 2. Groups on MLS (`native/sky-mls`)
OpenMLS 0.9, ciphersuite `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`. Review:
- **The JSON operation API** (`src/lib.rs`): every op's validation, and whether an op
  can be called in a state that leaks or corrupts the group.
- **Credentials.** Binding the MLS signature key to the SKY device key and account.
- **Membership.**
  - The server sequences commits as the delivery service (`server/src/routes/groups.rs`).
  - Removed members and revoked devices: post-compromise security in practice.
  - `max_past_epochs = 2`.
- **External joins** through invite links, and admin approval.
- **Persistence.** Group state serialised into SQLCipher.
- **The C ABI and JNI layer** (`sky_mls_call`, `sky_mls_free` and
  `Java_expo_modules_skymls_SkyMlsNative_call` in `src/lib.rs`): memory safety at the
  boundary.

### 3. Key transparency (`native/sky-kt`, `server/src/kt.rs`)
Meta's AKD in the WhatsApp configuration (ADR-024). Review:
- the Postgres storage backend for AKD;
- epoch publishing and Ed25519 head signatures;
- VRF key handling;
- client verification: lookup proofs, history proofs, self-monitoring, pinned keys;
- gossip between contacts (`kt_head`, ADR-028) and the evidence it keeps;
- MLS device keys under `mls:<username>` (ADR-030): label/entry binding in `sky-kt`,
  when the server re-publishes the set, and the group engine's checks before adding
  and after commits (`src/features/groups/engine.ts`);
- signed membership approvals (ADR-031): `src/features/groups/approvals.ts`, the
  core's `sign_auth` (prefix-restricted signing with the MLS key), link-key derivation,
  replay after removal (epochs), renewal, and `server/src/routes/groups.rs` storage;
- group state on the phones (ADR-032): `gstate` acceptance rules, the first admin list
  (trust on first use), mismatch warnings, link use limits;
- what a malicious server can still do without detection (a fork shown consistently to
  everyone someone talks to; giving a newly joining phone a wrong first admin list).

### 4. Local key protection
- **The device identity key.** Ed25519 via `@noble/curves`, stored in the Keystore or
  Keychain (ADR-010).
- **The SQLCipher database key** and its storage.
- **App PIN, locked chats, Vault and decoy PIN** (ADR-021; `src/features/lock/lockKeys.ts`, `sealedSpace.ts`, `spaceStore.ts`):
  - KEK = Argon2id(PIN; m=19 MiB, t=2, p=1);
  - X25519 sealed boxes;
  - whether decoy and real spaces can be told apart from storage.
- **Recovery key and registration lock** (ADR-009): HKDF verifier,
  Argon2id(Argon2id(PIN)) on the server, backoff.
- **Push payload encryption** (ADR-022): a 32-byte per-device key; the payload carries
  no content.

### 5. Server authentication and tokens
- Ed25519 challenge-response sign-in.
- Opaque hashed access and refresh tokens. Refresh needs a fresh device signature;
  reuse of a refresh token revokes the session (ADR-011).
- Server-side view-limit tickets (ADR-019).

### 6. Media
- Sent-photo metadata stripping (`src/features/media/jpegClean.ts`).
- Re-encoding received photos in the Rust core (`jpeg_reencode`, ADR-026).
- Encrypted file blobs: key and nonce handling in `src/features/media/blobCrypto.ts`.

## Out of scope
- The libraries' own internals: libsignal, OpenMLS, AKD, SQLCipher, RustCrypto and
  noble. Report anything you notice anyway.
- UI and design.
- Denial of service by volume.
- Store and infrastructure configuration. That belongs to the pen test
  (PENTEST_SCOPE.md).

## What we provide
- Source access at a tagged commit, and a call with the developers at kickoff and
  weekly after that.
- A staging server (one EU VM, ADR-016) with test accounts, plus release APKs for
  arm64. iOS will follow when the build exists.
- Our tests as a starting point:
  - `native/sky-mls/tests`, `native/sky-kt/tests`;
  - `server/tests/api.rs`, `server/tests/dast.rs`;
  - `__tests__/signalManager.test.ts`, `kt.test.ts`, `lockKeys.test.ts`.
  - The property tests are in `docs/security/VERIFICATION.md`.
- Our known-gaps list: THREAT_MODEL.md §6 and MASVS.md.

## Deliverables we ask for
- A report with each finding's severity, impact, reproduction and suggested fix.
- A retest of the fixes.
- Permission to publish the report in full.

**Suggested effort:** 25–35 person-days. Priorities 1–3 carry most of it.
