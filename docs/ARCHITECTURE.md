# SKY — Architecture

Status: **Phase 1 (product design & interactive prototype)**. This document describes
the target architecture and marks what exists today. See `PHASES.md` for the roadmap
and `security/` for the threat model and decision records.

## 1. Principles that shape the architecture

1. **The server is untrusted.** It relays ciphertext, stores the minimum, and must not be
   able to read messages, forge identities unnoticed, or learn presence.
2. **The client enforces nothing alone** that affects other people: expiry, view limits,
   Vibe consent, group membership and permissions are re-checked on the server.
3. **No homemade cryptography.** Only audited libraries (libsignal, an MLS implementation,
   platform keystores, Argon2id).
4. **Honest surfaces.** Every unbuilt feature says so in the UI (`PhaseSheet`, `Tag`).

## 2. Stack

| Layer | Choice | Why |
|---|---|---|
| App | React Native 0.88 · Expo SDK 58 · TypeScript (strict) | One codebase for iOS/Android; Expo config plugins + **development builds** for native crypto, push, camera and Tor modules. |
| Navigation | Expo Router (file-based, typed routes, protected groups) | `onboarding/` and `(app)/` are guarded by `Stack.Protected`. |
| Animation | Reanimated 4 | UI-thread animations; `useReducedMotion` + app override. |
| Graphics | react-native-svg | Avatars, stickers, QR, wallpapers are drawn, not shipped as images. |
| Randomness | `expo-crypto` → OS CSPRNG | The only RNG used for codes/keys (`src/lib/random.ts`). |
| Client crypto | `@noble/curves` (Ed25519), `@noble/hashes` (SHA-256, HKDF, Argon2id) | Audited, dependency-free, constant-time JS. No homemade primitives. |
| Secure storage | `expo-secure-store` (Keychain / Android Keystore), `WHEN_UNLOCKED_THIS_DEVICE_ONLY` | Device key and refresh token only. Never AsyncStorage or files. |
| Tests | Jest (`jest-expo`) | Domain rules are pure functions with unit tests. |
| Backend | **Rust** · axum 0.8 · sqlx 0.9 (static SQL only) · PostgreSQL 16 with row-level security | `server/`. ADR-008. WebSockets, object storage and KMS arrive with the phases that need them. |
| 1:1 E2EE (planned) | **libsignal** (X3DH/PQXDH + Double Ratchet, sealed sender) | Audited, forward secrecy + post-compromise security. See ADR-002. |
| Group E2EE (planned) | **MLS (RFC 9420)** via OpenMLS with UniFFI bindings | Efficient member add/remove with key updates. |
| Local DB (planned) | SQLCipher, key in Android Keystore / iOS Keychain (Secure Enclave-wrapped) | Phase 4. |

## 3. Client module map (`src/`)

```
app/                      Routes only (Expo Router). No business logic.
  onboarding/             Welcome → username → identity → SKY Self → recovery → PIN → Ghost → theme
  (app)/(tabs)/           chats · people · stickers · settings  (custom floating TabBar)
  (app)/chat/[id]         1:1 and group chat
  (app)/vibe/[id]         Remote Vibe composer (modal)
  (app)/personality/[id]  Per-chat personality editor
  (app)/…                 qr, pairing, requests, new-group, ghost, privacy, vault, locked,
                          appearance, permissions, self
  onboarding/restore      Restore on a new phone (recovery key + Registration Lock PIN)
  (app)/scan, add/[token] Scan or paste a SKY QR; sky://add/… deep link (preview first)
features/                 Domain modules — pure logic first, UI components second
  identity/               device key (Ed25519), SKY ID fingerprint, recovery/PIN verifiers,
                          session engine (challenge signing, single-flight refresh),
                          typed server API, username rules, account sheets
  messaging/              types, expiry rules, previews, MessageBubble, VibeWave
  ghost/                  Ghost Mode policy (single source of truth for visibility)
  vibe/                   patterns, consent/cooldown check, local preview
  avatar/                 SKY Self config schema + sanitiser, SVG renderer, creator UI
  stickers/               original typographic sticker pack
  safety/                 request filters
  onboarding/             onboarding draft (memory only)
state/                    In-memory app state. Replaced by encrypted DB in Phase 4.
storage/                  OS keystore wrapper: the only persistent storage today
net/                      HTTP transport to the SKY server (JSON, timeout, no cookies)
ui/                       Design system: tokens, themes, ThemeProvider, components
lib/                      base32, secure random, time helpers
data/                     Sample conversations for the prototype
```

Planned additional modules (kept separate as the spec requires): `crypto/` (libsignal +
MLS bindings), SQLCipher under `storage/`, WebSockets, pinning and proxy/Tor under `net/`,
`push/` (FCM/APNs registration, content-free wake-ups), `media/` (EXIF stripping,
per-file keys, secure temp files).

