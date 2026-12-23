# Security decision records

Short ADRs. Each records the decision, the alternatives and what would make us revisit.

## ADR-001 — Expo with development builds, not Expo Go
**Decision:** Expo SDK 58 with Continuous Native Generation and development builds.
**Why:** libsignal, MLS bindings, SQLCipher, push, camera and Tor all need native code.
Config plugins keep native config reviewable (`app.json`), with no hand-edited native dirs.
**Revisit if:** a required native module can't be integrated via config plugins.

## ADR-002 — 1:1 encryption: libsignal now, MLS for groups; evaluate MLS-for-1:1 later
**Options:** (a) libsignal for 1:1 + MLS for groups; (b) MLS for everything (1:1 = 2-member group).
**Decision:** (a) for launch.
**Why:**
- libsignal is mature, heavily audited, and provides PQXDH + Double Ratchet, sealed sender
  and safety numbers that match the spec directly.
- MLS for 1:1 works, but post-compromise security then depends on regular commits, and
  offline/asynchronous 1:1 setup is less battle-tested than X3DH/PQXDH prekeys.
- Cost: two protocols to maintain and audit. Mitigated by a single `crypto/` module with
  one envelope format and shared key-storage code.
**Constraints to track:**
- libsignal is **AGPL-3.0**. **Decided 2026-12-21 by the project owner: SKY is licensed
  AGPL-3.0-only** (client and server, `LICENSE`), so libsignal can be used as is. See ADR-013.
- libsignal ships Swift and Java/Kotlin bindings, not React Native ones: we need an Expo
  native module wrapping them.
- OpenMLS (MIT) needs UniFFI-generated Kotlin/Swift bindings; maturity of mobile bindings
  must be evaluated in Phase 9.
**Revisit if:** MLS mobile bindings mature enough
to make a single protocol cheaper to audit.

## ADR-003 — App state stays in memory until the encrypted DB (amended in Phase 2)
**Decision:** No persistence in Phase 1. From Phase 2, identity alone persists, in the OS
keystore (ADR-010). Chats and settings stay in memory until SQLCipher (Phase 4).
**Why:** The spec forbids sensitive data in AsyncStorage or plain files, and the encrypted
DB arrives in Phase 4. In-memory state can't leak to disk or backups.
**Consequence:** the account survives a relaunch. Themes and prototype chats reset,
which is accepted for now.

## ADR-004 — OTA updates disabled
**Decision:** `updates.enabled = false` until code-signed updates are configured and
verified, and security-critical code is excluded from OTA.

## ADR-005 — Human-entered codes use Crockford Base32 from the OS CSPRNG
Recovery key: 160 bits (32 chars). Pairing code: 40 bits (8 chars), 5-minute TTL,
single use, protected by server-side rate limiting and burn-after-N-failures, because
40 bits alone does not resist unlimited online guessing.

## ADR-006 — Presence is never stored
There is no "last seen" field anywhere in the data model. Active status (Close Circle
only) is ephemeral and held in memory on the presence service with no history. Read
receipts and typing are delivered only when the reciprocal rule in
`features/ghost/policy.ts` passes, and the server applies the same rule.

## ADR-007 — Avatars are configs, not images
SKY Self is a small JSON config rendered on-device. Incoming configs are sanitised
(`sanitizeAvatar`) as untrusted input. Selfie-assisted creation (Phase 6) is on-device
only; selfies are never uploaded or retained, and no face geometry is stored.

## ADR-008 — Backend in Rust (axum + sqlx + PostgreSQL)
**Decision:** The SKY server is Rust. Phase 2 resolves the open Phase 1 question.
**Why:** memory safety on the component that faces the internet; the same language as
OpenMLS for the Phase 9 delivery service; RustCrypto / dalek crates for the server-side
primitives. sqlx 0.9 refuses non-static SQL at compile time, which enforces
"parameterised queries only" mechanically.
**Consequence:** contributors need Rust. `cargo audit` gates CI.

## ADR-009 — Recovery and Registration Lock verifiers
**Decision:**
- Recovery key: the client sends `HKDF-SHA256(key, salt="SKY-recovery-v1", info="verifier")`
  and the server stores its SHA-256. The key has 160 bits, so no slow hash is needed.
- Registration Lock PIN: the client sends `Argon2id(PIN, salt; m=19 MiB, t=2, p=1)` and
  the server stores Argon2id of that, in PHC format.
- The client refuses KDF parameters below that floor, so a hostile server cannot talk it
  down.
- Each failed recovery doubles the account's wait (1 s … 24 h). There is also a per-IP
  limit.
**Limit (documented, not hidden):** a 6-digit PIN can be brute-forced offline by
someone holding a copy of the database. Argon2id slows that, but cannot stop it. The
PIN is a second factor *on top of* the recovery key, not a replacement for it. A
hardware-backed secure value store is the long-term fix and needs its own design review.

## ADR-010 — Device identity key in the OS keystore
**Decision:** Each install creates an Ed25519 key (`@noble/curves`) from the OS CSPRNG.
The secret and refresh token are kept only in `expo-secure-store` with
`WHEN_UNLOCKED_THIS_DEVICE_ONLY`.
**Why not hardware-bound keys now:** Secure Enclave/StrongBox don't do Ed25519, and the
Signal identity key (Phase 4) is a separate key anyway. The keystore *wraps* the secret,
so it can't be read off a locked phone or a backup.
**Revisit:** if a P-256 hardware-bound device key becomes useful for attestation.

## ADR-011 — Opaque hashed tokens; refresh needs the device key
**Decision:** Access (15 min) and refresh tokens are random 256-bit strings, stored as
SHA-256 only. Refresh rotates on every use. It also needs a device signature over a
fresh challenge and the token's hash. A reused refresh token revokes the session. The
client refreshes single-flight, so it never trips reuse detection on its own.
**Why not JWT:** nothing needs stateless verification, revocation must be instant, and
opaque tokens leak nothing if logged by mistake.

## ADR-012 — QR → request, pairing code → connection
**Decision:** Scanning or pasting a QR link sends a request the owner must accept,
because a QR token is long-lived and can be screenshotted or forwarded. Redeeming a
pairing code connects both people at once, because the code is shown in person, lasts
5 minutes and works once. Both paths respect blocks and preview the owner (SKY ID)
before anything is sent.

## ADR-013 — SKY is AGPL-3.0-only
**Decision (project owner, 2026-12-21):** the whole repository, both the app and the
server, is licensed **AGPL-3.0-only**. This lets the client ship libsignal (AGPL-3.0)
without a commercial licence.
**Why:**
- libsignal is the most audited 1:1 protocol library available. Swapping it out to
  avoid the licence would cost security.
- Public source supports the spec's rule of "no claim without an implementation and a
  test": anyone can check the privacy claims.
- Signal licenses its own app and server the same way.
**Obligations:**
- Anyone who receives the app, or who uses a modified server over a network, must be
  able to get the matching source code. **Before the first public release, the
  repository (or a release mirror) must be public.** The app should link to that source,
  for example from Settings → About.
- Every dependency must be AGPL-compatible. Checked on 2026-12-21:
  - npm (shipped) and Rust are almost all permissive: MIT, ISC, BSD-2/3, Apache-2.0,
    BlueOak, Unlicense, Zlib, Unicode-3.0, CC0 and 0BSD.
  - There are 3 MPL-2.0 packages, which are compatible.
  - Fonts are OFL-1.1.
  - Tooling and data licences (CC-BY-4.0, Python-2.0) are permissive.
  - Nothing proprietary or GPL-incompatible. New dependencies must be checked. GPL-incompatible
  licences, such as proprietary SDKs and some "source-available" licences, are not
  allowed.
- Contributions are accepted under the same licence.
**Not legal advice:** before release, have a lawyer confirm the app-store distribution
terms and how the obligations above are met.

## ADR-014 — Interim 1:1 encryption: NaCl `box` until libsignal (Phase 3 → 4)
**Context:** Phase 3 delivers real messages, but libsignal (with its native bindings,
prekeys and session storage) is Phase 4 work. The spec forbids the server seeing
plaintext, and forbids homemade crypto.
**Decision:** for Phase 3 only, messages are sealed with NaCl `box` (X25519 +
XSalsa20-Poly1305) from tweetnacl-js. It is a well-studied, audited construction used as
designed, not a new protocol.
- Each device has an X25519 key in the OS keystore. Its public half is **signed by the
  device's Ed25519 identity key** (`SKY-v1|kx|<device>|<key>`), and the server checks the
  signature before storing it. The recipient checks it again before using it, so the
  server can't swap keys without the signature failing. A different identity key for a
  peer shows a "security key changed" notice.
- Plaintext is padded to 256-byte blocks before sealing, to hide exact lengths.
- Voice notes are sealed with `secretbox` under a fresh random key per note; the key
  travels only inside the encrypted message.
