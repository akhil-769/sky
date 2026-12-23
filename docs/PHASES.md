# SKY — Phases & status

Work goes one phase at a time, with a review stop at the end of each.

| # | Phase | Status |
|---|---|---|
| 1 | Product design: brand, design system, navigation, onboarding, all main screens, interactive prototype | Done, reviewed |
| 2 | Identity: device keys, username service, SKY ID, QR, pairing, requests, CI security pipeline | Done, reviewed |
| 3 | Messaging: real-time 1:1 over WebSockets, replies, reactions, voice notes, Ghost Mode server rules | Done, reviewed |
| 4 | Security: libsignal E2EE, key management, safety numbers, SQLCipher, session revocation, hardening, multi-device, transfer | Done, reviewed (parts 1 and 2 below) |
| 5 | Ephemeral: server expiry, view limits, screenshot alerts, secure media | Done |
| 6 | Personalisation: Alias sync, effects, GIFs, SKY Camera, avatar overlay, avatar & duo stickers, selfie assist | Done, reviewed (+ reactions and polls) |
| 7 | Advanced privacy: real chat lock, decoy PIN, encrypted Vault, files, Network Protection, auto-delete | Done |
| 8 | Remote Vibe: FCM/APNs push, channels, consent & cooldown on the server | Done |
| 9 | Groups: MLS (OpenMLS), invites, links & QR, roles, approval, group safety | Done |
| 10 | Key transparency (AKD), backend hardening, incident response | Done |
| 11 | Testing & release: verification matrix, DAST, release build checks, MobSF, performance, privacy review, whitepaper, audit / pen-test / bug-bounty preparation | Done (in-container work) |
| 12 | Closing tracked gaps (not in the spec's §31; defined from the threat model and Phase 11's not-done list): coverage-guided fuzzing, iOS build in CI, KT gossip, 1:1 reports, auto-delete reminders, root/jailbreak warning, iCloud backup exclusion, §32 sweep | **Done (in-container work): awaiting review** |

## Phase 12 (Closing tracked gaps)

The spec's §31 ends at Phase 11. Phase 12 closes the gaps tracked in
`THREAT_MODEL.md` §6, `MASVS.md` and Phase 11's not-done list, limited to work that can be
built and checked without phones, accounts or outside people.

| Deliverable | Where |
|---|---|
| Coverage-guided fuzzing (cargo-fuzz, libFuzzer + ASan) in CI: every core op, image re-encoders, MLS inspectors, KT proof verification; seeded | `native/sky-mls/fuzz`, `native/sky-kt/fuzz`, CI job `fuzz` |
| iOS build in CI (macOS 26, Xcode 26.6): Rust core as an xcframework, prebuild, pods, Release simulator build, launch. LibSignalClient on iOS moved to 0.86.7 with Signal's own pinned prebuild checksum. **Every Swift module compiles; the final link failed** (likely fix in, unverified) | `.github/workflows/ios.yml`, `scripts/ios-core-xcframework.sh`, ADR-029 |
| First compile of SKY's Swift on a Mac found and fixed: a `try` on a non-throwing call, a non-private function using a private type, SignalFfi search paths for importers, Xcode 26.4+ for Expo SDK 58 | `modules/sky-signal/ios` |
| Key transparency gossip: contacts swap signed heads in encrypted messages; split views and rollbacks between people are caught, with signed evidence | `features/kt/transparency.ts`, core `kt_head` (ADR-028) |
| Group state on the phones: admin list, removals, revoked and used-up links shared by admins inside MLS; server-made admins named and ignored | `features/groups/engine.ts`, `gstate` (ADR-032) |
| Signed membership approvals: admins' phones add a new person only with an admin device's signed approval or an invite-link proof, so the server can't add people to groups by itself; "Approve and add" for older members | `features/groups/approvals.ts`, core `sign_auth`, migration 0016 (ADR-031) |
| MLS device keys in the key transparency log: groups add only logged devices, flag unlogged ones others added, and each phone checks its own key (the "ghost member" gap, narrowed) | `sky-kt` `MlsDevices`, `server/src/kt.rs`, `features/groups/engine.ts`, key-log screen (ADR-030) |
| Reporting from 1:1 chats and from connection requests (picked messages only, optional block) | `features/safety/ReportForm.tsx`, `report.ts` |
| Auto-delete reminder: one encrypted push 7 days before, once per deadline | migration 0015, `push.rs`, `features/push` |
| Root, jailbreak and hooking heuristics: a warning on the privacy dashboard, never a block | `modules/sky-device` (ADR-027) |
| iOS: encrypted database excluded from iCloud and Finder backups | `modules/sky-device`, `storage/encryptedDb.ts` |
| §32 sweep: errors and built features no longer labelled "planned"; stale "comes in Phase N" copy fixed | `ui/components/PhaseSheet.tsx` and 20 call sites |

### Not done (still needs people, accounts or devices)
- Everything on Phase 11's list below except iOS compilation, the root warning, iCloud
  exclusion and fuzzing: audits, a pen test, the bug bounty, every physical-device test
  (now including the integrity checks on a rooted and a jailbroken phone), Play
  Integrity / App Attest, store submission.
- **iOS link and launch:** the last build compiled every target and failed at the link.
  The likely cause (two Rust static libraries both defining `rust_eh_personality`) is
  addressed by `scripts/ios-core-xcframework.sh`, but the run to confirm it never started:
  GitHub refused macOS jobs at the account's spending limit. The workflow is manual-only
  until that's resolved. Then: run it, and test on an iPhone.