### Data flow (target)

```
compose ─▶ encrypt (libsignal / MLS) ─▶ WebSocket (TLS 1.3, pinned) ─▶ relay queue
                                                                        │
recipient device ◀─ fetch + decrypt ◀─ content-free push wake-up ◀──────┘
        │
        └▶ SQLCipher DB (expiresAt fixed at send time) ─▶ local expiry sweeper
```

Expiry is computed from **send time** on every device and the server; reading never
resets it. The server deletes queued ciphertext at expiry even if undelivered.

## 4. Phase 2 reality

- **Identity is real.** The phone makes an Ed25519 device key from the OS CSPRNG. The
  private half lives only in the OS keystore. The server stores the public key and
  checks a signature over a single-use challenge for registration, sign-in, token
  refresh and recovery.
- The **SKY ID** is the key's fingerprint, computed identically on phone and server
  (shared test vector).
- **Persisted** in the keystore: device secret, device id, refresh token, cached
  username/SKY ID, current QR link. Everything else is still in memory (ADR-003): chats,
  settings and theme reset on relaunch, while the account survives. The profile is
  reloaded from the server.
- **Server-backed:** username availability, registration, directory, requests,
  connections, blocks, QR tokens, pairing codes, profile visibility, Registration Lock,
  recovery, sign-out, account deletion.
- **Still prototype** (labelled in the UI): chats and message requests use sample data
  and are not encrypted or sent; lock screens and Vault accept any PIN.
- Android: `allowBackup=false`; declares `VIBRATE` and `CAMERA` (QR scanning, asked on
  tap). Contacts, location, storage, mic and overlay are blocked. OTA updates disabled.
- **Web preview** has no keystore: identity is held in memory and lost on reload. It is
  a design preview, not a supported client.

### Identity flows

```
register   phone: key ← CSPRNG; nonce ← POST /auth/challenge
           sign("SKY-v1|register|nonce|username|pk") + HKDF(recovery key) + Argon2id(PIN, salt)?
           server: verify sig, store pk, SHA-256(verifier), Argon2id(PIN verifier) → tokens
refresh    sign("SKY-v1|refresh|nonce|b64(SHA-256(refresh))") → rotate; old token → history;
           reuse of a history token revokes the session
recover    new key; sign("SKY-v1|recover|nonce|username|newpk") + verifiers
           server: backoff check → verify → revoke all old devices/sessions/QR/pairing → tokens
```

## 5. Backend modules

Built in Phase 2 (`server/`): modules 1–6 and the recovery / Registration Lock / deletion
parts of 17. The rest are planned.

| # | Module | Notes |
|---|---|---|
| 1 | Device identity | Challenge–response auth with device keys; no passwords. Short-lived tokens bound to device keys, rotating refresh tokens with reuse detection. |
| 2 | Username discovery | Exact-match only, per-device/IP/endpoint rate limits, discoverability flag, uniform responses to blunt enumeration. |
| 3 | User profile | Stranger-visible fields controlled by the owner. No presence fields exist. |
| 4 | Connections | Requests, accept/reject, block; requests inbox. |
| 5 | QR identity | Revocable tokens; regenerate invalidates old token. |
| 6 | Pairing | 40-bit codes, 5-min TTL, single use, burn after N failures, global + per-device limits. |
| 7 | 1:1 relay | Sealed-sender envelopes; queue keyed by device; deleted on ack or expiry. |
| 8 | Groups | MLS Delivery Service: ordered handshake messages, membership authorisation. |
| 9–10 | Media / files | Encrypted blobs, per-file keys held by clients, signed short-lived URLs, server-side view counters, no public buckets. |
| 11 | Expiry | Scheduled purge jobs; expiry enforced on queue, media and metadata. |
| 12 | Push | FCM/APNs payloads carry no content or sender name. |
| 13 | Remote Vibe | Mutual-consent table, audience setting, cooldown, flood limits; status = Sent / Delivered to device. |
| 14 | Devices | Per-device identity keys, linking via QR + primary approval, instant revocation. |
| 15 | Transfer relay | Encrypted blob with a key derived on-device; server never sees the key. |
| 16 | Key transparency | Append-only verifiable log (adopt an existing design, e.g. IETF KEYTRANS / Signal's KT). |
| 17 | Account lifecycle | Recovery, Registration Lock, manual + inactivity deletion with reminders. |
| 18 | Abuse | Reports with reporter-selected decrypted messages, rate limits everywhere. |

Infrastructure targets: mTLS between services, PostgreSQL row-level security as a
second authorisation layer, parameterised queries only, KMS encryption at rest,
minimal content-free logs with short retention, separate prod/staging/dev, FIDO2 for
admin access. See `security/THREAT_MODEL.md`.