- Every decrypted message is validated against a strict schema before it touches app
  state, and a peer can only edit or delete its own messages.
**Limits, stated in the app and the threat model:**
- **No forward secrecy and no post-compromise security.** Anyone who later steals a
  device's X25519 secret can decrypt past messages they captured in transit.
- **Sender identity is visible to the server** on queued envelopes (no sealed sender).
- No safety-number verification UI yet; trust is on first use plus the change notice.
**Exit:** Phase 4 replaces this with libsignal (X3DH/PQXDH + Double Ratchet, sealed
sender, safety numbers). The X25519 key and `tweetnacl` are then removed.

## ADR-015 — Ghost Mode is enforced by the relay, not just the app
**Decision:** each person tells the server only three yes/no choices per connection:
share read receipts, share typing, and Close Circle (may see "active now"). The relay
forwards a receipt or typing signal only when **both** people allow it, and answers
`/v1/active` only for people whose Close Circle includes the asker *and* who have a live
socket at that moment. A dropped receipt still answers "accepted", so the sender can't
probe the other side's setting. Nothing about presence is stored: "active" is computed
from open sockets and forgotten when they close. Removing or blocking a connection
deletes both sides' grants.
**Also:** anything a person views while receipts are off is never receipted later, so
turning receipts on can't reveal past reads. The app closes its socket when it goes to
the background, so "active" means "has SKY open".

## ADR-016 — Staging hosting: one EU VM (Option A)
**Decision (project owner, 2026-12-21):** staging runs on a single Ubuntu 24.04 VM in an
EU region: Caddy (automatic TLS 1.3) in front of `sky-server`, PostgreSQL 16 on the same
machine over a local socket, nightly `age`-encrypted backups. Runbook: `deploy/README.md`.
**Why:** cheapest; full control of Postgres roles, FORCE RLS and peer authentication;
EU data residency; no extra companies in the data path. The server keeps sockets and
rate limits in memory, so it must be a single instance until Phase 10 anyway.
**How it's hardened:**
- No database passwords: peer auth maps OS user `sky` → `sky_app` only, and `skymigrate`
  → `sky_owner` only. The live server can never act as the schema owner.
- systemd sandbox (no capabilities, read-only system, syscall filter); exposure 1.2.
- Firewall allows only SSH, 80 and 443. SSH keys only (when a key is present).
  Automatic security updates.
- Caddy: TLS 1.3 only, HSTS, no compression (BREACH), no access log, 3 MB body cap.
- The server reads the client IP from `X-Forwarded-For` **only** when the TCP peer is
  in `SKY_TRUSTED_PROXIES` (Caddy on loopback), and only the entry Caddy appended.
- Backups are encrypted to a key kept off the server and exclude messages, voice notes
  and tokens, so they can't outlive the disappearing timer.
**Revisit:** Phase 10, when the hub and limits move to a shared store and the server can
scale out (then managed Postgres or several VMs).

## ADR-017 — Signal protocol through Signal's official libsignal, behind a stateless core
**Decision (Phase 4):** 1:1 messages use the Signal protocol from Signal's own libsignal,
pinned to the 0.86 line on every platform: `org.signal:libsignal-android` 0.86.5
(Android), `LibSignalClient` v0.86.5 (iOS), `@signalapp/libsignal-client` 0.86.6 (tests
only, never bundled). Unofficial npm wrappers were rejected (unaudited forks).
**Shape:**
- `SignalCore` (`src/features/security/signal/core.ts`) is **stateless**: each call gets the
  records it needs (identity, session, prekeys) and returns the updated ones. The native
  module therefore holds no state and has one entry point, `call(op, json)`, with bytes
  as base64. The same contract runs on Node, the Kotlin module and the Swift module.
- `SignalManager` owns policy and storage: one operation at a time (a ratchet is never
  advanced concurrently), prekey upload and top-up (100 EC + 20 ML-KEM one-time keys, a
  signed prekey and an ML-KEM last-resort key), signed-prekey rotation every 2 days
  (3 kept), deletion of used one-time keys, and the identity policy.
- State lives in SQLCipher (`encryptedDb.ts`); the identity key pair in the OS keystore.
- Envelope v2 carries one Signal message per recipient device; plaintext is padded to
  256-byte buckets first. The server refuses a send whose device list is stale
  (`device_mismatch`), so a new phone or restore is noticed on the next send.
- **Identity policy:** trust on first use; every Signal identity must be signed by that
  device's SKY Ed25519 key (`SKY-v1|signal-id|<device>|<key>`), so the directory can't
  substitute one. A change is shown in the chat; if the person was verified, sending
  stops until the new safety number is approved.
- **Safety numbers** are libsignal's (5200 iterations, version 2, usernames as
  identifiers): 60 digits plus a QR (`SKYSN1:` + libsignal's scannable bytes), compared
  by libsignal.
**Testing:** the contract tests run on the Node library and through the bridge's JSON
format; the Kotlin core runs the same tests on the desktop JVM, decrypts Node-made
sessions, starts sessions Node decrypts, matches safety numbers, and replays every bridge
call from the Jest run (`signal-native` CI job). A two-client test goes through the real
server. CI builds the Android app.
**Not yet verified:** the Swift module has never been compiled (no macOS in CI). It is
labelled as an untested prototype and must pass the same interop and replay tests on a
Mac before an iOS release. The Android module is built in CI but not yet run on a device.
**Licensing (ADR-002 constraint):** libsignal is AGPL-3.0; SKY is AGPL-3.0-only (ADR-013),
so they're compatible.
**Supersedes:** ADR-014 (interim NaCl box), now removed. Voice-note blobs keep a
per-file NaCl `secretbox` key carried inside the Signal message.


## ADR-018 — Sealed sender, linked devices, retry receipts
**Decision (Phase 4, part 2):** the remaining Signal features, all built on libsignal
rather than our own crypto.

**Sealed sender.** A sealed message hides its sender from the relay.
- The server issues 24-hour sender certificates (`GET /v1/certificate`): username,
  Signal device id, identity key. They are signed by a server certificate, which is
  signed by an offline trust root (`sky-server sealed-keys`). The app pins the root
  (`EXPO_PUBLIC_SKY_TRUST_ROOT`). Development builds without a pin accept the server's
  root; release builds without one never seal and refuse sealed messages.
- The server uses `libsignal-protocol` v0.110.0, newer than the apps' 0.86 line (Maven
  Central stops at 0.86.5). The certificate format is the same protobuf. The integration
  test checks that a server-issued certificate verifies in libsignal 0.86.
- Abuse control is the recipient's **access key**: 16 random bytes, shared only with
  connections inside E2EE messages; the server stores a SHA-256. Sealed sends
  (`POST /v1/messages/sealed`) are anonymous. They need the key, are rate limited per IP
  and per recipient, carry only `message` envelopes, and store no sender. When someone
  holding the key stops being a connection (removed or blocked), the key is rotated.
- Receipts and typing stay identified, so the server can keep enforcing Ghost Mode.
  Sealed messages are confirmed end to end (`dlv`) instead of by the relay.
- On receipt, libsignal checks the certificate against the root and its expiry, and that
  its key sealed the message. The app also checks that it matches the session's identity,
  that the relay's claimed sender (if any) matches, and that the sender is a connection.
- **Not hidden:** the recipient, timing, sizes (padded) and the sender's IP address.

**Linked devices** (up to 5), as in Signal: every device of an account shares its Signal
identity key, so contacts see no safety-number change.
- The new device makes its own SKY device key and a one-off provisioning key, and shows a
  QR: `sky://link/<id>?d=<device key>#<provisioning key>`.
- The existing device signs `link|<id>|<device key>`. The server adds exactly that key
  and nothing else. The existing device then seals the identity, known and verified keys,
  and a key to an encrypted history blob (10 minutes) to the provisioning key with
  libsignal's HPKE. The server can't open it and hands it over once.
- The server refuses a linked device with a different identity (`identity_mismatch`).
  The app refuses one too, and never offers to approve it.
- Envelopes are delivered per device (`envelope_deliveries`). An envelope is deleted only
  when every device has acked it.
- What a device sends is copied to my other devices (`sync`). A sync is accepted only
  from my own identity.
- Removing a device needs a fresh signed challenge. Signing out removes the device.
  Linked, removed and restored events are recorded for 90 days and pushed to every live
  device.

**Retry receipts.** If a message fails to decrypt (and is not a duplicate), the device
resets that session and asks for the envelope again (`retry`, at most 5 an hour per
person). The sender resends each envelope at most once, from an in-memory log kept for a
day.

**Testing:**
- The contract tests cover sealed sender (expired, wrong root, wrong recipient and forged
  certificates are all refused) and HPKE, on Node, through the bridge, and on Kotlin
  (including a replay of the JS transcript).
- Server integration tests: sealed sends, certificates, linking, per-device delivery,
  revocation, at most 5 devices.