- **Incognito keyboard flag** (Android): React Native has no prop for it; still a gap.

## Phase 11 (Testing and release)

| Deliverable | Where |
|---|---|
| §33 verification matrix: every requirement mapped to its tests and marked Automated, Partial or Not done | `docs/security/VERIFICATION.md` |
| Gap tests and the fixes they found: microphone explanation before the first prompt, release invariants, logs checked for secrets, usernames and IPs, no presence in any API, secret scan of the production bundle | `__tests__/releaseInvariants.test.ts`, `server/tests/api.rs`, `scripts/scan-bundle.mjs` |
| DAST in CI: OWASP API Top 10 (2023) against the live server binary (BOLA/BFLA, auth, mass assignment, limits, SSRF, 280 malformed requests, never a 5xx) | `server/tests/dast.rs` |
| Release build in CI: R8 and Hermes; the APK is checked (flags, pins, exported components, native libraries, R8 ran, minSdk); MobSF static scan, failing on untriaged high findings, with evidence named through the R8 mapping; optional signing that rejects SHA-1 keys | `scripts/check-apk.sh`, `scripts/mobsf-scan.sh`, `tools/mobsf/` |
| MobSF baseline: four high findings. **minSdk raised to 29** (Android 10) instead of triaging "unpatched Android 7"; debug-certificate and CBC (media3 HLS, Glide) triaged with evidence | `docs/security/MASVS.md` |
| MASVS v2 L2+R self-assessment | `docs/security/MASVS.md` |
| Performance: relay load test (2,945 msg/s, p99 39 ms). **Found and fixed a pool deadlock** that would have taken the relay down at about 20 concurrent senders | `docs/PERFORMANCE.md`, migration 0014 |
| Received photos, GIFs and WebP re-encoded by pure-Rust decoders before display (zero-click image route closed) | `native/sky-mls` `jpeg_reencode`, `anim_reencode` (ADR-026) |
| npm audit gate with expiring triage (two new high domutils advisories triaged) | `scripts/audit-npm.mjs`, `tools/npm-audit/triage.json` |
| Privacy review: data inventory from every migration, retention, deletion, known limits | `docs/PRIVACY.md` |
| Whitepaper | `docs/WHITEPAPER.md` |
| Briefs and policies for what needs outside parties: crypto audit, pen test, bug bounty, transparency reports | `docs/security/AUDIT_BRIEF.md`, `PENTEST_SCOPE.md`, `BUG_BOUNTY.md`, `docs/TRANSPARENCY_REPORT_TEMPLATE.md` |
| Device test plan D-1 to D-13 | `docs/security/DEVICE_TEST_PLAN.md` |
| Store readiness: data safety and App Store label answers, UGC, deletion, export | `docs/STORE_READINESS.md` |

### Not done (needs people, accounts or devices outside this container)
- **Independent crypto audit, penetration test, bug bounty:** the briefs are ready;
  none has been commissioned.
- **Physical phones:** every device test (D-1 to D-13) is unrun, including pinning under
  interception, Tor leak capture, Frida, and performance on low-end phones.
- **iOS:** no iOS build yet; the Swift modules have never been compiled.
- **App attestation and root warning** (Play Integrity / App Attest): these need a Google
  Cloud project and an Apple account. MASVS-RESILIENCE gaps.
- **Store submission:** the privacy policy and terms need a legal review; also the web
  deletion page, the upload key, the APNs key and BIS export self-classification
  (`STORE_READINESS.md`).
- **Smaller gaps:** iCloud backup exclusion for the database file, the incognito keyboard
  flag, coverage-guided fuzzing.

## Phase 10 (Key transparency and backend hardening)

| Deliverable | Where |
|---|---|
| Key directory: AKD (WhatsApp configuration) on Postgres, signed heads, append-only grants, backfill, publisher | `server/src/kt.rs`, migration 0012 (ADR-024) |
| Proof verification in Rust, used by the app through the native core | `native/sky-kt`, `native/sky-mls` (`kt_lookup`, `kt_history`) |
| App: contact checks (verified / changed / deleted / pending), self-monitoring, rollback and split-view alerts with evidence, public key log screen | `features/kt/transparency.ts`, `(app)/key-log.tsx`, safety screen |
| Public auditing: heads and audit proofs for anyone; `sky-server kt-audit` | `routes/kt.rs`, `kt.rs` |
| One active instance with standby takeover; limits per network range | `main.rs`, `lib.rs`, `routes/identity.rs` (ADR-025) |
| Minimum app version (426 + update screen), operator sign-out, strict headers, security.txt | `lib.rs`, `UpgradeGate.tsx` |
| Content-free audit log events; 14-day journald retention | `tracing` target `audit`, `deploy/setup-host.sh` |
| Group reads under member RLS (elevation narrowed and measured) | migration 0013 |
| Property tests for every untrusted-input parser; SAST (semgrep) in CI | `__tests__/parsers.property.test.ts`, `*/tests/properties.rs`, `tools/semgrep/` |
| Disclosure policy and incident response plan | `SECURITY.md`, `docs/security/INCIDENT_RESPONSE.md` |
| Decision records and threat model | ADR-024, ADR-025, threat model §5j |

