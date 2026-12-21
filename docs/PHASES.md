# SKY — Phases & status

Work goes one phase at a time, with a review stop at the end of each.

| # | Phase | Status |
|---|---|---|
| 1 | Product design: brand, design system, navigation, onboarding, all main screens, interactive prototype | Done, reviewed |
| 2 | Identity: device keys, username service, SKY ID, QR, pairing, requests, CI security pipeline | **Done: awaiting review** |
| 3 | Messaging: real-time 1:1 over WebSockets, replies, reactions, voice notes, Ghost Mode server rules | |
| 4 | Security: libsignal E2EE, key management, safety numbers, SQLCipher, session revocation, hardening, multi-device, transfer | |
| 5 | Ephemeral: server expiry, view limits, screenshot alerts, secure media | |
| 6 | Personalisation: Alias sync, effects, GIFs, SKY Camera, avatar overlay, avatar & duo stickers, selfie assist | |
| 7 | Advanced privacy: real chat lock, decoy PIN, encrypted Vault, files, Network Protection, auto-delete | |
| 8 | Remote Vibe: FCM/APNs push, channels, consent & cooldown on the server | |
| 9 | Groups: MLS, invites, roles, group safety | |
| 10 | Key transparency, backend hardening | |
| 11 | Testing & release: MASTG/MobSF, pen test, independent crypto audit, bug bounty | |

## Phase 2 deliverables

| Deliverable | Where |
|---|---|
| Identity server (Rust, PostgreSQL + RLS) | `server/` ([README](../server/README.md)) |
| Schema with row-level security | `server/migrations/0001_identity.sql` |
| Device key, SKY ID, verifiers, session engine | `src/features/identity/`, `src/storage/secure.ts`, `src/net/api.ts` |
| Onboarding on the server, restore on a new phone | `src/app/onboarding/` |
| Directory, requests, connections, blocks | `people.tsx`, `requests.tsx`, `AccountSheets.tsx` |
| QR (rotate, share, scan, paste, deep link) | `qr.tsx`, `scan.tsx`, `add/[token].tsx` |
| Pairing codes | `pairing.tsx` |
| CI security pipeline | `.github/workflows/ci.yml`, `docs/security/DEPENDENCIES.md` |
| ADRs 008–012, threat model update | `docs/security/` |

### How it was verified
- **Server:** 7 unit tests and 12 end-to-end tests over real HTTP against PostgreSQL,
  run as the unprivileged runtime role. They cover forged and replayed signatures,
  refresh reuse revoking the session, directory hiding (hidden = blocked = missing),
  pairing single use and throttling, recovery backoff with Registration Lock, account
  deletion, CORS, and RLS refusing cross-account reads and writes straight from SQL.
- **Client:** 51 Jest tests, including RFC 8032 and a SKY ID vector shared with the
  server, base64url, recovery-key parsing, the Argon2id floor, and QR link parsing.
- **Browser run:** four users went through the web build and the real server: sign up
  with PIN → find → request → accept → pairing code → code reuse refused → restore on a
  "new phone" with recovery key and PIN → connections intact → the old phone signed out
  and told why. Screens: `docs/screens/phase2-identity.png`.
- **Native build:** the Android Hermes bundle exports. **Not yet run on a physical
  device** (needs a development build). The keystore, camera scanning and Argon2id speed
  on a phone are untested.

### Still prototype after Phase 2
Chats, message requests and group invites use sample data and are not encrypted or
sent (Phases 3–4). Lock screens and Vault accept any PIN (Phase 7). Settings and theme
reset on relaunch until the encrypted DB (Phase 4).

### Review decisions (2026-12-21)
| Point | Decision | Why |
|---|---|---|
| QR scan vs pairing code | **Keep:** QR sends a request; pairing code connects at once | A QR link can be screenshotted and forwarded. A pairing code is shown in person, lasts 5 min and works once (ADR-012). |
| What strangers see | **Keep:** avatar only by default | Display name and bio can carry real names. Opting in is safer than opting out. |
| Restore on a new phone | **Keep:** signs out every other phone; old chats stay behind | A thief who restores must lose the victim's live session too. The victim sees “This phone was signed out” and can restore it back. |
| Registration limit | **Changed:** 10 → 30 per hour per IP | Schools, campuses and mobile carriers share one public IP between many real people. 30 still stops bulk sign-ups from one machine. Attestation comes in Phase 11. Tested. |
| Other limits | **Keep** as in `server/README.md` | Directory 30/min/device, pairing 5 misses/10 min, recovery 10/hour/IP plus doubling backoff. Each is tested. |

### Open questions for review
1. ~~libsignal licence~~: **decided, SKY is AGPL-3.0-only** (ADR-013).
2. GIF provider (Phase 6), still open.
3. Hosting: Phase 3 needs a real deployment (TLS, managed Postgres, secrets). Where?

## Phase 1 deliverables

| Deliverable | Where |
|---|---|
| Architecture + threat model outline | `docs/ARCHITECTURE.md`, `docs/security/` |
| Brand design system | `docs/DESIGN_SYSTEM.md`, `src/ui/` |
| Complete navigation | `src/app/` (Expo Router, guarded groups, custom tab bar) |
| Animated onboarding with Ghost Mode | `src/app/onboarding/` |
| Home | `src/app/(app)/(tabs)/chats.tsx` |
| Chat (1:1 + group) | `src/app/(app)/chat/[id].tsx`, `src/features/messaging/` |
| People & identity | `people.tsx`, `qr.tsx`, `pairing.tsx`, `requests.tsx`, `new-group.tsx` |
| SKY Self creator | `src/features/avatar/`, `src/app/(app)/self.tsx` |
| Privacy dashboard | `src/app/(app)/privacy.tsx` |
| Chat personality editor | `src/app/(app)/personality/[id].tsx` |
| SKY Vault interface | `src/app/(app)/vault.tsx` |
| Remote Vibe composer | `src/app/(app)/vibe/[id].tsx` |

### What actually works in Phase 1
- Local messaging: send, reply, react, edit, delete, polls, stickers, avatar stickers.
- Disappearing timers (10 s … 24 h, custom) with a live local sweeper; expiry counts from send time.
- Ghost Mode policy (defaults deny; reciprocal read receipts/typing; Close Circle).
- Alias Mode (private names), per-chat personalities, four app themes, text size, reduced motion.
- SKY Self creator: 17 categories, undo/redo, randomise, saved looks, accessibility & cultural options.
- Real scannable QR with a revocable token; pairing codes with live expiry; recovery key, all from the OS CSPRNG.
- Request inbox with on-device keyword/emoji filters and blurred images.
- Vibe composer with consent/cooldown checks and a local vibration preview.

### Clearly marked as prototype
Nothing is encrypted, persisted or sent over the network. Lock screens and Vault accept
any PIN. Unbuilt features open a phase sheet that says what they will do and when.

### Phase 1 open questions
Backend language: resolved, Rust (ADR-008). libsignal licence: resolved, AGPL-3.0-only (ADR-013). GIF provider: still open (above).