- The two-client integration test runs sealed sender with a server certificate, then
  links a laptop, which gets every message and the phone's sync copies.

**Dependency note:** libsignal 0.86's Rust tree includes `hpke-rs` 0.3 and `libcrux-sha3`
0.0.2–0.0.3, which have advisories. SKY uses single-shot HPKE only (a fresh context per
message, no export API, no incremental SHAKE). The server is on v0.110.0, which is clean.
The apps move when Signal publishes a newer Android artifact SKY can fetch.

**Phase 4 review fixes (2026-12-22):**
- **QR phishing.** A scanned link code is no longer approved immediately. The phone
  fetches the new device's name (`GET /v1/links/{id}/info`, which needs the QR's device
  key) and shows a warning that the device will read every message. The person must
  confirm. The "Add someone" scanner explains that a link code is not a person.
- **Resends.** A resend keeps the original's kind, and keeps its expiry: nothing is
  resent once its timer has run out, and a resend gets only the time that was left.
  Receivers accept read receipts only in receipt envelopes, so they always pass the
  server's Ghost Mode check.
- **Strangers' sealed messages.** These are refused after the outer layer is opened and
  before the inner message is touched. No session, prekey or identity is stored for them.
- **Interrupted linking.** The approval is kept and the sign-in and import are retried,
  so a device is never left half-linked.
- **No other devices.** Sync copies stop after the server says there are no other
  devices. They start again on a security alert or when a copy arrives.

## ADR-019 — View limits counted by the server, with signed tickets
**Decision (Phase 5):** photos and voice notes can be limited to 1, 2, 3 or 5 views
(voice: listen once). The relay counts views; the app only displays them.

- `POST /v1/blobs/{id}/open` uses a view in one conditional `UPDATE … WHERE views <
  max_views RETURNING`, so two opens at once can't both get the last view. It returns
  an HMAC-SHA256 ticket over `blob id | account | expiry` (server secret, 60 s).
- `GET /v1/blobs/{id}?t=&e=` serves the encrypted bytes only with a valid ticket for that
  account, compared in constant time. When that open used the last view, the row is
  deleted in the same transaction as it is read. If the ticket is never redeemed, the
  sweeper deletes the used-up blob after 2 minutes.
- The owner can't open a limited blob (so neither can the sender's other devices). It
  can open unlimited ones, and those opens aren't counted. When owner and recipient are
  the same account (history transfer to a new device), the recipient rules apply; that
  blob allows two opens.
- `DELETE /v1/blobs/{id}` lets the sender revoke. Deleting the message calls it.
- The content key never reaches the server: each file has its own `secretbox` key inside
  the Signal message (unchanged since Phase 3).