### Not done / not verified (Phase 10)
- **No gossip or witnesses for the key log yet:** a forked view is caught only if an app
  already saw a conflicting head, or an auditor compares notes.
- **Group rosters and MLS device keys aren't in the log;** the ghost-member gap remains.
- **Not on phones yet:** the app's KT checks are tested with a fake verifier and in the
  core; the Android build includes the verifier (CI), but nothing has run on a phone.
- **Production KT keys** must be generated on the server (`setup-host.sh` does it) and
  pinned into the app build; the default build pins the public development keys.
- **No horizontal scaling:** one active instance with a standby (ADR-025).
- **Property tests, not coverage-guided fuzzing;** cargo-fuzz or OSS-Fuzz is a later step.
- **Remaining group elevation:** 24 points, each behind an explicit membership or admin
  check (ADR-025).
- **Whitepaper:** ADR-017 to ADR-025 and the threat model hold the material; a single
  readable whitepaper is left for Phase 11, alongside the independent audit.

## Phase 9 (Groups on MLS)

| Deliverable | Where |
|---|---|
| MLS core: OpenMLS 0.9.2 behind a small JSON op API, own state export, C ABI and JNI | `native/sky-mls` (ADR-023) |
| Android module: built with cargo-ndk in Gradle, checked in the APK by CI; iOS written, untested | `modules/sky-mls` |
| Delivery service: key packages (bound, once each, last resort), roster, one commit per epoch, current-epoch messages, per-device queues | `server/src/routes/groups.rs`, migration 0011 |
| Removed members and revoked devices lose access in the same transaction; any member commits a pending removal | `groups.rs`, `devices.rs`, `features/groups/engine.ts` |
| Roles (admin/member, last-admin rule, auto-promotion), invites (friends; strangers opt-in), links with expiry, use limits, QR and revocation, admin approval | `groups.rs`, `(app)/group/[id].tsx`, `(app)/join/[t].tsx` |
| Group safety: block group, report group with chosen messages, rate limits, blocks apply to invites | `groups.rs`, `(app)/group/[id].tsx` |
| Group chats: create (name, description, timer, approval), text, stickers, polls, reactions, edits and deletes (sender only), mute, themes | `(app)/new-group.tsx`, `GroupProvider.tsx`, `chat/[id].tsx` |
| Ghost-member warning: commit adds checked against the roster | `engine.ts` (`verifyAdds`) |
| Decision record: MLS evaluation, Signal kept for 1:1, trust model, audit exceptions | `docs/security/DECISIONS.md` ADR-023, threat model §5i |

### Not done / not verified (Phase 9)
- **Not on phones yet:** groups are tested with real MLS on the server, in the core and in
  CI's JVM bridge test, and the app logic against a fake core. Not yet on two physical phones.
- **iOS MLS module is untested** (never built).
- **Not in groups yet:** photos, voice notes, files and GIFs (these need per-group media
  keys); group pictures; read receipts and typing (off in groups on purpose for now).
- **Crash desync:** a crash between posting a commit and saving state can leave a device
  behind; recovery is leave and rejoin.
- **Pushes for groups** wake the app but carry no group name.
- **Group senders aren't sealed**, and the roster is the server's word (key transparency
  is Phase 10).
- **Elevation in the groups routes** is broad; access rests on explicit membership checks
  (threat model §5i).
- **Reporting** for 1:1 chats still shows a description only.

## Phase 8 (Remote VIBE and push)

| Deliverable | Where |
|---|---|
| FCM (HTTP v1, service-account OAuth) and APNs (provider token) senders, in the background | `server/src/push.rs` |
| Push payloads encrypted per device (secretbox, key made on the phone) | `push.rs` (`seal`), `features/push/pushPayload.ts` |
| Token registration; tokens move between devices, cleared on device removal and restore | `routes/vibes.rs` (`put_push`), migration 0010 |
| Content-free "new message" wake pushes for offline devices; `urgent` only for new messages | `push::wake`, `messaging.rs`, `sealed.rs`, `MessengerProvider.tsx` |
| VIBE: mutual opt-in, policies, blocks, cooldown, per-pair and per-sender limits, burst guard | `routes/vibes.rs` |
| Honest status: Sent, then Delivered to device (one-time token from inside the push) | `vibes.rs` (`ack`), `features/push/push.ts` |
| Notifications & VIBE screen: SKY's explanation before the system prompt, policy, cooldown, people, mute | `(app)/notifications.tsx` |
| Android channels per pattern (DND respected), background handler, missed VIBEs silent | `features/push/push.ts` |
| Composer on real chats, bubble with Replay and VIBE back | `(app)/vibe/[id].tsx`, `MessageBubble.tsx`, `features/vibe/VibeProvider.tsx` |

