# SKY: production readiness report (Android)

Inspected on 2026-12-23 against the 15 production requirements. "Verified" means an
automated test in this repository, run in CI (all eight CI jobs passed on `bbc54b0`).
**Nothing has yet run on a physical Android phone**, so no requirement below counts as
verified on a device. Status is updated as work lands; see the dated log at the end.

## Summary

| # | Requirement | Status |
|---|---|---|
| 1 | Fully working Android application | **Partial**: release APK builds, R8/Hermes, MobSF in CI; no backend deployed, no signing key configured, not run on a device |
| 2 | Registration, login, account recovery | **Complete** (CI): device-key registration, sessions with refresh rotation, recovery key + optional registration-lock PIN |
| 3 | Real-time messaging | **Complete** (CI): WebSocket relay with queueing; Signal protocol 1:1, MLS groups |
| 4 | Verified end-to-end encryption | **Complete** (CI): libsignal (PQXDH, Double Ratchet, sealed sender), safety numbers, key transparency (AKD), MLS via OpenMLS. Not independently audited |
| 5 | Secure profiles and contact discovery | **Complete** (CI): exact-username discovery (can be turned off), QR and pairing codes, requests, blocks; profile fields per audience |
| 6 | Image, video, document, voice sharing | **Done**: images, GIFs, documents, voice notes and video, in 1:1 chats and groups (ADR-034: group blobs for members only, per-member view limits, video metadata removed). Device test D-16 |
| 7 | Reliable push notifications | **Partial**: server FCM/APNs senders, encrypted payloads, client channels. **Needs a Firebase project** (`google-services.json`, service account); never delivered for real |
| 8 | Delivery and read receipts | **Done**: 1:1 (mutual opt-in, end-to-end encrypted) and groups (opt-in per group, reciprocal, inside MLS; ADR-035) |
| 9 | Offline messaging and sync | **Partial**: server queues for offline devices; multi-device self-sync. Sending while offline marks the message failed (manual resend); no automatic outbox |
| 10 | Voice and video calls | **Removed from scope** by the owner (2026-12-23). Not built; no call code, permissions or servers in the app |
| 11 | Group chats | **Done** (CI): MLS, roles, invites, links, signed approvals, phone-side state, media, receipts, typing, crash recovery (ADR-023, 031, 032, 034, 035) |
| 12 | Biometric app lock and privacy controls | **Complete** (CI): app PIN (Argon2id), biometrics, auto-lock, decoy PIN, locked chats, Vault, Ghost Mode, privacy dashboard. **Missing: incognito keyboard** |
| 13 | Multi-device | **Complete** (CI): up to 5 devices, linking by QR, revoke, self-sync |
| 14 | Disappearing messages, view-once media | **Complete** (CI): per-chat timers, server-enforced expiry, view limits counted by the server with signed tickets |
| 15 | Audits, performance, testing | **Partial**: SAST, DAST (OWASP API Top 10), fuzzing, property tests, a load test, 300+ app tests and 100+ Rust tests in CI. **No independent audit or pen test, no device or low-end performance testing** |

## Completed features
Everything marked Complete above, plus:
- key transparency with gossip between contacts;
- Tor and proxy routing (Network Protection);
- server-enforced auto-delete after inactivity, with a reminder;
- Remote VIBEs (consent-based buzz);
- stickers and SKY Self avatars;
- reports from chats;
- the root heuristic warning;
- certificate pinning configuration;
- `allowBackup=false`.

## Partially completed
- **Android app**: builds and passes static checks, but needs:
  - the server address (`EXPO_PUBLIC_SKY_API` is the placeholder `https://api.sky.example` in CI);
  - the key transparency and sealed-sender pins of a real deployment;
  - a signing key.
- **Push notifications**: code complete, but no Firebase project, so not deliverable.
- **Offline sending**: no automatic retry queue when there's no connection.
- ~~Group crash recovery~~: done (ADR-035): backup state, automatic rejoin of lost or
  stuck groups. A lost device key still needs the phone linked again (by design).

## Missing
1. ~~Voice and video calls~~: removed from scope by the owner.
2. ~~Video sharing~~: done (ADR-034).
3. ~~Photos, voice notes and files in groups~~: done (ADR-034).
4. ~~Group receipts and typing indicators~~: done (ADR-035), opt-in per group.
5. ~~Incognito keyboard~~: done (ADR-033); device test D-15.
6. ~~Production AAB in CI~~: done (job `android-bundle`, with an emulator smoke test).
7. Play Integrity (needs a Play Console account and a Google Cloud project).

## Broken
- **iOS build**: doesn't complete (out of scope for this Android release; ADR-029).
- ~~Demo data in production code~~: removed (2026-12-23).

## Required backend services
| Service | Why | Status |
|---|---|---|
| SKY server (Rust) + PostgreSQL 16 | Accounts, relay, MLS delivery, key transparency, media blobs | Code ready; deploy with `deploy/` (one VM) |
| TLS reverse proxy (Caddy) | TLS 1.3, HSTS | In `deploy/` |
| Domain + DNS | Certificate and the app's server address | Owner to provide (a DuckDNS name works) |
| Firebase Cloud Messaging | Push wake-ups on Android | Owner to create the project |
| Encrypted backups (age) | Database recovery | In `deploy/` |
| GIF provider key | GIF search through the server proxy | Optional |

## Security problems and open risks
1. **No independent audit or penetration test.** Briefs are in `docs/security/`; needs
   outside experts.
2. ~~Demo data in production builds~~: removed.
3. ~~Keyboards may learn typed text~~: fields now ask keyboards not to learn (ADR-033).
4. **Groups: first admin list is trusted from the server** when a phone joins (ADR-032).
5. **Push metadata**: Google sees that a wake-up was sent to a device and when (content
   and names are never in pushes).
6. **The release build is untested on devices**: certificate pinning rejection, Tor
   routing, biometric prompts and push delivery are device tests (`docs/security/DEVICE_TEST_PLAN.md`).
7. **The signing key and server secrets don't exist yet**. When created, they must
   stay out of git (CI reads them from secrets; `deploy/` keeps server secrets in
   `/etc/sky`).

## What needs the owner
- a server (free: Oracle Cloud Always Free) and a domain (free: DuckDNS);
- the Android signing key and the three GitHub secrets;
- a Firebase project for push;
- physical Android phones for the device test plan, including a low-end one;
- an independent audit and penetration test (paid, outside experts).

## Work log
- 2026-12-23: report written.
- 2026-12-23: demo data removed. New installs start empty; the decoy space shows an empty
  chat list and a Vault with generic notes naming no one; no local stand-in groups.
- 2026-12-23: incognito keyboard on every text field (ADR-033).
- 2026-12-23: photos, voice notes, files and GIFs in groups (migration 0017, `group_blobs`).
- 2026-12-23: video sharing in 1:1 and groups, metadata removed and checked on both phones (ADR-034).
- 2026-12-23: group read receipts and typing (opt-in, inside MLS) and group crash recovery (ADR-035).
- 2026-12-23: voice and video calls removed from scope at the owner's request.
- 2026-12-24: Play bundle (AAB) and an emulator smoke test of the release build in CI;
  release builds take the owner's server and pinned keys from repository settings;
  ARM64 server builds. Reports: `docs/TESTING_REPORT.md`,
  `docs/security/SECURITY_AUDIT_REPORT.md` (internal, not independent),
  `docs/DEPLOYMENT.md`.