**Why tickets rather than a plain authenticated GET:** the count and the access are
bound together. Bytes are served only after a view has been counted, and a leaked URL
alone is useless (it needs the account's token too and expires in a minute).
"Expiring, signed access credentials" is in spec §12.

**Photos:**
- The system picker (PHPicker on iOS, the Android photo picker) needs no permission.
- Photos are re-encoded with `expo-image-manipulator` (JPEG, at most 2048 px), then
  `stripJpegMetadata` removes every APP1–APP15 and COM segment and writes a bare JFIF
  header.
- We strip in our own code, as well as relying on re-encoding, because what each
  platform's encoder keeps isn't documented or stable.
- The parser copies only segment structure. Anything malformed is refused, never sent
  half-cleaned.

**Viewer:** it decrypts into a data URI in memory and writes no file. It's a stack
screen, not a `Modal`, because Android dialogs don't inherit FLAG_SECURE from the
activity.

**Screenshots:**
- `expo-screen-capture` reports screenshots on iOS, and on Android 14+ through the system
  callback (`DETECT_SCREEN_CAPTURE`, a normal permission with no prompt).
- On older Androids detection needs storage access, which SKY blocks, so it is off there.
- The app sends `{t:'shot'}` in the chat, and both sides show and keep an event.
- Never described as prevention.

**Testing:** server integration tests (limits, races by construction, tickets, deletion,
sweeping, revocation); a two-client integration test of a view-once photo; unit tests for
the metadata stripper and wire validation; CI checks the APK's merged permissions.

## ADR-020 — Personalisation without new metadata
**Decision (Phase 6):** everything personal stays on the phone or goes end to end to my
own devices. Anything that has to reach a third party goes through SKY's server, so the
third party never sees a user.

- **Alias Mode sync.** The new wire type `prefs` (alias, chat style, mute, duo consent)
  rides inside the existing `sync` envelope to my own account. A `prefs` outside a sync
  is refused, and a sync is accepted only from my own identity. Fields are checked
  against the app's own lists, with own-property checks only. A cleared bubble colour
  travels as `null`, because JSON drops `undefined`. Contact pictures stay local: they
  are larger than any setting, and the spec asks for "stored locally".
- **Duo stickers.** Each side tells the other `{t:'duo', on}` end to end. The receiving
  phone enforces consent: a duo sticker from someone I haven't allowed is dropped
  before it is stored. The server can't enforce this: it can't see message types, and
  sealed messages hide even the sender.
- **GIFs.**
  - Search and media go through `GET /v1/gifs` and `/v1/gifs/media`.
  - Media links are signed with the server secret and fenced to the provider's hosts,
    with no redirects, a size cap and a content-type check.
  - The picked GIF is re-sent as an encrypted attachment, so the recipient's phone never
    talks to the provider, and the relay can't tell a GIF from a photo.
  - GIPHY was chosen for its public API and attribution terms. It is configured by
    `SKY_GIPHY_KEY`; without it the feature reports itself unavailable rather than faking
    results.
- **SKY Camera.**
  - Layers are plain data, in fractions of the canvas, so preview and capture match.
  - The capture is `react-native-view-shot` with `result: 'base64'`, so no temporary file
    is written. It is then stripped (`stripJpegMetadata`) and sent through the Phase 5
    photo pipeline, which brings view limits and expiry.
- **Selfie assist** is limited to colours on purpose. A face model would mean shipping
  and auditing ML weights, would come closer to biometric processing, and would add
  little for two colour choices. Regions are fixed and the person lines them up. The
  tests check every skin tone, because the first version had two biases (see PHASES).

**Testing:** server integration tests with a hostile mock provider; unit tests for every
new wire field and validator, the editor model, contrast and the selfie heuristics.


## ADR-021 — Locked chats, Vault and decoy PIN as sealed spaces; files; network; auto-delete
**Decision (Phase 7):** a lock must protect stored content, not just hide a screen.

- **Keys.** Each space (real, decoy) has an X25519 key pair (NaCl `box`). Its secret key
  is stored only wrapped: `KEK = Argon2id(PIN, salt; m=19 MiB, t=2, p=1)` (OWASP minimum,
  the same as the Registration Lock), then `secretbox`. One random salt serves both PINs,
  so one Argon2 run tries both. No PIN or PIN hash is stored; a wrong PIN just fails to
  unwrap. A record with weaker KDF parameters is refused. The record lives in the OS
  keystore, and does show whether a decoy space exists (it isn't visible in the app).
- **Sealing.** Locked chats and Vault items are written as segments
  `ephemeralPub || nonce || box(json)` into the SQLCipher database (so two layers: the
  database key and the space key). Messages that arrive for a locked chat while it's
  closed are sealed to the **public** key on arrival, so no PIN is needed to receive and
  nothing lands in the open database. Each segment carries one clear field, its expiry
  time (no content), so expired messages are swept even while locked. That reveals
  roughly when locked messages expire, inside the encrypted database.
  Vault files are separate sealed rows; only their ids are in the structure segment.
- **Lockout.** 4 free tries, then 30 s, 1, 5, 15 min, 1 h, then doubling to 24 h. Counted
  in the keystore, so restarting the app doesn't reset it; changing the PIN counts too.
  Optional wipe (sign out and erase this phone's data) after 10/15/20 failures, off by
  default. It's a local control: a copy of the phone's storage can be attacked offline
  (6 digits; Argon2id makes it slow, not impossible). That's stated in the app.
- **Biometrics.** The real space's secret key is also stored in a keystore item with
  `requireAuthentication` (iOS: Face ID / Touch ID; Android: biometric-bound key), which
  the OS invalidates when a new fingerprint or face is enrolled. The decoy has no
  biometric path.
- **Decoy.** The decoy PIN opens a second, normal-looking space. At the app lock screen it
  switches the whole app into decoy mode: real chats, settings for security and sign-out
  are hidden. It **protects socially, not forensically**: someone with the phone's
  storage and time can see that two sealed spaces exist.
- **Files.** Same pipeline as photos (ADR-019): per-file key, opaque blob, tickets, view
  limit 1 for "open once", revocation. Type is checked by extension *and* content on
  both phones; names are cleaned. Text opens in SKY; other types open in the system
  viewer from SKY's private cache, deleted when SKY returns. Recipients can keep copies:
  the app says so. 16 MiB blobs, 200 MiB of unexpired blobs per account.
- **Network Protection.** A process-wide Java `ProxySelector` (used by OkHttp, so
  React Native's fetch and WebSocket) with only the proxy as a route: fails closed. Tor via
  Orbot's SOCKS port rather than embedding Arti: Arti's mobile bindings aren't stable yet
  and would add a large, unaudited native surface; Orbot is maintained by the Guardian
  Project. iOS apps can't route their own traffic through Tor without embedding it, so
  on iOS the app points to a system-wide VPN instead. Never described as anonymity.
- **Auto-delete.** Opt-in, server-enforced. Only a date is stored, only while on,
  moved forward on login and refresh (at most daily). The sweep deletes the account.
  Reminders wait for push (Phase 8).

**Testing:** Argon2 wrap/unwrap, wrong PINs, weak-parameter records and PIN collisions;
lockout schedule; sealing, sweeping expired segments while locked, stash and replay; the
decoy view never containing real chats, Vault items or locked ids; file type/name/wire
validation; proxy setting validation; server tests for 16 MiB blobs, the quota and
auto-delete (privacy of the date, refresh pushes it, sweep deletes only that account).

## ADR-022 — Push and Remote VIBE: encrypted payloads, server-enforced consent
**Decision (Phase 8):** pushes go directly through FCM (Android) and APNs (iOS), with no
third-party push relay. Each payload is encrypted for the device. Every VIBE rule is
enforced by the server.

- **Providers.** FCM HTTP v1, using a service-account JWT (RS256) exchanged for an OAuth
  token, and APNs with a provider token (ES256, renewed every 45 minutes). Expo's push
  service was not used: it would be one more party seeing every token and push.
- **Payload encryption (as in Threema and Wire).** When a device registers its token it
  also sends a 32-byte key it made. Every payload is `nonce || secretbox(json)` with that
  key, so Google and Apple see a token, a time, a size and ciphertext. Android pushes
  are data-only, high priority, with the same TTL whatever their type. iOS shows the
  alert itself, so it gets a generic "New VIBE" or "New message" (a type, never a name
  or content). The ciphertext is included for a future Notification Service Extension.
- **What the phone shows.** "New message" only. Never shown while SKY is open: the
  socket already has the message. A VIBE shows the name as saved in SKY (a small list
  in the keystore; "Someone" for locked chats) and the pattern. Android: one channel per
  pattern, with sound off and Do Not Disturb respected; late VIBEs go to a silent
  "missed" channel. No custom rhythms, because a channel's pattern is fixed.
- **Wake pushes.** Sent only for envelopes the sender marks `urgent` (new messages), and
  only to target devices without a socket, at most once per 30 seconds per device.
  Receipts, typing, reactions, key shares and syncs never wake anyone. Message content is
  still fetched over the normal authenticated path and decrypted with Signal.
- **VIBE consent (spec §16).** Each person's policy: everyone (all connections), friends
  (connections they pick), or nobody. A VIBE needs both people's settings to include each
  other, a live connection both ways, and no block. Grants are deleted with the
  connection or a block. Every refusal is the same 403, so a sender can't tell a block
  from a setting.
- **Anti-spam.** Cooldowns are kept in the database, so a restart doesn't reset them:
  - the recipient's chosen cooldown (10 seconds to 15 minutes) between VIBEs from one
    person;
  - 20 an hour per pair, and 60 an hour per sender;
  - an in-memory burst guard of 10 attempts a minute, refusals included.
- **Honest status.** "Sent" when accepted. "Delivered to device" only when the phone
  confirms, either with a single-use token found inside the encrypted push
  (unauthenticated, so the background handler needs no session) or by fetching its
  VIBEs. Never "vibrated". If Network Protection is on but can't be applied, the phone
  skips the confirmation rather than sending it around the proxy. Muted senders are
  delivered silently, so the sender can't tell they're muted.
- **Tokens.** One token belongs to one device: registering it elsewhere moves it. Tokens
  are cleared when a device is removed or the account is restored, deleted when a
  provider says the token is gone, and never logged.

**Testing:**
- Server, against a mock Google/FCM/APNs:
  - payloads open only with the device key, and the outer request names nobody;
  - the RS256 and ES256 signatures verify;
  - wake pushes are coalesced, and receipts never wake;
  - dead tokens are deleted, and tokens move between devices;
  - every consent combination, the policies, cooldown, pair limit, burst guard and blocks;
  - an interop vector against tweetnacl.
- App:
  - payload parsing (exact shapes only);
  - what notifications contain, muting, dedupe, and the confirmation never leaving
    without the proxy.

**Not yet verified:** real delivery through Google and Apple to a physical phone. That
needs a Firebase project, an APNs key and devices.

## ADR-023 — Groups on MLS (OpenMLS); 1:1 stays on Signal
**Decision (Phase 9):** group chats use MLS (RFC 9420) through **OpenMLS 0.9.2** (pinned
`=0.9.2`), wrapped in SKY's own Rust crate `native/sky-mls`. 1:1 chats stay on Signal.
SKY writes no cryptography of its own here: the crate only drives OpenMLS and stores its
state.

**Libraries considered:**

| Library | Status | Verdict |
|---|---|---|
| OpenMLS (Rust) | Maintained (Phoenix R&D, Cryspen). Security audit by SRLabs, funded by the Sovereign Tech Agency: 8 findings, 1 high, all addressed. Wire's core-crypto is built on it | **Chosen.** 0.9.2 is the latest stable release; 0.10 is still a release candidate |
| mls-rs (AWS, Rust) | Maintained, good API | No full independent audit published. Its mobile bindings (`mls-rs-uniffi`) are one unstable 0.1.0 release |
| ts-mls (TypeScript) | Active | No audit. It would also put group keys in the JS heap |
| Wire core-crypto | OpenMLS plus Wire's own layer | Tied to Wire's backend and its proteus migration; more than SKY needs |

**MLS for 1:1 too? No, for now.** Signal is already shipped and tested in SKY (ADR-017,
ADR-018). It has post-quantum PQXDH (MLS ciphersuites in OpenMLS 0.9 are classical
X25519), sealed sender (MLS has no equivalent, so the server sees who posts), and
per-message ratcheting. Moving 1:1 to MLS would cost those and gain only one code path.
This should be looked at again when post-quantum MLS ciphersuites are stable in OpenMLS.

**Parameters:**
- Ciphersuite `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`.
- Each device is its own leaf, with credential `sky:<username>:<device uuid>`. The MLS
  signature key is pinned to the device on the server when its first key package
  arrives. Key packages are bound to the device that uploads them, handed out once
  each, and every device keeps one last-resort package.
- Handshakes (commits, proposals) are MLS PublicMessages, so the server can check the
  group, epoch and type. Application messages are PrivateMessages, padded to 256 bytes.
  `max_past_epochs` is 2. Groups larger than 500 leaves, or with another ciphersuite,
  are refused on join; the server caps groups at 256 members.
- State is the OpenMLS storage, exported in SKY's own length-prefixed format (the crate's
  `serialize` is test-only) and kept in the SQLCipher database. It never leaves the phone.
- Android: the crate is built with `cargo-ndk` in the Gradle build and called through
  JNI from an Expo module (`modules/sky-mls`). iOS: an XCFramework and Swift module are
  written but have **not been built or tested**.

**Trust model (who decides who is in a group):**
- The **server roster** decides who *should* be in the group and who gets each message.
  Admins invite, approve and remove; members can leave. Delivery goes only to devices
  that are MLS leaves, whose account is on the roster, and that aren't revoked.
- **MLS** decides who *can read*. Every client reconciles MLS against the roster: anyone
  removes leaves that are no longer on the roster; admins add other people's devices;
  members add only their own new devices. So removal takes effect even if the admin who
  removed someone is offline: the next member online commits it.
- The server can't read commits, so it checks only what the committer declares (adds and
  removes) against the roster. A malicious client could still add a leaf the server
  doesn't know about (a "ghost member"). Clients check every commit's adds against the
  roster and warn in the chat when someone was added who isn't on it.
- One commit per epoch: the first wins, others get `stale_epoch` and retry after
  catching up. Application messages are accepted only for the current epoch.

**Removed members and devices lose access immediately (§7, §33).** On removal, leaving
or device revocation the server deletes everything still queued for them and stops
delivering, in the same transaction. The next commit changes the group's keys, so
they can't read anything sent after it even if they kept a copy of the traffic. Tested
end to end with real MLS on the server and in the core.

**Invites and safety:**
- Invites go to connections by default. Invites from people who aren't friends are off
  unless the person turns them on (§7), and turning it off drops pending ones.
- Invite links last 1 minute to 30 days, can be limited to a number of uses, and can be
  revoked. A link is `sky://join/<token>.<key>`. The server stores only a hash of the
  token, plus a preview (the group's name and description) sealed with the key, which
  is only in the link. Optional admin approval turns a join into a request.
- Blocking a group leaves it and refuses invites and joins for it again. Blocks between
  people apply to invites in both directions.
- Rate limits: 10 new groups an hour, 30 a day, at most 300 groups per person, 20 live
  links per group.
- Reports (§28) can include the decrypted messages the reporter picks. They are stored
  for the safety team only (the app's database role can't read them back) and deleted
  after 90 days.

**`cargo audit` exceptions** (in both `.cargo/audit.toml` files, with reasons):

| Advisory | Crate | Why SKY's build is not affected |
|---|---|---|
| RUSTSEC-2026-0173 | `proc-macro-error2` | Unmaintained, build-time proc-macro only |
| RUSTSEC-2026-0620 | `curve25519-dalek` 4.1.3 | AVX-512 backend bug; in 4.1.x that backend needs nightly. SKY builds on stable |
| RUSTSEC-2026-0387 | `crypto-bigint` 0.5 | Only reached through NIST-curve code; SKY's ciphersuite uses X25519 and Ed25519 |
| RUSTSEC-2026-0330, -0331 | `libcrux-kem` | In the lockfile, not compiled for any target SKY builds |

**Testing:**
- Core (`native/sky-mls/tests`):
  - a removed member can't decrypt new messages;
  - state survives save and load;
  - leave proposals, updates, and discarding a pending commit;
  - key packages with the wrong suite or identity are refused, as is bad input;
  - an attacker can't join with a welcome meant for someone else;
  - the C ABI round trip.
- JNI bridge from the JVM (CI).
- Server, with real MLS clients and Postgres:
  - removed members lose access at once;
  - key packages are bound and handed out once;
  - revoked devices lose access and new devices join;
  - links expire, can be revoked, need approval and respect blocks;
  - rate limits;
  - report contents can't be read back.
- App, against a fake core and server:
  - create, invite, accept and join by link;
  - reconciling stale and pending devices;
  - stale-epoch retry and commit failure;
  - the ghost-member warning;
  - removal closes the chat;
  - only the sender can edit or delete their message;
  - media is dropped in groups for now.

**Not yet verified:** groups on physical phones; the iOS module.

## ADR-024 — Key transparency with Meta's AKD (WhatsApp configuration)
**Decision (Phase 10):** every account's Signal identity key is published in an
append-only, verifiable log, using **AKD** (`akd` / `akd_core` =0.13.1), the auditable key
directory that WhatsApp and Messenger use. The server runs the directory on Postgres;
the app verifies every proof in Rust (`native/sky-kt`, called through `sky-mls`). SKY
writes no cryptography of its own: the directory, VRF, Merkle proofs and audit proofs are
AKD's, and heads are signed with Ed25519 (`ed25519-dalek`).

**Options considered:**

| Option | Verdict |
|---|---|
| AKD (Meta, Rust) | **Chosen.** Audited by NCC Group (2023); used in production by WhatsApp; proofs verify in a small `akd_core`; public auditing built in |
| CONIKS | Research prototype, unmaintained |
| Keybase-style Merkle tree | Not a reusable library |
| Google's Key Transparency / Trillian | Archived (KT), or a general log without lookups by VRF |
| Safety numbers only | Kept, but people rarely compare them; doesn't catch a quietly swapped key |

**Configuration: `WhatsAppV1Configuration`** (feature `whatsapp_v1`), the audited
production setup. The "experimental" configuration reuses one commitment nonce across
versions of a label, which we avoid.

**Entries.** Label: the username (usernames never change). Value: `"SKY-KT1" 0x00` and
the 33-byte identity key, or a tombstone `"SKY-KT1" 0x01` when the account is deleted, so
a deleted name never looks fresh. Linked devices share one identity key (ADR-018), so one
entry covers all of them. The first identity upload queues the entry; account deletion
and the expiry sweeper queue tombstones. When it starts, the server queues every stored
identity missing from the log (backfill).

**Epochs and heads.** A publisher task (every `SKY_KT_INTERVAL_S`, default 10 s, under a
Postgres advisory lock) publishes what is queued as one epoch and signs a head:
Ed25519 over `"SKY-KT-v1|head|" ‖ epoch (big-endian u64) ‖ root`. Unchanged values are
skipped. The app pins the head-signing key and the VRF public key at build time
(`EXPO_PUBLIC_SKY_KT_SIGNING_KEY`, `EXPO_PUBLIC_SKY_KT_VRF_KEY`).

**Append-only in the database too.** The runtime role can only INSERT into `kt_values`,
`kt_heads` and `kt_meta` (no UPDATE or DELETE), and all KT tables are system-only under
RLS. `kt_meta` stores the key fingerprints; the server refuses to open a directory with
other keys (tested).

**What the app checks:**
- **Contacts:** a lookup proof for every contact's key, against a signed head no older
  than the one already seen. The key in use must equal the logged key. A mismatch, a
  logged change, or a tombstone is shown in the chat and on the safety screen.
- **Itself:** a history proof for its own name. A key it didn't make, or its key missing
  for more than an hour, is an alert.
- **The server:** a head older than one seen before is a rollback alert; two different
  roots for one epoch are a split-view alert, and both signed heads are kept as evidence.
  A proof that fails verification is an alert, never a silent pass.

**Anyone can audit.** `GET /v1/kt/heads` and `/v1/kt/audit` are public, and
`sky-server kt-audit <url>` checks that every head is signed, epochs are contiguous and
each step only appended (AKD's audit proofs).

**Things found while building it:**
- **Read-during-publish race:** AKD keeps only the latest and previous node states, so a
  proof generated while two publishes complete can mix states. The server verifies each
  proof before serving it and retries up to 5 times, then answers 503 `kt_busy`.
- **Proof malleability:** a few protobuf bytes are slack (direction flags, empty-node
  label lengths, unknown fields), so a proof isn't a unique byte string. The tests flip
  every bit and assert that no flip changes the verified answer, and that more than 90%
  are refused.

**Keys.** Production keys come from `sky-server kt-keys` (`setup-host.sh` writes them).
Development and test keys are fixed and public (derived from constant strings), so local
servers and tests share one directory. They must never be used in production; the deploy
guide says how to start over if they were.

**Limits (honest):**
- ~~No gossip yet~~: contacts gossip signed heads since Phase 12 (ADR-028). A witness
  service is still a possible later step.
- **First contact** trusts whatever is logged at that moment. KT makes later swaps
  visible; it can't prove the first key belongs to the person (safety numbers do that).
- ~~MLS device keys aren't in the log~~: they are since Phase 12 (ADR-030). Group
  rosters still aren't; admins' phones check signed approvals instead (ADR-031).
- **Lookups reveal who looks up whom** to the server (connections only, rate limited).
- **Pending window:** a new key is "pending" until the next epoch (about 10 s).

**Testing:** core (all lookups and histories verify; a lying server, split views and a
full bit-flip scan are refused; property tests on garbage proofs and foreign heads); the
server (lookups for connections only; changes and tombstones stay in the log; anyone can
audit growth; the log can't be rewritten or reopened with other keys; backfill;
`kt-audit` against a live server); the app (each contact state and alert, with a fake
verifier and server).

## ADR-025 — One active server instance; Phase 10 hardening
**Decision (Phase 10):** SKY runs **one active server instance** per database, enforced
by a Postgres advisory lock held for the process's lifetime. A second instance waits as
a standby and takes over when the first stops. If the lock's connection drops, the
process exits (code 75) rather than risk two active instances.

**Why not several active instances now?** The relay hub, presence ("active now"), typing
and in-memory rate limits live in the process. Sharing them would need a bus (Postgres
`NOTIFY` caps payloads near 8 KB, below SKY's 64 KiB frames) and shared presence state,
which ADR-006 rules out storing. One instance comfortably serves staging; when it no
longer does, the move is to shard by account behind a router, still with nothing about
presence written down.

**Limits that must survive restarts are in the database:** recovery PIN backoff, auto-
delete deadlines, VIBE cooldowns and history, view counts. The in-memory limits (per IP,
per network range, per account, per device) reset on restart. That's acceptable for
flood control.

**Other hardening in this phase:**

| Control | Where |
|---|---|
| Limits per network range (IPv4 /24, IPv6 /48; v4-mapped addresses unwrapped) on registration (120/h), recovery (40/h) and challenges (600/min), on top of per-IP limits | `client_range`, `routes/identity.rs` |
| Minimum app version: `X-Sky-App` on every request; below `SKY_MIN_APP_VERSION` → 426 `upgrade_required` and an "Update SKY" screen | `version_gate`, `UpgradeGate.tsx` |
| Operator sign-out: `sky-server revoke-sessions <username>\|--everyone` | `revoke_sessions` |
| Strict response headers (no-store, nosniff, no-referrer, DENY, CSP `default-src 'none'`, CORP) | `security_headers` |
| `/.well-known/security.txt` (RFC 9116) when `SKY_SECURITY_CONTACT` is set; `SECURITY.md`; incident response plan | `security_txt`, `docs/security/INCIDENT_RESPONSE.md` |
| Content-free `audit` log events (event kind and counts only); journald keeps 14 days | `tracing` target `audit`, `setup-host.sh` |
| Group reads under member RLS instead of system elevation | migration 0013 |
| Property tests for every untrusted-input parser; SAST with SKY's own semgrep rules plus community rulesets | `__tests__/parsers.property.test.ts`, `*/tests/properties.rs`, `tools/semgrep/` |

**Group elevation, measured.** Elevation points in `routes/groups.rs`: 26 before, 24
after. List, roster, inbox, acknowledgement and the leaf check now run as the caller,
under new RLS policies:
- members read their groups, rosters and tree state;
- admins also read requests, invites and links;
- a device reads and acknowledges only its own deliveries.

Other members' devices come through `sky_group_devices()`, which returns a few columns
to members only, so the devices table (which holds push tokens) stays closed.

The remaining 24 points are handlers that write other people's rows (commits, fan-out,
roster changes, invites, links), or that must read rows the caller can't see by design:
- a link's group, before joining;
- the invitee's blocks, connections and settings;
- other devices' key packages.

Each still checks membership or the admin role first. (Commit 260bd4f's message said
"every remaining one is a write"; that overstated it, and this is the accurate account.)

**SAST triage (first CI run of the community rulesets, 12 findings):**
- 4 × `unsafe-usage`: the sky-mls C ABI and the tests that call it. `unsafe` is required
  at an FFI boundary. Each block has a SAFETY note, and the ABI is property-tested; they
  are marked `nosemgrep` with the reason.
- 8 × `args`: the rule warns against trusting `argv[0]`. The server reads only operator
  subcommands from `argv[1..]`, so this is a false positive, excluded by name in CI.

**Testing:** standby takeover; range limits; the version gate (old, garbage, newer,
missing); headers; security.txt; operator sign-out; group RLS (outsiders see nothing,
members don't see admin lists, no write without elevation, the setting is restored);
semgrep rule fixtures.

## ADR-026: Received photos, GIFs and WebP are re-encoded in the Rust core
**Context.** Phase 11 added re-encoding of received photos (§25.5). A crafted image then
never reaches the phone's native decoder, the usual route for "zero-click" image
exploits. The first version used jpeg-js. It measured 1,275 ms for a 2048 × 1536 photo
under V8 and would be slower on Hermes. GIFs and WebP arrive as the *sender's* bytes,
sealed like photos, and were only type-checked before going to the platform decoder.

**Decision.** Both move into the `sky-mls` core.

`jpeg_reencode`:
- uses the pure-Rust `jpeg-decoder` 0.3 and `jpeg-encoder` 0.7;
- rejects images over 4.3 MP from the header, before any pixel is decoded, with a
  decoding-buffer cap behind that;
- outputs a fresh baseline JPEG with no metadata segments.

`anim_reencode`:
- takes a GIF (`gif` 0.14) or a WebP (`image-webp` 0.2, still or animated) and always
  outputs a fresh GIF;
- copies GIF frames losslessly in indexed form, checking every pixel index against the
  palette and every frame against the canvas;
- quantises WebP frames (NeuQuant, speed 20);
- drops comments, application extensions and metadata;
- limits: 4 MB input, 1024 px a side, 500 frames, 100 M decoded pixels in total.

Without the core (web preview, tests), photos fall back to jpeg-js with the same cap,
and GIF/WebP keep only the type check. Any failure is a refusal: the item shows as
"Expired or unavailable".

**Measured** on x86-64 (release builds):

| Input | Time |
|---|---|
| JPEG 2048 × 1536 | 85 ms |
| GIF 480 × 270, 60 frames | 106 ms |
| Animated WebP 480 × 270, 30 frames | 238 ms |

**Still reaching the platform decoder.** Stickers (bundled in the app), avatars (drawn
from configs, ADR-007), and images the user picks themselves.

**Tests.**
- `native/sky-mls/tests/jpeg.rs` and `tests/anim.rs`:
  - metadata and extensions dropped, and GIF pixels identical after re-encoding;
  - still and animated WebP become GIF;
  - refused: garbage, truncated input, oversize input, a lying header, a lying WebP
    canvas, frames outside the canvas, palette overflow, too many frames.
- Property tests with random corruption (`tests/properties.rs`).
- `__tests__/reencode.test.ts`: the core is preferred, refusals propagate, and the
  fallbacks work.

## ADR-027: Root, jailbreak and hooking checks warn and never block

**Context.** OWASP MASVS-RESILIENCE asks apps to detect a compromised platform. On a
rooted or jailbroken phone, or with Frida or Xposed injected into SKY, other code can
read SKY's decrypted messages and keys while the app is unlocked. That is outside what
encryption can protect.

**Decision.** A local Expo module, `modules/sky-device`, reports heuristic signals:
- Android: an `su` binary, Magisk files, a system signed with test keys, a userdebug or
  eng build, and Frida, Gadget, Xposed, LSPosed or Substrate in `/proc/self/maps`.
- iOS: jailbreak files (rootful and rootless, `/var/jb`), a write outside the sandbox,
  and hooking libraries among the loaded dyld images. Nothing in the simulator.

The privacy dashboard shows a warning only when a check fires. The warning says what
was found, that SKY still works, and that the checks are hints, not proof. SKY never
blocks, never sends the result anywhere, and asks for no permission.

**Why not block.** Every one of these checks can be hidden from by whoever controls the
phone, so blocking would stop honest people (custom ROMs, developers) and not
attackers. The honest value is telling someone their phone can't keep SKY's promises.

**Same module.** `excludeFromBackup(path)` marks the SQLCipher directory excluded from
iCloud and Finder backups on iOS when the database opens (MASVS-STORAGE). The database
is already useless without its `ThisDeviceOnly` Keychain key, but now it also stays off
Apple's servers. On Android it is a no-op: `allowBackup=false` already covers it.

**Tests.** `__tests__/deviceIntegrity.test.ts` covers the wording: unknown signals are
ignored, a missing answer is "unknown", never "safe". The native checks compile in CI
(Android and iOS); they have not been run on a rooted or jailbroken phone yet.

## ADR-028: Key transparency gossip between contacts

**Context.** ADR-024's phone-side checks catch a split view (two signed roots for one
epoch) only when the same phone sees both. A server that consistently shows Alice one
log and Bob another would go unnoticed until an outside auditor compared.

**Decision.** Contacts compare. Once a day, after a contact's KT check verifies, the
app sends that contact its newest signed head (`{epoch, root, signature}`) as a `kth`
message. The message is Signal-encrypted, sealed where possible, and never urgent, so
it never triggers a push. On receipt:
1. The core's `kt_head` op checks the head's signature against the pinned head-signing
   key (strict Ed25519). Anything else is ignored, so a contact can't forge an alarm.
2. If this phone holds a head for that epoch (the newest, plus the last 32 by epoch):
   - same root: consistent;
   - other root: a split alert. Both signed heads are kept as evidence: together they
     prove the server signed two different logs.
3. If the epoch is newer than anything seen, it is adopted. A server that later shows
   this phone an older epoch is then caught as a rollback, and a different root for
   that epoch as a split.

`kth` is refused inside a sync from one's own devices and is never stashed into locked
chats.

**Limits.**
- Only contacts gossip. Someone with no contacts, or whose contacts all see the same
  fork, depends on auditors.
- Gossip reveals nothing new to the relay: heads are public, and the envelope is
  encrypted like any message.
- The server learns that two connections exchanged a message, which it already knew.

**Tests.**
- `native/sky-mls/tests/kt.rs`: `kt_head` accepts the real signature; refuses another
  root, another key and bad arguments.
- `__tests__/kt.test.ts`: consistent, split with evidence, older epochs compared,
  adopt-then-rollback, adopt-then-split, forged and malformed heads ignored.
- `__tests__/ktGossipWire.test.ts`: wire round-trip and refusals.

## ADR-029: iOS build in CI

**Context.** Until Phase 12, no Swift in SKY had ever been compiled (ADR-017, ADR-023).

**Decision.** A macOS workflow (`.github/workflows/ios.yml`) runs these steps:
1. Builds the Rust core for `aarch64-apple-ios` and `aarch64-apple-ios-sim` into
   `SkyMlsCore.xcframework` (`scripts/ios-core-xcframework.sh`).
2. Runs `expo prebuild` and `pod install`.
3. Builds the app for the simulator (Release), then launches it there and checks it
   stays up.

Running it found the following, and each item was fixed:
- **Xcode.** Expo SDK 58 needs Xcode 26.4 or newer. The macos-15 image stops at 26.3,
  where Expo's own ExpoModulesJSI fails to compile. Moved to macos-26 (Xcode 26.6),
  with an explicit version check.
- **LibSignalClient version.** iOS now uses v0.86.7. Its podspec checks the downloaded
  prebuilt FFI against `LIBSIGNAL_FFI_PREBUILD_CHECKSUM`. Signal-iOS never pinned
  0.86.5, so no checksum from Signal exists for it. 0.86.7's is taken from Signal-iOS's
  Podfile (commit d3fb2763eb) and set by `app.plugin.js`. Android stays on 0.86.5 and
  the tests on 0.86.6: one 0.86 line, one wire format.
- **SignalFfi search path.** LibSignalClient's Swift module imports its C module
  `SignalFfi`, but LibSignalClient sets the search path only for its own target.
  `SkySignal.podspec` adds it for itself and, through `user_target_xcconfig`, for the
  app target, which imports SkySignal through Expo's module provider.
- **Swift fixes.** A `try` on the non-throwing `PublicKey.seal`, and a function exposing
  a private type.

**Open.** With those fixed, every target compiled and the final link failed. The step
printed only "linker command failed", so the exact cause wasn't captured. The likely
cause is that two Rust static libraries, SKY's core and Signal's `libsignal_ffi.a`, both
define the Rust runtime's unmangled `rust_eh_personality`; `nm` on the core confirms it
exports that symbol. The script now merges each slice into one relocatable object
(`ld -r`) that exports only `sky_mls_call` and `sky_mls_free`, and checks that nothing
else is visible.

That run never started: GitHub refused macOS jobs because the account's spending limit
was reached. After the repository went public, the merge step itself needed two fixes
on Xcode 26:
- `ld -r` now passes `-platform_version` (`ios` or `ios-simulator`, minimum 16.4, the
  pods' minimum), and the Rust core is built for that minimum;
- the symbol check reads no embedded LLVM bitcode (`nm --no-llvm-bc`). Rust's prebuilt
  runtime objects carry bitcode from a newer LLVM than Xcode's, which Xcode's tools
  can't parse. Removing it with `bitcode_strip` failed on Xcode 26, and the linker
  ignores it anyway.
The run with both fixes was cancelled after waiting for a Mac (GitHub had a shortage of
macOS arm64 runners), so whether the app links is still unverified. The workflow is manual-only until the build passes and billing allows;
then the path and weekly triggers go back. The job now prints the linker's own message
if it fails.

## ADR-030: MLS device keys in the key transparency log

**Context.** The server decides which devices an account has, and so which key packages
an admin's phone adds to a group. A malicious server could invent a device for Bob,
with a key it controls, and have it added to Bob's groups: a "ghost member" that MLS
would accept, because its credential says `sky:bob:<device>`. Key transparency covered
only identity keys (ADR-024).

**Decision.** The log holds, under the label `mls:<username>`, the set of MLS signature
keys (Ed25519) of the account's live devices.
- **Format** (`sky-kt`): `Entry::MlsDevices`, sorted with no repeats, at most 16 keys, one
  canonical encoding. The verifier binds entries to labels: identity keys only under a
  username, device keys only under `mls:`, tombstones under both. A server that serves
  one kind under the other's label gets `bad_value`. Usernames can't contain `:`, so
  the labels never collide.
- **Publishing** (server): the set is re-queued whenever it changes:
  - a device registers its MLS key with its first key packages;
  - a device is removed or signs out;
  - the account is recovered (the lost devices drop out);
  - the account is deleted (tombstone).
  The backfill covers accounts from before this change.
- **Lookups:** `GET /v1/kt/lookup/{username}/devices`, for myself, a connection, or
  someone I share a group with (whose devices get added to my groups). Anyone else gets
  the same 404 as an unknown username. `GET /v1/kt/history/devices` gives every version
  of my own set.
- **Core:** reports each member's signature key in group summaries (`member_keys`), in
  commits (`added_keys`), and for a key package before it's added (`key_package_info`,
  which checks the package's signature first).
- **App** (`GroupEngine`, `KeyTransparency.checkDevices`):
  - Before adding devices, each key package's owner and key are read. A package whose
    owner isn't the one the server named is skipped. One whose key isn't logged is not
    added, and the chat says so once. A pending one (not published yet) waits for the
    next sync. If the phone can't check (no pins, no core, offline), it adds as before.
  - Devices someone else added, and everyone present when I join, are checked in the
    background. An unlogged one gets a warning in the chat.
  - A key that's missing gets two minutes' grace (a device that just registered),
    then counts as unlogged with an alert.
  - My own key must be in my logged set within the hour, and the key-log screen shows
    how many device keys are logged for me, to compare with my linked devices.

**Limits.**
- The roster isn't logged. The server can still add a real account to a group's member
  list; members see the list, and MLS adds of anyone not on it are flagged (ADR-023).
- A logged ghost device is still possible if the server publishes it. It then shows in
  the owner's logged count and history, and is permanent evidence. The owner has to
  look; there's no automatic comparison with the device list, because that list comes
  from the server too.
- The log shows the number of an account's group devices over time to those allowed
  to look it up.

**Tests.**
- `native/sky-kt/tests/verify.rs`: device sets logged and versioned, label binding,
  one encoding.
- `native/sky-mls/tests/flows.rs` and `tests/kt.rs`: keys reported by
  `key_package_info`, commits and summaries; `kt_lookup` on a device entry.
- `server/tests/api.rs` (`mls_device_keys_are_logged_…`): logging on registration,
  removal and deletion; lookups for connections and group co-members only.
- `__tests__/kt.test.ts`: logged, unlogged after grace, a fresh lookup past a stale
  cache, rollback and split on device answers, self-check.
- `__tests__/groups.test.ts`: added only when logged or uncheckable, refused with one
  warning, pending waits, foreign key packages skipped, others' unlogged adds flagged.

## ADR-031: Signed membership approvals for groups

**Context.** The server keeps each group's member list. Admins' phones add the devices of
everyone on it (ADR-023), so a malicious server could put a real account on the list and
an honest admin's phone would let that account read the group. ADR-030 stopped invented
devices, not real accounts.

**Decision.** An admin's phone adds someone new only with one of these.
- **An approval** signed by an admin's device with its MLS signature key:
  `SKY-gauth-v1|add|<group>|<username>|<device identity>|<epoch>|<time>`. It is made when
  an admin invites someone, approves a request, or taps "Approve and add".
- **A link proof.** Creating an invite link signs the link's public key:
  `…|link|<group>|<device identity>|<epoch>|<public key>|<expiry>|<use limit>`. That key is derived
  from the secret in the link, which the server never sees (as with the preview key,
  ADR-023). Joining signs `…|join|<group>|<username>|<public key>|<time>` with it.

**Checks.** Before adding someone who has no device in the tree yet, the phone requires:
- the signing device is in the MLS tree, with the key the tree has for it;
- its account is an admin on the roster;
- the approval names this group and this person;
- it's under 30 days old, and not more than 5 minutes in the future;
- for a link, the join came before the link's expiry.
Approvals that fail are ignored, and the person is named in the chat once.

**Signing.** The core signs only payloads with the `SKY-gauth-v1|` prefix, up to
1,024 bytes (`sign_auth`). MLS signs labelled, length-prefixed structures, so these
can't be confused with anything MLS accepts.

**Storage.** The server stores approvals as opaque text (`group_auths`, migration 0016):
at most four per person per group, readable by admins only. A link's signed key is
stored with the link and given to whoever resolves it.

**Removal.** Each approval names the group's epoch when it was made. When someone
leaves the tree and the roster confirms they're gone, the phone notes the epoch, and
older approvals stop counting, so the server can't replay them to put that person back.

**Renewal.** Admins' phones re-sign approvals for current members once a week, up to
20 per sync. Then someone who loses every device can still be added back when their
new device registers.

**Limits.** The first three were closed by ADR-032:
- ~~Roles are the server's word~~: phones keep their own admin list.
- ~~Phones not in the group at a removal don't know of it~~: removals travel in the
  group state.
- ~~Link revocation and use limits are server-only~~: the limit is signed, phones count
  and revoke too.
- Members added before this change are already in the tree and unaffected. Pending
  invites from before need an admin's "Approve and add".

**Tests.**
- `__tests__/groups.test.ts`: forged, tampered, non-admin, out-of-tree, stale and
  future approvals refused; link proofs; replay after removal; renewal; signing before
  invite and approve; approve-and-add.
- `native/sky-mls/tests/flows.rs`: `sign_auth` signatures check against the tree's key,
  and other payloads are refused.
- `server/tests/api.rs`: approvals are admin-only, bounded, and only the newest kept;
  link keys and join proofs are stored.

## ADR-032: Group state on the phones (roles, removals, links)

**Context.** After ADR-031, three facts phones relied on still came from the server
alone:
- who the admins are, so a server working with a member could make that member an
  admin whose approvals count;
- who was removed, if a phone wasn't in the group at the time;
- whether a link was revoked or used up.

**Decision.** Each phone keeps, per group, its own:
- admin list;
- removal epochs;
- revoked link keys;
- for each link, who joined with it.
These are kept in the encrypted database (`mls/notes/v1`). Admins' phones send them to
the group inside MLS as a `gstate` message:
- after each change (role, removal, revocation, adding people);
- once a week, for phones that missed one.

**Rules.**
- **Accepting state.** A phone applies a `gstate` only if MLS authenticates its sender
  as an admin on the phone's own list (or as myself). The new admin list replaces the
  old one. Removals take the later epoch, and revocations and uses add up.
- **First admin list.** A phone takes its first list once from the member list: when it
  creates the group (just me), when it joins, or for a group from before this change.
  After that, only state messages change it.
- **Server mismatch.** If the server shows an admin the phone doesn't know of, the chat
  says so once, and that person's approvals and admin messages (name, timer, state)
  don't count.
- **Order of changes.**
  - Making or removing an admin: the group hears it before the server changes its
    list. If the server refuses, the previous list is sent again.
  - Revoking a link: the group hears it before the server deletes the link.
- **Links.**
  - The creating admin signs the link's use limit (`…|<expiry>|<max>`).
  - Admins' phones refuse join proofs for revoked links, and beyond the limit counted
    across the shared `used` lists.
  - Expiry was already signed (ADR-031).
- **Group messages in 1:1 chats.** `gmeta` and `gstate` arriving in a 1:1 chat are
  ignored.

**Limits.**
- A phone that joins trusts the server's member list for its first admin list (trust on
  first use). A server working with a member can make that member an "admin" for
  people joining from then on, but not for phones already in the group, which say so.
- Two admins changing roles at the same moment: the later state wins.
- Use limits are counted on each phone from the shared lists: two admins' phones adding
  people at the same moment can go over by the number of admin phones.
- A phone that misses state messages for a while uses its older state until the weekly
  resend.

**Tests.** `__tests__/groups.test.ts` (group state on the phones):
- strict parsing;
- a made-up admin is named, and their approvals refused;
- promotion from an admin is accepted, but self-promotion is not;
- a removal learned from another admin stops old approvals;
- revoked and used-up links;
- the group hears changes before the server.
Mutating the engine's admin, removal or revocation checks makes these tests fail.
`signed_membership_approvals_are_kept_for_admins_only` (server) covers the link keys in
the admin roster.

## ADR-033: Incognito keyboard on Android

**Context.** Android keyboards learn from what's typed: personal dictionaries,
suggestions, and some sync typing history to the cloud. In SKY that would include
messages, PINs and recovery keys.

**Decision.** Every text field in SKY sets
`EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING`.
- React Native's `TextInput` has no prop for it, so an autolinked activity listener
  (`modules/sky-device/android/.../IncognitoKeyboardPackage.kt`) adds the flag to
  whichever `EditText` gains focus, then asks the keyboard to read the field's options
  again (`InputMethodManager.restartInput`).
- It covers every field: messages, search, PINs, recovery keys, names.

**Limits.**
- It's a request: Gboard, SwiftKey and Samsung's keyboard honour it, but a keyboard
  can ignore it.
- Fields are flagged when they get focus. A keyboard that already learned from text
  before this change keeps what it learned.

**Tests.** CI checks that the generated `ExpoModulesPackageList` registers the package.
The keyboard behaviour itself is a device test (D-15 in `docs/security/DEVICE_TEST_PLAN.md`).


## ADR-034: Media in groups, and video

**Context.** Photos, voice notes, files and GIFs worked only in 1:1 chats: a server blob
belongs to one recipient. Videos weren't supported anywhere. Phone videos carry GPS
position, device model and capture time, and sometimes whole metadata tracks.

**Decision: group media.**
- Group attachments are their own object (`group_blobs`, migration 0017). Each is
  encrypted on the phone with its own key; the key travels inside the MLS message, so
  only group members' phones can read it. The server stores ciphertext.
- Any current member may open one. Leaving or being removed ends access at once.
- View limits are counted per member, in one atomic step. The sender can't open a
  view-limited attachment (as in 1:1).
- Tickets carry their own label (`SKY-v1|group-blob-ticket|`): a group ticket never
  opens a 1:1 blob, or the reverse.
- Quota counts 1:1 and group attachments together.

**Decision: video.**
- Picked with the system picker (no permission). MP4, 3GP and QuickTime files up to
  15 MB and 10 minutes.
- Before encryption, `src/features/media/mp4.ts` walks the box tree with strict bounds:
  - every metadata box (`udta`, `meta`, `uuid`/XMP, unknown boxes) becomes a same-size
    `free` box of zeros, so no chunk offset moves and the video still plays;
  - creation and modification times in `mvhd`, `tkhd` and `mdhd` are zeroed;
  - tracks that aren't video or audio are removed and their samples zeroed;
  - bytes after the last box (vendor trailers) are dropped;
  - fragmented files, unknown codecs, bad sizes, deep nesting and files with no
    video track are refused.
- The receiver runs the same check on the decrypted bytes before the phone's player
  sees them. A hostile sender can't reach the platform parser with an arbitrary file.
- Nothing is downloaded or decoded until the video is tapped (no preview frame).
  Playback uses a private cache copy, deleted when the player closes and at startup.
  No picture-in-picture, background playback or "now playing" card.

**Limits.**
- This is a container check, not a re-encode. Unlike photos (ADR-026), the codec
  bitstream goes to the platform decoder. On Android, media decoders run in a
  separate, restricted process (mediacodec), and SKY plays nothing without a tap.
- No in-app trimming or compression: larger videos are refused with a clear message.
- Anyone can film their screen.

**Tests.** `group_media_is_for_current_members_with_views_counted_per_member` (server):
membership, per-member views, ticket binding, removal and take-back. DAST covers the new
endpoints (BOLA). `__tests__/mp4.test.ts` uses real ffmpeg-made videos: GPS, make and
capture time removed; a subtitle track removed and its text zeroed; the result is
idempotent; fragmented files, unknown codecs and bad sizes are refused; random
corruptions never throw. Cleaned files were checked with ffmpeg: they still decode,
with no location or device tags. Device test D-16.

## ADR-035: Group receipts and typing, and group crash recovery

**Context.** Groups sent no read receipts or typing at all (Ghost Mode by default).
A phone that lost or fell behind on its MLS state for a group stayed stuck: the server
still listed its device as in the group, so no one added it back.

**Decision: receipts and typing.**
- Per group, my choice, off by default: "Share read receipts and typing".
- When on, both go inside MLS as ordinary group messages (`read` with message ids,
  and a bare `typing`). The server can't tell them from other messages.
- Reciprocal: only while it's on do I see others'. Receipts from my own devices
  don't count. A typing signal older than 6 seconds (queued while offline) is dropped.
- My messages show "read by N". Presence ("active now") is never sent in groups.

**Decision: crash recovery.**
- The last MLS state that loaded at startup is kept as a backup in the encrypted
  database. If the current state can't be read, the backup is loaded: it keeps the
  device key and the groups, possibly a few epochs behind.
- A phone that the server lists as in a group, but that has no state for it or is
  behind after processing everything queued, checked twice a minute apart, forgets its
  copy and calls `POST /v1/groups/{id}/rejoin`. That marks its leaf (migration 0018):
  the roster lists it as stale, so any member's phone removes the old leaf, and as not
  in the group, so an admin's phone (or one of my other devices) adds it back with a
  fresh key package. The usual checks apply: approvals (ADR-031) and KT (ADR-030).
- Only for my own device, only while I'm a member and it's a leaf; rate limited.
- If even the backup is unreadable, the device key is gone. The server keeps the
  pinned key (ADR-030), so the phone can't quietly rejoin under the same device: it says
  so in each group and asks the person to link the phone again as a new device.

**Limits.**
- Messages sent while a phone was out of the group can't be read there (MLS forward
  secrecy; by design).
- Turning sharing on tells the group when you read, which is the point; turn it off
  and they stop at once.

**Tests.** Server: `a_device_that_lost_its_group_state_rejoins_and_reads_again` (real
OpenMLS cores: forget, rejoin, stale removal by a non-admin, re-add by the admin, read
and write again; a changed device key is refused; removing a healthy device still is).
DAST covers the rejoin endpoint. App: reciprocal receipts survive roster refreshes;
rejoin happens only after two checks a minute apart, never for a device not yet added,
and once; a stuck phone that catches up in time doesn't rejoin; an unreadable state
falls back to the backup; a lost device key is reported once. Mutating the two-check
rule, the not-yet-added check or the backup fallback makes these fail. Device test D-17.