### How it was verified
- **Server integration tests (45, real Postgres, mock Google/FCM/APNs):**
  - Pushes:
    - Payloads open only with the device key, and the outer request contains no
      username or text.
    - Google's RS256 assertion and Apple's ES256 token verify.
    - Wake pushes are coalesced; receipts don't wake.
    - Unregistered tokens are deleted. A token moves to the newest device.
  - VIBE consent and limits:
    - Every consent combination ("Duo stickers and Vibes are blocked without mutual
      consent", spec §33) and policy, including "nobody".
    - The cooldown answers 429 with a retry time.
    - The 20-an-hour pair limit and the burst guard both trip.
    - A block ends it and deletes the grants.
    - "Delivered" appears only after the real confirmation.
- **Server unit test:** the secretbox output equals tweetnacl's byte for byte.
- **App tests (235, 230 passing, 5 skipped live-server tests):**
  - Payload parsing accepts exact shapes only.
  - Notifications contain no message text or sender outside a VIBE ("Push payloads and
    notification previews contain no private content", spec §33).
  - Muted senders are silent; each VIBE arrives once; late VIBEs are silent.
  - The confirmation is never sent around Network Protection.
- **Relay integration test** (live server, two libsignal clients): 3/3.
- **Prebuild:** no new Android permission in the app manifest. POST_NOTIFICATIONS comes
  from the library and is asked only from the Notifications screen; RECEIVE_BOOT_COMPLETED
  is removed. iOS gets the production `aps-environment`.
- **Found and fixed on the way:**
  - The block check turned database elevation off, which hid the recipient's grants.
  - A VIBE that came over the socket first would have stopped the push from buzzing or
    confirming.
  - Test cleanup deleted other tests' VIBEs when the tests ran in parallel.

### Not done / not verified (Phase 8)
- **No real push has been delivered yet.** That needs a Firebase project
  (`google-services.json` for the app, a service account for the server), an APNs key, and
  phones. Everything up to Google's and Apple's servers is tested against mocks.
- **iOS:**
  - Generic alert only, with no sender name until SKY opens (a Notification Service
    Extension would fix that) and no custom patterns.
  - The iOS build is still untested.
- **Android:** battery restrictions can delay VIBEs, and nothing arrives after a
  force-stop (explained in the app). Not yet tried on a device.
- **Not built yet:**
  - Auto-delete reminders.
  - Reporting VIBEs (blocking works).
  - Custom rhythms (Android channels are fixed).
- **`UIBackgroundModes: fetch`** is added by a library on iOS; SKY doesn't use background
  fetch.

## Phase 7 (advanced privacy)

| Deliverable | Where |
|---|---|
| App PIN (6 digits) with Argon2id-wrapped space keys; no PIN stored | `features/lock/lockKeys.ts`, ADR-021 |
| Escalating lockout (4 free, 30 s … 24 h), survives restarts; optional wipe after 10/15/20 (off) | `lockKeys.ts`, `LockProvider.tsx` |
| Biometric unlock (invalidated on new enrollment), auto-lock 0 s–1 h | `storage/secure.ts`, `LockProvider.tsx` |
| Locked chats sealed in the database, not just hidden; arrivals sealed while locked, replayed on unlock; still expire on time | `sealedSpace.ts`, `spaceStore.ts`, `MessengerProvider.tsx` |
| Vault: notes, photos, PDFs and documents, each sealed; search, export (with a warning), delete | `(app)/vault.tsx` |
| Decoy PIN: a separate sealed space; at the app lock it shows a believable reduced app | `decoyView` in `state/store.tsx`, `AppLockGate.tsx`, `lock-settings.tsx` |
| Screenshots blocked (Android) in locked chats, the Vault and the lock screen | `media/screen.ts` |
| End-to-end encrypted files: open once or until expiry, revocable, type checked on both phones, in-app text viewer | `fileTypes.ts`, `files.ts`, `FileBubble.tsx`, `chat/[id].tsx` |
| Server: 16 MiB blobs, 200 MiB per-account quota, Caddy limit 17 MB | `routes/messaging.rs`, migration 0008 |
| Network Protection (Android): Tor via Orbot or own SOCKS5/HTTP proxy, fail-closed, connection test | `SkySignalModule.kt`, `features/network/`, `(app)/network.tsx` |
| Auto-delete after inactivity (30 d–1 yr), server-enforced, date only | migration 0009, `lib.rs` (`touch_activity`, `sweep`), Settings |
| Privacy dashboard updated for all of the above | `(app)/privacy.tsx` |

### How it was verified
- **App unit tests (224, 219 passing, 5 skipped live-server tests):**
  - Lock keys: wrap/unwrap, wrong PINs, both PINs from one derivation, `same_as_real` / `same_as_decoy`,
    weak KDF records refused, the lockout schedule.
  - Sealed spaces: round trip, expired segments swept without the key, stash and replay.
  - Decoy view never contains real chats, Vault items or locked ids (spec §33 "Decoy PIN never
    reveals real data"); brute force triggers escalating lockouts (spec §33).
  - Files: disguised executables, HTML, APKs, NUL bytes, bad UTF-8, oversize and empty files refused;
    names stripped of paths, controls and direction marks; wire validation.
  - Network Protection settings: malformed means off.
- **Server integration tests (42, real Postgres):** 16 MiB blob accepted, quota enforced per account
  (`storage_full`); auto-delete opt-in, values checked, date private (not in directory or
  connections), pushed forward by a refresh, sweep deletes only that account after the date.
- **Relay integration test** (two Node clients on libsignal over the live server): 3/3.
- **Prebuild:** Android keeps only camera, microphone, internet, vibrate and audio settings (the
  document picker adds none); `allowBackup=false`; iOS has the Face ID string.
- tsc, eslint, cargo fmt and clippy clean.
- **Found and fixed on the way:** changing the PIN could be used to guess without lockout; the
  database's own 2 MiB check would have refused files; Caddy's 3 MB limit too; demo data had a
  locked chat that would have vanished.

### Not done / not verified (Phase 7)
- Nothing in Phase 7 has run on a physical phone yet: biometric prompts, FLAG_SECURE, the
  document picker, opening files in other apps and Orbot routing are untested on devices.
- Network Protection: Android only (iOS documented as not possible in-app). Arti (embedded Tor) evaluated
  and not used for now (ADR-021).
- Auto-delete reminders need push (Phase 8).
- The lock PIN is 6 digits: offline guessing is possible with a full copy of the phone's storage
  (THREAT_MODEL §6). The decoy is detectable forensically, by design.
- Vault export and opened files can be kept by other apps (stated in the app).

## Phase 6 (personalisation)

| Deliverable | Where |
|---|---|
| Alias Mode: aliases, chat styles, mute and duo consent synced end to end to my own devices only (`prefs` inside `sync`) | `messaging/prefs.ts`, `MessengerProvider.tsx` (`savePrefs`), ADR-020 |
| Private contact pictures (this phone only) | `media/ContactPicture.tsx`, `ui/components/People.tsx` |
| Per-chat bubble colour with automatic readable text | `ui/theme/themes.ts` (`withBubble`), `personality/[id].tsx` |
| Send with an effect (confetti, hearts); stickers wiggle on arrival | `personality/EffectBurst.tsx`, `chat/[id].tsx` |
| Sticker library: favourites and recent | `stickers/StickerTray.tsx`, `(tabs)/stickers.tsx` |
| Duo stickers, mutual consent, enforced on the receiving phone | `duo` wire, `MessengerProvider.tsx`, `(tabs)/people.tsx` |
| GIFs through a server proxy (GIPHY), sent end to end encrypted | `server/src/routes/gifs.rs`, `media/gifs.ts`, `GifPicker.tsx`, `GifBubble.tsx` |
| SKY Camera: SKY Self layer (drag, pinch, twist, flip, mood, presets), stickers, text, doodles, undo | `(app)/camera/[id].tsx`, `features/camera/` |
| Build from a selfie: colour suggestions only, on the phone | `avatar/selfieAssist.ts`, `(app)/selfie.tsx` |

### How it was verified
- **Server (Postgres) integration tests, against a mock GIF provider:**
  - Search and trending work.
  - Results with other hosts, oversized media or odd ids are dropped.
  - Media links are opaque and signed; forged links are refused.
  - Signed media that redirects, isn't an image, or is too big fails closed.
  - Unauthenticated requests are refused; without a key the server answers
    `gifs_not_configured`.
  - Unit tests: tokens are bound to their URL; only the provider's media hosts over HTTPS.
- **App unit tests:**
  - Prefs validation: only known values; `__proto__` is refused (a bug the test found);
    prefs are accepted only inside a sync.
  - `fx`, `duo` and `gif` wire validation.
  - GIF magic-byte sniffing.
  - Bubble colours keep at least 4.5:1 contrast.
  - Sticker-library persistence.
  - The editor model: clamping, caps, presets, undo.
  - Selfie colour suggestions, including every skin tone and dark hair on dark skin.
- **Prebuild (Android and iOS):** no new permissions (camera and microphone only, both on
  tap); `allowBackup=false`; the camera string mentions SKY Camera.
- **Bugs found and fixed on the way:**
  - The Stickers tab never sent stickers in real chats.
  - My own SKY Self stickers showed no avatar.
  - Two selfie-assist biases against very dark and very light skin.

### Review fixes (after the Phase 6 review)
1. Aliases and duo consent work for connections whose chat was never opened (looked up by person).
2. Contact pictures no longer travel in the history sent to a new device. If the history is
   too big, the oldest messages stay behind instead of the whole history, and the screen says so.
3. Decrypted media leaves memory as soon as its message is gone, and memory is capped by size.
4. SKY Camera: a touch that changes nothing is no longer an undo step.
5. Received photos must be real JPEG data, and GIFs the declared GIF/WebP, before decoding.
6. A synced chat style creates the chat on a device that didn't have it yet.
7. Retrying a failed message keeps its effect.
8. The GIF picker's mounted flag resets on remount.
9. The saved sticker library accepts only built-in stickers and expressions.

### Reactions and polls (asked for during the Phase 6 review)
- **Reactions, WhatsApp rule:** one per person per message; a new one replaces yours, the same one
  again removes it. Any emoji from a 445-emoji picker with search, plus six quick ones.
  The wire accepts emoji only (no letters, spaces or direction marks).
- **Instagram-style long press:** the chat dims, the message lifts, a reaction bar pops in above it
  with a light haptic, and actions (Reply, View votes, Edit, Delete) sit below. Double-tap a message
  to heart it. Under Reduce Motion nothing springs. Screen readers get the same through actions.
- **Reaction pill** under a message (top three emoji and a count); tap it to see who reacted and to
  remove yours.
- **Polls in real chats:** a question and 2–12 options, one answer or several. Each vote is the
  person's whole choice, sent end to end (`vote`) and synced to my devices; votes for unknown
  options, repeats, or several in a one-answer poll are ignored. Live bars and "View votes".
- Text messages are no longer selectable, so long-press always opens the menu (and copying
  out of disappearing chats isn't offered).
- **Not verified on a phone yet:** the overlay position, springs and haptics.

### Not done / not verified
- **On a phone:** gestures, view capture, the camera, GIF playback and effects haven't
  run on a device. iOS has never been compiled.
- **GIFs need a GIPHY key** on the server (`SKY_GIPHY_KEY`). Without one the picker says
  so. Real GIPHY responses haven't been tested from here (no network access to it).
- **Not built:**
  - stickers made from your own images (background removal);
  - custom saved themes beyond per-chat style;
  - notification sounds (with push, Phase 8);
  - avatar reactions;
  - 1×/1.5×/2× voice playback.
- **Selfie assist is basic by design:** colours only, sensitive to lighting, and it
  doesn't look at features or shapes.
- Alias syncs reach devices that come online within 7 days. A device linked later gets
  everything in the history transfer.

## Phase 5 (ephemeral)

| Deliverable | Where |
|---|---|
| View limits (once, twice, 3, 5, until expiry), counted by the server; the last view deletes | `0007_view_limits.sql`, `routes/messaging.rs` (`open_blob`, `get_blob`), ADR-019 |
| Signed, one-minute access tickets for every blob (photos, voice, history transfer) | `routes/messaging.rs`, `media/blobAccess.ts` |
| Sender revokes media by deleting the message | `DELETE /v1/blobs/{id}`, `MessengerProvider.tsx` (`sendDelete`) |
| Photos: system picker (no permission), re-encoded, every metadata segment removed, per-file key | `media/photo.ts`, `media/jpegClean.ts` |
| Full-screen viewer, decrypted in memory only; FLAG_SECURE while open | `(app)/media/[id].tsx`, `media/mediaMemory.ts`, `media/screen.ts` |
| Listen-once voice notes | `VoiceRecorder` toggle in `chat/[id].tsx`, `VoiceBubble.tsx` |
| Screenshot alerts in the chat (iOS, Android 14+), logged on both sides; iOS app-switcher blur | `media/screen.ts`, wire type `shot` |
| Server expiry (already since Phase 3): envelopes and blobs refused past expiry and swept every 5 minutes | `routes/messaging.rs`, `lib.rs` (`sweep`) |
| Permissions: READ_MEDIA_* and ACCESS_MEDIA_LOCATION blocked; no iOS photo-library string; CI checks the APK | `app.json`, `.github/workflows/ci.yml` |

### How it was verified
- **Server integration tests (Postgres):**
  - The recipient of a view-once blob gets exactly one open, even before fetching (409 after).
  - The sender can't open a limited blob (403).
  - A ticket works only for its blob, account and expiry, and none at all means no bytes.
  - The bytes are served once, then the blob is gone (404).
  - Twice means two opens. Unlimited blobs open for both sides.
  - 4 views is refused.
  - Forged and expired tickets are refused.
  - The sweeper removes a used-up blob whose ticket was never redeemed.
  - Only the sender can revoke, and revoked means gone.
- **Two real clients through the real server:** a JPEG with GPS in its EXIF is stripped,
  sealed and uploaded as view-once. The image message goes through Signal; the recipient
  opens it once and gets exactly the clean bytes; then it's gone. The upload never
  contains the GPS text.
- **Unit tests:**
  - `stripJpegMetadata` removes EXIF, XMP, ICC, JFXX thumbnails and comments, keeps the
    image data, and is idempotent. It refuses PNGs, truncated files, missing EOI and bad
    lengths.
  - Wire validation for `image`, listen-once `voice` and `shot`, with hostile variants.
  - In-memory photo cache: data URIs, size cap, clearing.
- **Prebuild (Android and iOS):** the Android manifest blocks every storage and media
  permission. Info.plist has camera and microphone strings only. CI now dumps the built
  APK's merged permissions and fails on any storage, media, contacts or location entry;
  the merged release manifest is checked too, and must also have no overlay
  (`SYSTEM_ALERT_WINDOW`) or local-network permission.
  - The first CI run of this check found `SYSTEM_ALERT_WINDOW` and `ACCESS_LOCAL_NETWORK`
    in the debug APK. They come from React Native's debug-only manifest (dev menu and dev
    server) and are absent from release builds.
  - The build also has no-prompt permissions from libraries: network state, wake lock,
    biometric (keystore) and `DETECT_SCREEN_CAPTURE`. These are listed on the
    Permissions screen.

### Not done / not verified
- **On a phone:** the picker, re-encoding, FLAG_SECURE and screenshot detection haven't
  run on a physical device (iOS has not been compiled at all).
- **Screenshot detection limits:** Android before 14 can't detect screenshots without
  storage access, which SKY never asks for, so there it isn't detected. iPhones can't
  block screenshots, only report them. Nobody can stop another camera, and a modified
  app can skip the alert.
- FLAG_SECURE covers the photo viewer only. Locked chats and the Vault get it with
  Phase 7.
- Files (§14) are Phase 7. SKY Camera and photo editing are Phase 6.
- 1×/1.5×/2× voice playback speed is not built yet.

## Phase 4, part 1 (review checkpoint)

| Deliverable | Where |
|---|---|
| Signal protocol on Signal's libsignal 0.86, stateless core | `src/features/security/signal/`, ADR-017 |
| Android native module (Kotlin, tested) + iOS (Swift, **untested**) | `modules/sky-signal/` |
| Key directory: identity bound to the device key, one-time prekeys handed out once | `server/migrations/0004_signal.sql`, `server/src/routes/signal.rs` |
| Sends must name the recipient's live devices (`device_mismatch`) | `routes/messaging.rs`, `signalSend.ts` |
| Safety numbers (60 digits, QR scan), key-change notices, approval for verified people | `safety/[name].tsx`, `MessengerProvider.tsx` |
| Signed-prekey rotation, prekey top-up | `manager.ts` (`maintain`) |
| SQLCipher database: Signal state, real chats and settings survive restarts | `encryptedDb.ts`, `src/state/persist.ts`, `Persistence.tsx` |
| Interim NaCl box removed (ADR-014 superseded) | |

### How it was verified
- **Contract tests** on Node's libsignal, and again through the native bridge's JSON format.
- **Kotlin on the JVM (CI `signal-native`):** the same contract tests; decrypts sessions
  Node started, starts sessions Node decrypts, same safety numbers; replays every bridge
  call from the Jest run.
- **Two real clients through the real server (CI):** messages both ways, the server never
  holds plaintext, and a restore on a new phone triggers `device_mismatch` → fresh keys →
  identity-change notice.
- **Android app built in CI** (prebuild + Gradle), and the APK is checked to ship
  libsignal without its test-only library.
- Fixed on the way: incoming messages were acknowledged (deleted) even while offline.

## Phase 4, part 2

| Deliverable | Where |
|---|---|
| Sealed sender: server certificates, access keys, anonymous send, envelope v3 | `server/src/sealed.rs`, `routes/sealed.rs`, `0006_sealed_sender.sql`, `messaging/sealedSender.ts`, ADR-018 |
| Linked devices (up to 5): QR + HPKE handover, per-device delivery, sync copies, history transfer | `routes/devices.rs`, `0005_devices.sql`, `identity/linking.ts`, `linkDevice.ts`, `(app)/devices.tsx`, `onboarding/link.tsx` |
| Device removal with a fresh signature; sign-out removes the device | `routes/devices.rs`, `session.tsx` |
| Security alerts (linked, removed, restored), live and in a 90-day list | `routes/devices.rs`, `MessengerProvider.tsx`, `(app)/devices.tsx` |
| Retry receipts | `messaging/sentLog.ts`, `MessengerProvider.tsx`, `manager.ts` (`DecryptError`) |
| E2EE delivery receipts for sealed messages | `MessengerProvider.tsx` (`dlv`) |
| Certificate pinning (ISRG roots, expiring pin-set) | `plugins/withCertPinning.js` |
| SignalCore: `openSealed`, `hpkeSeal`/`hpkeOpen`, `newKeyPair`, sealed `encrypt` (Node, Kotlin, Swift) | `core.ts`, `modules/sky-signal/` |

### How part 2 was verified
- **Contract tests (Node, the bridge, Kotlin on the JVM):** sealed sender round trip.
  Expired certificates, a wrong trust root, the wrong recipient and a certificate for
  another key are all refused. HPKE: only the right key and info open. Kotlin replays
  the JS transcript, including the sealed and HPKE calls and their failures.
- **Server (Postgres) integration tests:**
  - Sealed sends need the access key, and wrong key, no key and unknown user look the same.
  - No sender is stored, and nobody is told on ack.
  - Rotation cuts off old keys.
  - Certificates validate against the root and expire.
  - Linking needs both the existing device and the QR key.
  - Each device gets every message.
  - Revocation needs a fresh signature, sign-out revokes the device, and an account
    allows at most 5 devices.
- **Two real clients through the real server:**
  - A server-issued certificate (libsignal 0.110) seals a message that libsignal 0.86
    opens. The relay shows no sender.
  - A laptop is linked via QR and HPKE and logs in with its own key. It gets the next
    message with no key-change warning, and receives the phone's sync copy.
- **Unit tests:**
  - Manager: sealed, forged or relabelled envelopes; self-sync; refusing an own device
    with another identity.
  - `SealedSender`: caching, a pin mismatch, rotation.
  - Retry log: once only, own envelopes only, rate limit.
  - Link QR and payload parsing; new wire types.
- `cargo audit` is clean (one documented ignore for an unmaintained build-time macro).

### Still not done / not verified
- **iOS:** the Swift module (now with the sealed and HPKE ops) has never been compiled.
  It needs a Mac to pass the same contract and replay tests.
- **On a phone:** neither platform has run on a physical device. Linking two real phones,
  the camera scan, and iOS WebSocket pinning are unverified.
- The apps stay on libsignal 0.86 (Maven Central's last Android release). Its Rust tree
  has advisories in code paths SKY doesn't use (ADR-018).
- Security alerts arrive only while the app is open (push is Phase 8).
- Key transparency moves to Phase 10. Rotating the recovery key is not built.

## Phase 3 deliverables

| Deliverable | Where |
|---|---|
| Relay: keys, envelopes, acks, blobs, Ghost grants, presence (RLS) | `server/migrations/0002_messaging.sql`, `server/src/routes/messaging.rs` |
| WebSocket hub: auth frame, live push, typing, revocation closes sockets | `server/src/hub.rs`, `server/src/routes/ws.rs` |
| Interim E2EE: signed X25519 keys, padding, sealed blobs | `src/features/security/interimBox.ts`, ADR-014 |
| Wire protocol with strict validation | `src/features/messaging/protocol.ts` |
| Messenger: send/receive, status, retry, receipts, typing, presence, grant sync | `src/features/messaging/MessengerProvider.tsx`, `src/net/relay.ts` |
| Real chats in the UI; Message button and Close Circle on connections | `chat/[id].tsx`, `people.tsx`, `ghost.tsx` |
| Voice notes (mic asked on tap, encrypted blob, decrypt on play) | `src/features/media/`, `VoiceBubble.tsx` |
| Ghost Mode enforced by the server | ADR-015, `server/README.md` |
| Threat model, privacy dashboard and permissions updated | `docs/security/`, `privacy.tsx`, `permissions.tsx` |

### How it was verified
- **Server:** 9 unit tests and 22 end-to-end tests over real HTTP and WebSockets against
  PostgreSQL as `sky_app`. New ones cover: message keys must be signed and are only shown
  to connections; live delivery then deletion on ack (and the offline queue); size, TTL
  and unauthenticated-socket rejections; expired envelopes never delivered and purged;
  receipts and typing need both people's consent and are wiped on disconnect; "active"
  only for Close Circle and only while connected; blobs only reach the two people (413
  over 2 MiB); recovery closes the old phone's socket; RLS hides envelopes from senders.
- **Client:** 78 Jest tests (27 for messaging: sealing round trips, tampering, wrong key,
  padding, protocol validation, voice packing).
- **Browser run, two real users, 20/20 checks:** connect → message from People →
  delivered → recipient sees it live → no read or typing under default Ghost Mode → reply,
  reaction, edit, delete-for-everyone sync → both share receipts and typing → read and
  typing appear → one goes invisible again → no new read → voice note recorded (fake
  mic), sent, decrypted and played → no plaintext in any socket frame. Screens:
  `docs/screens/phase3-*.png`.
  The run found and fixed four bugs: a first message from a brand-new connection was
  dropped; messages read while invisible were receipted later when receipts were turned
  on; a stale-state race delayed receipts; toggles didn't report on/off to screen readers on web.
- **Native build:** the Android Hermes bundle exports. **Not yet run on a physical
  device:** recording, playback and the background socket close are untested on phones.

### Still prototype or interim after Phase 3
- **Encryption is interim** (ADR-014): no forward secrecy, server sees who talks to whom.
  Every real chat says so. libsignal replaces it in Phase 4.
- Messages live in memory only; closing SKY clears them (SQLCipher in Phase 4).
- One device per account. No push yet, so messages arrive when SKY is open (Phase 8).
- Demo chats, demo friends, message requests from strangers, polls, VIBE, groups,
  photos and files are still sample or prototype features, labelled as such.
- Voice "listen once" and playback speed are not built yet.

### Hosting: decided, Option A (ADR-016)
Ready to deploy: `deploy/` (setup script, systemd units, Caddy config, backups,
runbook) and a `server-release` workflow that builds the binary with a checksum.
Rehearsed end to end on Ubuntu 24.04 + Postgres 16 + Caddy (see `deploy/README.md`).
**Waiting on you:** a VM, a domain with DNS pointing to it, and a backup key.

<details><summary>The original proposal</summary>


The server is one Rust binary plus PostgreSQL 16. It relies on custom roles, FORCE RLS and
per-transaction settings, and keeps sockets and rate limits in memory, so for now it must
run as **one instance**.

| Option | Good | Watch out |
|---|---|---|
| **A. One EU VM** (e.g. Hetzner or OVH): binary + Caddy (automatic TLS 1.3) + Postgres on the same or a second VM, encrypted nightly backups to object storage | Cheapest; full control of Postgres roles and RLS; EU data residency; no extra processors of user data | We run OS patching, backups and monitoring ourselves |
| **B. Container PaaS + managed Postgres** (e.g. Fly.io, Render, Railway) | Less ops; TLS and deploys handled | Check the managed Postgres allows `CREATE ROLE` and FORCE RLS; WebSocket idle limits; more third parties in the data path |
| **C. AWS / GCP** (container service + RDS / Cloud SQL + load balancer) | Scales; mature IAM, KMS and audit logs | Most cost and setup; overkill for one instance |

**Recommendation: A for staging now, revisit at Phase 10.**
</details>

### Open questions for review
1. ~~Hosting~~: **A, one EU VM** (ADR-016). Provider, region and domain are yours to pick.
2. ~~Message keeping~~: real chats are now kept in the encrypted database until they expire.
3. GIF provider (Phase 6), still open.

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

### Phase 2 re-review (2026-12-21): five fixes applied
| Finding | Fix | Test |
|---|---|---|
| Anyone knowing a username could trigger the recovery backoff and lock the owner out for up to a day | Only a correct recovery key with a wrong PIN counts | `strangers_cannot_lock_the_owner_out_of_recovery` |
| Registration Lock could be removed or changed without the PIN | Current PIN required, sharing the restore backoff; app asks for it | `registration_lock_changes_need_the_current_pin`, browser run |
| Account deletion needed only a bearer token | Fresh device-key signature required (`delete` challenge, migration 0003) | `account_deletion_removes_everything`, browser run |
| Sign-up ran Argon2id before checking the signature | Signature first | existing sign-up tests |
| People sheet said a SKY ID proves "it's really them" | Reworded: it identifies the account and survives a restore; key changes are flagged in chat | n/a |

Also: `server/build.rs` makes Cargo rebuild when a migration is added (`sqlx::migrate!`
embeds them at compile time). Server: 9 unit + 24 integration tests. Browser: 5/5.

### Open questions (Phase 2 review)
1. ~~libsignal licence~~: **decided, SKY is AGPL-3.0-only** (ADR-013).
2. GIF provider (Phase 6): carried into Phase 3's questions.
3. Hosting: proposal in Phase 3 above.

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
