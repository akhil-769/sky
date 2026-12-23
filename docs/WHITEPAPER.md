# SKY: security whitepaper

Version 0.11 (Phase 11), December 2026. **SKY has not yet been independently audited.**
This paper describes what is built and tested in this repository. Anything not yet done
is marked as such. Where it differs from the code, the code is right; please report the
difference.

## 1. Goals and non-goals
SKY is a messenger that collects as little as it can. You register with a username, not
a phone number or email. Everything you send is end-to-end encrypted, and the server is
designed to learn as little as it can about who you talk to.

**SKY aims to protect:**
- message, media and file content;
- your contacts and address book (never read);
- your location (never collected);
- your IP address, if you choose Network Protection;
- your data on the phone against someone who has it but not your PIN.

**SKY doesn't claim:**
- anonymity;
- protection on a compromised phone;
- hiding the social graph from the server (see §8);
- being "unhackable".

## 2. Building blocks
SKY writes no cryptographic primitives or protocols. It uses:

| Purpose | Library | Algorithms |
|---|---|---|
| 1:1 messages | libsignal 0.86 (apps), 0.110 (server, certificates only) | PQXDH (X25519 + ML-KEM), Double Ratchet, sealed sender |
| Groups | OpenMLS 0.9 (Rust core) | MLS, RFC 9420; `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` |
| Key transparency | Meta's AKD 0.13 (WhatsApp configuration) | VRF, Merkle-Patricia proofs, Ed25519-signed epochs |
| Device identity | `@noble/curves` | Ed25519 |
| Local database | SQLCipher | AES-256, key held in the Android Keystore / iOS Keychain |
| PIN-derived keys | Argon2id (19 MiB, t=2, p=1) | with NaCl `box` (X25519, XSalsa20-Poly1305) |
| Attachments | tweetnacl `secretbox` | XSalsa20-Poly1305, a fresh key per file |
| Received images | `jpeg-decoder`, `gif`, `image-webp` (pure Rust) | decode and re-encode |
| Transport | TLS 1.3 (Caddy) | certificate pinning to ISRG roots in the apps |

## 3. Identity and devices
- **The device key.** Each install creates an Ed25519 key from the OS CSPRNG and keeps
  it in the keystore. Signing in is challenge-response: the server issues a nonce, the
  device signs it, and the server returns opaque tokens and stores only their hashes.
- **Tokens.**
  - Access tokens last 15 minutes.
  - Refreshing needs a fresh signature from the device key.
  - Reusing a refresh token revokes the session (ADR-011).
- **Bound keys.** The Signal identity key, the key-exchange key and the MLS signature key
  are each signed by the device key, and the server checks those signatures before
  publishing them.
- **Linked devices.** Up to 5. Linking passes keys through a one-time encrypted
  hand-over that the server can't read (ADR-018).
- **Recovery.**
  - A recovery key: the server stores an HKDF-derived verifier.
  - An optional registration-lock PIN: Argon2id on the phone, then Argon2id again on
    the server.
  - The server applies backoff that strangers can't trigger (ADR-009).

## 4. Messaging
**1:1** (ADR-017, ADR-018):
- Standard libsignal sessions. Prekeys: 100 classical and 20 ML-KEM one-time keys, plus
  last-resort keys; the signed prekey rotates every 2 days.
- **Sealed sender.** Most envelopes carry no sender: the sender's identity is inside the
  encryption, with a 24-hour certificate from the server. Per-contact access keys stop
  strangers from sending sealed messages.
- **Identified messages.** The first messages before access keys are exchanged go
  identified. So do receipts and typing indicators, which Ghost Mode needs.
- **Safety numbers.** They can be compared in person, and a key change has to be
  approved before you send again.

**Groups** (ADR-023):
- MLS with the server as the delivery service: it orders commits and fans out
  ciphertext.
- Group names, pictures and messages are inside MLS.
- Removed members and revoked devices are cut off at the next epoch.
- Clients check each commit's added members against the roster and warn about
  unexpected readers.
- Group senders are not sealed.

**Expiry.** Every message has a time-to-live between 5 seconds and 7 days. The server
deletes envelopes when they're delivered or expire. Phones delete expired messages, and
an expired message is never transferred to a new device.

## 5. Key transparency
(ADR-024, ADR-028, ADR-030)
- **What is logged.** Every username's identity key goes into an AKD directory, and
  so does the set of MLS signature keys of the account's devices (under
  `mls:<username>`). Each epoch's root is signed with Ed25519.
- **What the app checks.**
  - The key it uses for a contact is the one in the log, with a lookup proof.
  - Its own key's full history (self-monitoring), so it notices a key it didn't publish.
  - The signing and VRF public keys are pinned in the app.
  - Groups: a device is added only if its MLS key is logged for its account; devices
    others add, and everyone present at join, are checked, with a warning in the chat
    if one isn't. Its own device key must be logged, and it shows how many are.
  - Gossip: contacts swap signed heads inside encrypted messages once a day. Two signed
    roots for one epoch are proof of a split view, kept as evidence.
- **Limits.** Someone with no contacts, or whose contacts all see the same fork,
  depends on outside auditors. Rosters aren't in the log; instead, admins' phones add a
  new person only with an admin's signed approval or an invite-link proof (ADR-031),
  and keep their own admin list, removals and link revocations, shared by admins inside
  MLS (ADR-032).

## 6. Media
- **Sending.** Photos are re-encoded on the phone and EXIF/GPS is stripped.
- **Storage.** Every attachment is encrypted with a fresh key that travels inside the
  end-to-end encrypted message. The server holds an opaque blob until it expires.
- **View limits.** Counted by the server with signed tickets (ADR-019).
- **Receiving.** Photos, GIFs and WebP are decoded by memory-safe Rust decoders with
  size limits and re-encoded before the platform decoder sees them. This closes the
  usual "zero-click" image route (ADR-026).
- **Files.** Checked to be the type their name claims before opening.

## 7. On the phone
- **Storage.**
  - Messages, contacts, keys and settings are in SQLCipher.
  - `allowBackup=false` on Android.
  - No analytics, ads or crash reporting.
  - OTA updates are off, so the code that runs is the code in the store build.
- **Permissions.** None at install. Each is asked for when the feature is used, after
  SKY explains why.
- **App PIN, locked chats, Vault** (ADR-021). Locked spaces are sealed with keys derived
  from the PIN (Argon2id), not merely hidden behind a screen. A decoy PIN opens a
  separate space. Lockouts escalate, and wiping is optional.
- **Screenshots.** Blocked on Android (FLAG_SECURE) in sensitive screens. The iOS
  app-switcher snapshot is blurred, and screenshots there are detected and announced.
- **Network Protection.** An optional route through Tor (Orbot) or your own proxy. It
  fails closed, and Android only for now.

## 8. What the server knows
The server **stores**:
- accounts (username, optional profile);
- public keys and devices;
- the social graph (connections, blocks, groups and members), because it enforces who
  may message whom;
- encrypted messages until they're delivered;
- security events and reports for 90 days.

It **doesn't store** IP addresses, presence or last seen, message content, contacts or
analytics. Logs carry only route templates, status codes and timings, and a test fails
if a token, key, username, message or IP appears in them.

It **can observe live**:
- when you're connected;
- envelope sizes (padded to 256 bytes);
- recipients;
- group senders;
- who looks up whom in key transparency.

The full inventory is in `docs/PRIVACY.md`.

## 9. Server hardening
(ADR-008, ADR-016, ADR-025)
- **Code and queries.** Rust (axum, sqlx); every query is parameterised.
- **Row-level security.** A second layer: a bug in one handler can't read another
  account's rows without explicit, scoped elevation.
- **Limits.** Per-IP, per-range and per-account rate limits; body size limits.
- **Responses.** Security headers and `security.txt`.
- **Operations.** A minimum app version gate, operator sign-out for incidents, and one
  active instance with a standby.
- **Push payloads** are encrypted per device and carry no names or text (ADR-022).

## 10. How it's tested
Every claim above points to tests, listed in `docs/security/VERIFICATION.md`:
- **Server.** 63 integration tests against real PostgreSQL. A DAST sweep of the OWASP
  API Top 10 runs against the live binary in CI. A load test found and fixed a
  connection-pool deadlock (`docs/PERFORMANCE.md`).
- **Cores and app parsers.** Unit and property tests with random corruption.
- **Static analysis.** semgrep with SKY's own rules, clippy and eslint.
- **Secrets.** Scans of git history and the production bundle.
- **Dependencies.** cargo audit, plus an npm audit gate with expiring triage.
- **Release build in CI.** R8 and Hermes are checked, the manifest flags and certificate
  pins are verified in the built APK, and MobSF scans it.

**Not done yet:**
- an independent crypto audit (`AUDIT_BRIEF.md`) and a penetration test
  (`PENTEST_SCOPE.md`);
- tests on physical phones (`DEVICE_TEST_PLAN.md`);
- an iOS build;
- app attestation;
- a bug bounty (`BUG_BOUNTY.md`, after launch).

## 11. Reporting
See `SECURITY.md`. Transparency reports will follow
`docs/TRANSPARENCY_REPORT_TEMPLATE.md` every six months after launch.
