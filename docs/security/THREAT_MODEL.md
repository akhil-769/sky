# SKY — Threat model (outline, v0.1)

Method: STRIDE per module. This is the Phase 1 outline. Each module's section is filled
in and reviewed in the phase that builds it, and kept up to date afterwards.
Standards: OWASP MASVS L2 + R (client), OWASP ASVS L2 (L3 for identity/messaging/keys),
OWASP API Security Top 10.

## 1. Assets
| Asset | Where | Impact if lost |
|---|---|---|
| Message plaintext | Devices only | Critical |
| Identity & device private keys | Keystore / Secure Enclave | Critical (impersonation) |
| Recovery key | User's paper copy | Critical (account takeover) |
| PIN-derived keys (chat lock, Vault, decoy) | Device | High |
| Social graph (who talks to whom) | Server metadata | High |
| Presence / activity patterns | Must not exist | High |
| Media & files | Encrypted object storage | High |
| Push tokens | Server | Medium |
| Usernames & profile fields | Server | Medium |

## 2. Adversaries
1. **Malicious or compromised server/operator**: can read the DB, alter key responses,
   drop or reorder messages.
2. **Network attacker**: on-path; TLS interception, traffic analysis.
3. **Other users**: harassment, spam, scraping usernames, abusing Vibes, screenshots.
4. **Device thief / coercer**: physical access, may know or force a PIN.
5. **Malicious app/build**: repackaged APK, tampered OTA update.
6. **Supply-chain attacker**: compromised npm/crate dependency or CI.

Out of scope (documented limits): a fully compromised OS or rooted device with active
malware; a recipient photographing the screen; global passive adversaries against Tor.

## 3. Trust boundaries
```
[User] ─ UI ─ [App JS] ─ JSI ─ [Native crypto/keystore] ║ TLS1.3+pinning ║ [Edge/API] ─ mTLS ─ [Services] ─ [Postgres/RLS, Object store, KMS]
                                                         ║                ║ [FCM/APNs] (content-free)
```

## 4. STRIDE by module (outline)

| Module | S | T | R | I | D | E |
|---|---|---|---|---|---|---|
| Device identity & auth | Stolen tokens → device-bound tokens, refresh reuse detection | Challenge replay → nonces + expiry | Minimal audit log | Token leakage in logs → never log | Auth flood → rate limits | IDOR on device APIs → per-object authZ + RLS |
| Username discovery | Look-alike names → reserved list, confusables | — | — | **Enumeration/scraping** → exact match, uniform responses, limits, opt-out | Lookup floods | — |
| Connections / QR / pairing | Forged QR → signed, revocable tokens, approval required | QR tampering → strict parsing | — | Code leaks → 5-min TTL, single use | **Brute force** → burn after N, rate limits | Connecting without approval → server-enforced approval |
| 1:1 messaging | **Key substitution by server** → safety numbers, non-dismissable key-change warning, key transparency | Message tampering → AEAD | — | Metadata → sealed sender, minimal retention | Queue floods → quotas | — |
| Groups (MLS) | Fake member add → MLS commits signed by authorised members | Reordering → DS ordering + epoch checks | — | Removed member reads new msgs → epoch rotation | Commit spam | Non-admin role change → authorisation in DS + client |
| Expiry / view limits | — | Client skipping expiry → server purge, encrypted DB deletion | — | Expired content resurfacing → never transferred, never re-delivered | — | Client bypassing view count → server-issued, counted media credentials |
| Media & files | — | File swap → content hash in encrypted envelope | — | EXIF leaks → strip before encrypt; public URLs → signed short-lived only | Upload abuse → size limits, quotas | IDOR on object IDs → authZ + unguessable IDs |
| Push / Remote Vibe | Spoofed Vibe → server-sent only, consent table | — | — | Content in push → wake-up only payloads | **Vibe spam** → mutual consent, cooldown, flood limits | Bypass DND → never; OS-respecting channels |
| Chat lock / Vault / decoy | — | Lockout tampering → state in keystore-protected storage | — | Decoy revealing real data → separate keys; documented limit vs forensics | Wipe-on-failure misuse → off by default | PIN brute force → Argon2id + escalating delays |
| Multi-device / transfer | Rogue device link → primary approval + contact notice | Transfer tampering → authenticated encryption + verification code | Device list | History leak → not copied by default | — | Revoked device access → immediate session revocation |
| Key transparency | Split-view attacks → gossip between contacts (ADR-028) and public auditing; ghost devices → device keys logged (ADR-030) | Log rewrite → append-only proofs | Public log | — | — | — |
| Account lifecycle | Takeover via recovery → Registration Lock + rate limits + alerts | — | Security alerts to all devices | Deletion leaks reason → "deleted" only | — | — |
| Client hardening | Repackaged app → Play Integrity / App Attest as risk signals | OTA tampering → signed updates or OTA disabled | — | Backups, logs, caches, clipboard → allowBackup=false, no sensitive logs, clipboard auto-clear | — | Deep-link injection → strict validation |

## 5. Phase 1 controls (still in place)
- No analytics/ads SDKs. Persistence is limited to the OS keystore (identity only).
- `allowBackup=false`; minimal Android permissions; contacts/location/storage blocked.
- OS CSPRNG for every code (`lib/random.ts`); no `Math.random` for identifiers.
- Untrusted avatar configs sanitised; tests cover hostile input.
- Ghost Mode visibility centralised and unit-tested (defaults deny; reciprocity).
- Locked-chat entry point always visible, so it doesn't reveal whether locked chats exist.
- OTA updates disabled.

## 5b. Phase 2 controls (identity server + client)

Each control below is covered by a test in `server/tests/api.rs`,
`__tests__/identity.test.ts`, or the browser run described in `docs/PHASES.md`.

| Threat | Control |
|---|---|
| Server learns secrets | Only public keys, signatures, SHA-256 of the recovery verifier, and Argon2id of the PIN verifier reach the server. |
| Replay of identity requests | 32-byte single-use challenges, 120 s TTL, bound to a purpose. Signatures cover the purpose, the nonce and every field that matters. |
| Signature malleability / weak keys | `verify_strict` (rejects small-order keys and non-canonical signatures). |
| Stolen refresh token | Refresh also needs a device-key signature. Rotation on every use. Reuse of an old token revokes the session. Idle limit 30 days. |
| Stolen access token | 15 min TTL, stored hashed, deleted on refresh, logout or revocation. |
| Token leakage in logs | Access log records method, route *template*, status and latency only: no paths, headers or bodies. |
| SQL injection | sqlx 0.9 rejects non-static SQL at compile time. Every value is a bind parameter. |
| Broken object-level authz | Handler checks plus **RLS with FORCE** on every per-user table. The runtime role `sky_app` owns nothing and has no DDL. Tested directly against Postgres. |
| Username enumeration | Exact match only. Hidden, blocked and missing all give the same 404. 30 lookups/min/device and 500/day/account. Availability limited to 60/min/IP. |
| Learning who blocked you | Directory, requests and QR all answer as if the blocker doesn't exist. Blocks are never announced. |
| Pairing-code brute force | 40-bit server-generated codes stored as HMAC (server secret), 5 min, single use. 5 failures/10 min/device and 20/IP, then 429 even for correct codes. |
| QR token leakage | One live token per account, stored hashed. Rotating kills old links at once. A scan creates a request, never a connection. |
| Account takeover via recovery | Recovery key verifier plus Registration Lock PIN (Argon2id). Per-account backoff 2ⁿ s up to 24 h for wrong PINs (with a correct key), plus 10/hour/IP. Success revokes every device, session, QR token and pairing code, and the old phone is told. |
| Recovery lockout by strangers | A wrong recovery key (160-bit, unguessable) never counts toward the account backoff, so knowing a username isn't enough to block the owner's restore. Tested. |
| Unlocked phone removes the lock | Changing or removing Registration Lock needs the current PIN, under the same backoff. Tested. |
| Irreversible deletion with a token | `DELETE /v1/me` needs a fresh single-use challenge signed by the device key; a bearer token alone is refused. Tested. |
| Unsigned requests burning server CPU | Sign-up checks the signature before the server-side Argon2id. |
| Oversized / hostile input | 16 KiB body limit. `deny_unknown_fields` on profile updates. Text length and control-character checks. Avatar ≤ 2 KiB JSON object, sanitised again on the client. |
| Cross-site use of the API | CORS off by default. Exact allow-list only for the web preview, never credentials. |
| Device secrets at rest (client) | OS keystore, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, no iCloud/backup sync, `allowBackup=false`. |
| Camera misuse | Permission asked only when the person taps “Scan with camera”. Pasting a link works without it. |
| Supply chain | CI pins actions to commit SHAs and runs gitleaks over full history, `npm audit`, `cargo audit` and an SPDX SBOM. |

## 5c. Phase 3 controls (1:1 relay + client)

Tested in `server/tests/api.rs` (22 tests), `__tests__/messaging.test.ts` and the
two-user browser run in `docs/PHASES.md`.

| Threat | Control |
|---|---|
| Server reads messages | Sealed on the phone (ADR-014). The relay stores and forwards opaque bytes ≤ 64 KiB. A browser check confirms no plaintext in socket frames. |
| Server or attacker swaps a peer's key | Message keys are signed by the device identity key; checked on upload and again on the recipient's phone. A changed identity shows a notice in the chat. |
| Malformed or hostile ciphertext | Decrypt failure or schema failure → dropped. Strict validation of ids, lengths, TTLs, emoji and voice metadata. Peers can only edit or delete their own messages. |
| Messages to strangers / spam | Send and key lookup need an accepted connection (404 otherwise). 120 sends/min/account. |
| Reading someone else's queue | RLS: only the recipient can read or delete an envelope; the sender can only insert. Tested from SQL as `sky_app`. |
| Undelivered data lingering | TTL 5 s–7 days set by the sender's chat timer. Expired envelopes are never served and are purged by the sweeper. Delivered envelopes are deleted on ack. |
| Voice notes | Opaque blobs ≤ 2 MiB, readable only by the two accounts, `Cache-Control: no-store`, expire with the chat timer. Playback cache file deleted after use. |
| Presence / receipt leakage | Ghost rules at the relay (ADR-015). Mutual opt-in for receipts and typing; Close Circle and a live socket for "active". Nothing stored. |
| Stolen session keeps a live socket | Socket auth expires with the session: revocation (logout, refresh reuse, recovery, deletion) closes it at once, and a 60 s check catches anything else. |
| Socket abuse | Auth within 10 s, 16 KiB frames, 60 typing signals/min, bounded per-socket queue. |
| Microphone | Asked only when the person taps Voice; denial changes nothing else. Background recording off. |

### Elevated database access (`sky.system`)

These are the only places that lift RLS, each for one transaction:
token lookup (`auth.rs`), registration, sign-in device lookup, refresh, recovery
(`routes/identity.rs`), connecting two accounts (accept, mutual request, pairing), removing a
connection, blocking (it clears the other side's rows), QR token lookup, pairing redemption,
the block check (`db::blocked_between`), account deletion, and the expiry sweeper.
Phase 3 adds: the connection check before sending or fetching keys, the mutual-grant
check for receipts and typing, and the Close Circle check for "active".

## 5d. Phase 4 controls (Signal protocol)

| Threat | Control |
|---|---|
| Recorded traffic decrypted after a key theft | Double Ratchet: forward secrecy and post-compromise security. PQXDH adds ML-KEM-1024, so recorded first messages resist a future quantum computer. |
| Directory swaps someone's key | Each Signal identity is signed by that device's SKY key and checked on the phone. Safety numbers (60 digits or QR) let people confirm in person. A changed key is shown; for verified people, sending stops until approved. |
| One-time prekey reuse | The server hands out each one once (`FOR UPDATE SKIP LOCKED`, then deleted); the phone deletes the private half after use. Kyber one-time and last-resort keys share one id space that never reuses ids. |
| Stale device list (new phone, restore) | The server refuses sends that don't name the recipient's live devices; the phone refetches keys and the identity policy runs. |
| Replay, reordering, tampering | Handled by libsignal (tested: replay and bit flips refused, out-of-order accepted). |
| Message length | Padded to 256-byte buckets before encryption. |
| Signal state on the phone | Session and prekey records in SQLCipher (refuses to run unencrypted); identity key in the OS keystore. Both wiped on sign-out. |
| Native bridge leaks keys in errors | Only the exception's type crosses to JS; no messages or key data are logged. |
| Relay learns who messages whom | Sealed sender (ADR-018): sealed envelopes store no sender. The certificate chains to a pinned root, and libsignal binds it to the sealing key. Still visible: recipient, time, size and IP address. |
| Strangers spam via anonymous sends | Sealed sends need the recipient's access key (shared only with connections, rotated when one leaves), plus IP and per-recipient rate limits, and are message-only. |
| Rogue linked device | Linking needs a signature from an existing device over the exact new device key, and the HPKE payload opens only with the QR's key (camera only). The approving phone shows the device's name and a scam warning and requires confirmation (QR phishing). At most 5 devices; same identity required by server and app. Removal needs a fresh signature. |
| Silent device added | Security events (linked, removed, restored) are recorded for 90 days and pushed live to every device; shown under Linked devices. |
| Broken session loses messages | Retry receipts: reset and re-request once; the sender resends once (rate limited, in-memory, never past the message's own expiry, same envelope kind). |
| Forged "sync" from someone else | Sync copies are accepted only from my own identity (checked by the session, not the relay's label). |

## 5e. Phase 5 controls (ephemeral media)

| Threat | Control |
|---|---|
| Recipient keeps re-opening a view-once photo | The server counts views (atomic conditional update) and refuses once used up; the bytes need a ticket from that count; the last view deletes the blob. A modified app can't get more views. |
| Guessing or reusing blob links | Blob ids are random UUIDs, readable only by sender and recipient accounts (RLS), and only with an HMAC ticket bound to blob, account and a 60 s expiry. |
| Sender re-reads a view-limited photo, or a linked device of theirs does | The server refuses opens by the owner account for limited blobs. |
| Media outlives the message | Blobs expire with the chat timer (refused past it, swept), are deleted at the last view, and are revoked when the sender deletes the message. |
| Photo metadata leaks location or device | Re-encoded as JPEG, then every APP1–APP15 and COM segment is removed by a tested parser. Anything it can't parse is not sent. |
| Decrypted photos left on disk | Decrypted only into memory (data URIs); picker and encoder files are deleted right after reading. Voice playback uses a private cache file deleted when it ends (since Phase 3). |
| Screenshots of view-limited photos | Android: FLAG_SECURE while the viewer is open. iOS: detected and reported in the chat; app-switcher snapshot blurred. Android 14+ detects screenshots elsewhere in a chat. **No absolute prevention:** another camera, older Androids and modified apps can still copy. |
| Picker used as a way into the photo library | The system picker returns only the picked photo; SKY holds no photo-library, media or storage permission (blocked in the build, checked in CI). |

## 5f. Phase 6 controls (personalisation)

| Threat | Control |
|---|---|
| Someone renames people or changes chat settings on my phone | `prefs` is accepted only inside a sync from my own identity (the session authenticates it). Every field is validated against values the app offers; unknown keys refuse the whole update. Chat lock can't be changed by a sync. |
| Aliases or pictures leak to the person or to SKY | Aliases travel only to my own devices, end to end. Contact pictures never leave the phone. |
| Unwanted duo stickers | Consent travels end to end in both directions. The sender's app needs both; **the receiving phone drops duo stickers from anyone it hasn't allowed**, whatever the sender's app does. |
| GIF provider tracks users | The server proxies search and media. The provider sees SKY's address, key and search words, not the user's IP or identity. No user ids are sent; the words aren't logged. |
| GIF proxy used for SSRF | Media URLs are HMAC-signed by the server and must be on the provider's media-host allowlist, over HTTPS. Redirects are off, the size is capped, and only `image/gif` or `image/webp` is passed on. All tested against a hostile mock. |
| GIFs as tracking links in chats | GIFs are re-sent as encrypted attachments (`gif` kind has no URL field). Recipients never contact the provider. The app checks magic bytes before sending. |
| Reactions or polls used to smuggle text or break layouts | Reactions must be emoji only (no letters, spaces or bidi marks, at most 16 units). Poll questions, options and ids are length- and pattern-checked; a vote is applied only if every option exists, with no repeats, and one at most in a one-answer poll. A late "remove" only removes the reaction it names. |
| Hostile media from a contact | Received photos must start as JPEG and GIFs must match their declared GIF/WebP signature before any decoder sees them. |
| Decrypted media cached to disk | Photos and GIFs are decrypted into memory (data URIs). expo-image uses `cachePolicy="none"`. Camera, picker and encoder files are deleted at once. SKY Camera captures to base64, not a file. |
| Selfie data | Shrunk to 96 px in memory, its file deleted, used for two colour medians, then dropped. No face detection, geometry or template. Never uploaded. |
| Effects harm accessibility | Effects are optional, off under Reduce Motion, and play once. GIFs don't animate under Reduce Motion. Every camera gesture has a button. |

## 5g. Phase 7 controls (advanced privacy)

| Threat | Control |
|---|---|
| Someone with my unlocked phone opens a locked chat or the Vault | PIN (or biometrics) to open. Content is sealed with a key only the PIN unwraps (ADR-021), not merely hidden. Auto-lock after 0 s–1 h in the background. |
| Guessing the PIN on the phone | Escalating lockout stored in the keystore (survives restarts, counts PIN changes); optional wipe after N failures, off by default. |
| Being forced to unlock | Decoy PIN opens a believable second space. Socially protective only (stated in the app). |
| Locked content leaking through the open database, backups or snapshots | Sealed segments inside SQLCipher; `allowBackup=false`; new messages for locked chats are sealed on arrival with the public key; screenshots, recordings and recents thumbnails blocked on Android for locked chats, the Vault and the lock screen; iOS app-switcher blur. |
| New fingerprint enrolled by someone else unlocks chats | The biometric key is invalidated by the OS on new enrollment. |
| Malicious files | Extension and content must agree (PDF, ZIP-based Office/ODF, valid UTF-8 text); apps, HTML and scripts refused; names stripped of paths and bidi tricks; checked on both phones before anything opens them. SKY doesn't parse PDFs or Office files itself. |
| Files lingering | Server: expiry, view limit 1, revocation. Phone: decrypted in memory; system-viewer copies deleted when SKY returns or at next launch. Recipients can keep copies (stated). |
| Storage abuse | 16 MiB per blob, 200 MiB of unexpired blobs per account, checked in the server and the database. |
| My IP address seen by SKY or my network | Optional Network Protection (Android): Tor via Orbot or my proxy, fail-closed, DNS through SOCKS. |
| An abandoned account lingering | Opt-in server-side deletion after 30 d–1 yr of inactivity; only a date is stored, visible only to me. |

## 5h. Phase 8 controls (push and Remote VIBE)

| Threat | Control |
|---|---|
| Google or Apple learn who messages whom, or what | Payloads encrypted per device (ADR-022); no names or content outside the box; iOS alerts are generic. They still see that a push reached a token, and when. |
| Notification previews leak messages | "New message" only; no text, no sender. VIBEs show only the name as saved (never for locked chats). Lock-screen visibility is private on Android. |
| VIBE spam or harassment | Mutual opt-in enforced by the server; connections only; blocks end it; the recipient's cooldown plus 20 an hour per pair, 60 an hour per sender, and a burst guard; "Nobody" turns it off; muting on the phone. |
| A VIBE bypasses Do Not Disturb or silent mode | Delivered as a notification on a channel without `bypassDnd`; iOS uses the default alert sound. SKY never vibrates the phone on its own for a VIBE. |
| Delivery receipts reveal presence | "Delivered to device" is a one-shot confirmation for that VIBE only; there is no online status or read receipt for VIBEs. |
| A stolen or old push token | A token belongs to one device; cleared when the device is removed or the account restored; deleted when the provider says it's gone. Pushes contain nothing readable without that device's key. |
| Wake pushes as a timing side channel | Only for new messages, only to offline devices, at most every 30 s per device, same shape as every other push. |
| The confirmation leaks the IP address around Tor | Sent only after Network Protection is applied in the handler, or not at all. |

## 5i. Phase 9 controls (groups, MLS)

| Threat | Control |
|---|---|
| The server reads group messages or the group's name | MLS (OpenMLS, ADR-023); the name and description travel inside the group. Link previews are sealed with a key that is only in the link. |
| A removed member or a revoked device keeps reading | Queued messages deleted and delivery stopped in the same transaction; the next commit changes the keys. Any member online commits a pending removal. |
| The server, or a malicious member, adds a hidden reader ("ghost member") | Delivery is limited to roster accounts. Clients check every commit's adds against the roster and warn in the chat. Since Phase 12 every device key must be in the public log (ADR-030), so the server can't invent devices, and admins' phones add a new person only with an admin's signed approval or a link proof (ADR-031), so the server can't add real accounts by itself either. |
| Someone else's device joins with a stolen key package or welcome | Key packages are bound to the uploading device and its pinned signature key; the core checks identities and suites; a welcome only opens for its intended key package (tested). |
| Spam groups and invite floods | Invites from strangers off by default; blocks; group blocks; 10 groups an hour, 30 a day; link expiry, use limits and revocation; optional admin approval. |
| Abuse in a group goes unreported | Report group, with only the messages the reporter picks; leave and block in one step. |
| Desync after a crash between posting a commit and saving state | The commit is saved before it is posted and confirmed after. A crash in between can still leave this device behind; it recovers by leaving and rejoining (tracked gap). |

**Database elevation (`sky.system`)** in the groups routes: since Phase 10, reads run as
the caller under member RLS (migration 0013, ADR-025). Elevation remains in 24 places that
write other people's rows, or that read rows the caller can't see by design (a link's group
before joining, the invitee's blocks, other devices' key packages), each after an explicit
membership or admin check.

**What the server sees in groups:** who is in which group and their roles; device counts;
who posts to which group and when (group senders are not sealed); message sizes, padded
to 256 bytes; and commit timing. It never sees content, names, descriptions or keys.

## 5j. Phase 10 controls (key transparency, backend hardening)

| Threat | Control |
|---|---|
| The server swaps someone's identity key (to read new 1:1 messages) | Key transparency with AKD (ADR-024): the app verifies a lookup proof for every contact against a signed head; a key that differs from the log, a logged change or a tombstone is shown. |
| The server swaps *my* key for others | Self-monitoring: the app checks its own history; a key it didn't make, or its key missing for over an hour, is an alert. |
| The server rewrites or forks the log | Heads are signed; append-only grants in the database; rollback and split-view alerts in the app (evidence kept); public audit endpoints and `sky-server kt-audit`. |
| A buggy or hostile server sends malformed proofs | Proofs verified in Rust (AKD); property tests on garbage proofs; size cap 1 MiB; failures are alerts, never a pass. |
| Address rotation to escape limits | Limits per network range (/24, /48) on top of per-IP limits. |
| Two server instances split sockets and multiply limits | One active instance, enforced with an advisory lock; standby takeover (ADR-025). |
| A critical client bug in the wild | Minimum app version (426 and an update screen). |
| Stolen sessions during an incident | `sky-server revoke-sessions`; incident response plan. |
| Responses cached, sniffed or framed | Strict headers on every response. |
| Parser crashes as remote denial of service | Property tests on every untrusted-input parser (app, server, cores). |
| Banned patterns creeping back (AsyncStorage, logging, dynamic SQL, weak randomness) | SKY's own semgrep rules in CI, with fixtures proving each rule fires. |

## 5k. Phase 11 controls (testing and release)
| Threat | Control |
|---|---|
| A crafted image exploits the platform decoder (zero-click) | Received photos, GIFs and WebP are decoded by pure-Rust decoders with limits and re-encoded before display (ADR-026) |
| A release build ships debuggable, backed up, cleartext or unminified | `scripts/check-apk.sh` checks the built APK in CI: R8, Hermes, flags, pins, exported components, native libraries. MobSF scans it, and untriaged high findings fail |
| Regressions in API authorisation | DAST: `server/tests/dast.rs` runs the OWASP API Top 10 against the live binary in CI |
| Pool exhaustion takes the relay down under load | Fixed (migration 0014) and guarded by `concurrent_sends_never_exhaust_the_pool` (`docs/PERFORMANCE.md`) |
| Identities or IPs in logs | `logs_never_contain_secrets` also checks usernames, route templates and client IPs |
| A vulnerable dependency ships unnoticed | npm audit gate with expiring triage; cargo audit with `--deny warnings` |

## 5l. Phase 12 controls (closing tracked gaps)
| Threat | Control |
|---|---|
| A server shows two people different key logs (split view) | Contacts gossip signed heads in encrypted messages; two signed roots for one epoch raise an alert with both heads kept as evidence; a newer head from a contact catches a rollback (ADR-028) |
| A contact forges a head to raise a false alarm | Gossiped heads count only if the server's pinned key signed them (`kt_head`, strict Ed25519) |
| Abuse in 1:1 chats goes unreported | Report from the chat menu; only picked messages are sent; optional block |
| An inactive account is deleted without warning | One encrypted reminder push 7 days before, at most once per deadline |
| The encrypted database ends up in iCloud or Finder backups | Excluded from backup when it opens (iOS); Android already has `allowBackup=false` |
| Root, jailbreak or hooking tools read SKY's data while unlocked | Heuristic checks, shown as a warning on the privacy dashboard; never blocks (ADR-027) |
| The server makes a member an admin, or hides a removal or a link revocation | Phones keep their own admin list, removals and revoked or used-up links, changed only by admins' `gstate` messages inside MLS; server-made admins are named and ignored (ADR-032) |
| The server puts a real account on a group's member list | Admins' phones add someone new only with a signed approval from an admin device in the MLS tree, or a proof from an invite link's secret; approvals made before someone was removed don't count; unapproved people are named in the chat (ADR-031) |
| The server gives someone an extra device to read their groups | MLS device keys logged under `mls:<username>`; devices are added only if logged, others' adds are checked and flagged, the owner's app checks its own key and shows the logged count (ADR-030) |
| Memory-safety bugs in parsers and decoders | cargo-fuzz with ASan on every core op, the image re-encoders, MLS inspectors and KT verification, in CI |

## 6. Known gaps (tracked)
- **The iOS app doesn't build completely yet** (ADR-029): every Swift module (Signal,
  MLS, device) compiles in CI against LibSignalClient 0.86.7, but the final link failed.
  The likely fix (hiding the core's Rust runtime symbols) is in, but unverified: GitHub
  stopped starting macOS jobs at the account's spending limit. Android is built and
  tested in CI; neither has run on a physical phone yet.
- ~~Undecryptable messages are dropped~~: retry receipts re-request them once (ADR-018).
- **The relay still sees some metadata:** recipients, timing, sizes (padded to 256 B),
  IP addresses, and the sender of receipts and typing (kept identified for Ghost Mode).
  First messages before access keys are exchanged go identified.
- ~~Messages are memory-only~~: kept in SQLCipher since Phase 4 part 1.
- **One active server instance** (ADR-025): a standby takes over, but there is no
  horizontal scaling yet. In-memory rate limits reset on restart.
- ~~One device per account~~: up to 5 linked devices (ADR-018). Linking and history
  transfer are tested end to end in Node, but not yet on two physical phones.
- **Sealed-sender keys:** the trust root's private key must stay offline. Whoever holds
  it (or the server's certificate key) can mint certificates. These only label who sent
  a message: the inner Signal session still authenticates the sender's identity key.
- ~~Reporting is groups-only~~: 1:1 chats report too (Phase 12). Evidence is only the
  messages the reporter picks; a reporter can make up evidence, so reports are leads,
  not proof.
- **Group senders aren't sealed:** the server knows who posts to which group and when.
- ~~Group crash desync~~: a phone left behind (or with unreadable state) rejoins on its
  own (ADR-035). Messages sent while it was out can't be read there. If its device key
  itself is lost, it has to be linked again as a new device.
- **Ghost members, closed for honest admins' phones** (ADR-030, ADR-031):
  - Devices: MLS device keys are in the public log, so the server can't give an
    account an extra device without that key being logged (where the owner sees the
    count) and checked by every member.
  - People: an admin's phone adds someone new only with an approval signed by an admin
    device in the group's tree, or a proof made with an invite link's secret. The
    server can't make either.
  - Roles, removals and link revocations live on the phones (ADR-032), shared by admins
    inside MLS. A server-made admin is named in the chat and doesn't count.
  - What's left: a phone takes its first admin list from the server when it joins (trust
    on first use). A malicious admin can add whoever they like, as in any group chat.
- **Key transparency gossip is between contacts only** (ADR-028): contacts swap signed
  heads once a day inside encrypted messages, so a fork is caught when two people who
  talk to each other were shown different logs, or when the server rolls one of them
  back. Someone with no contacts, or whose contacts all see the same fork, is still
  exposed until an auditor compares. First contact trusts what is logged then. Lookups
  show the server who looks up whom.
- ~~Property tests, not coverage-guided fuzzing~~: Phase 12 adds cargo-fuzz (libFuzzer
  with AddressSanitizer). It covers the image re-encoders, every core op, the MLS
  inspectors the server uses, and KT proof verification (seeded from a real directory),
  for 2 minutes per target on every CI run. The TypeScript parsers keep property tests;
  continuous long runs (OSS-Fuzz) are a later step.
- **Screenshot alerts are best effort:** not on Android before 14 (it would need storage
  access), and a modified client can skip them. FLAG_SECURE covers the photo viewer,
  locked chats, the Vault and the lock screen.
- **GIF search words reach the provider** (through SKY). They aren't tied to a user
  there, but the words themselves may be sensitive. SKY's server sees them too and
  doesn't store them.
- **Media sizes are visible to the relay** (an encrypted photo's size is roughly its
  JPEG size). Padding media to buckets is a possible later step.
- ~~Lock screens and Vault are UI-only~~: sealed with PIN-derived keys (ADR-021).
- **The lock PIN is 6 digits.** With a full copy of the phone's storage *and* the
  SQLCipher key (keystore), it could be brute-forced offline; Argon2id makes each guess
  slow. The lockout and wipe only stop guessing in the app.
- **The decoy is detectable forensically** (two sealed spaces exist), by design.
- **Locked chats' metadata:** chat ids in `lockedIds`, segment counts, sizes and expiry
  times are visible in the database (inside SQLCipher). Contents and names aren't.
- **Network Protection is Android-only** and needs Orbot for Tor. A malicious custom proxy
  sees that you use SKY (not content). Not verified on a device yet.
- ~~Auto-delete reminders aren't sent~~: one encrypted push 7 days before (Phase 12);
  only if notifications are on, so it can be missed.
- **Files opened in another app** can be kept by that app; SKY can't recall them.
- **Push delivery is unverified on devices:** FCM and APNs are tested against mocks only.
  Real delivery needs a Firebase project, an APNs key and phones.
- **Google and Apple see push timing** (that a device got a push, and when), and iOS
  shows the push type ("New VIBE" / "New message"). Network Protection doesn't cover
  pushes: they come through Google Play services or Apple.
- **iOS pushes say only "New VIBE"**: no sender name until SKY opens, and no custom
  patterns. A Notification Service Extension that decrypts on the phone is a later step.
- **Android background limits:** battery restrictions can delay VIBEs; after a force-stop
  nothing arrives until SKY is opened. The app explains this.
- **Server sees VIBE metadata:** who sent a VIBE to whom, the pattern and the time (kept
  for one day), because it enforces consent and limits.
- ~~libsignal licensing~~: compatible, both AGPL-3.0 (ADR-017).
- **Registration Lock vs a stolen database:** someone holding a copy of the database could
  try all 10⁶ PINs offline (Argon2id on both sides makes this slow, not impossible).
  They would also need the recovery key to use the PIN. A hardware-backed secure
  value store (as in Signal's SVR) is the long-term fix. ADR-009.
- **In-memory rate limits reset on restart.** Limits that must survive (recovery PIN
  backoff, VIBE cooldowns, auto-delete) are in the database; one active instance means
  limits can't multiply (ADR-025).
- ~~Client IP behind a proxy~~: fixed. `SKY_TRUSTED_PROXIES` takes the client address
  from Caddy's `X-Forwarded-For` only; anyone else's is ignored (tested, ADR-016).
- **Transport:** TLS 1.3 only at the edge (Caddy, ADR-016). The dev server still speaks
  plain HTTP on localhost. Certificate pinning (ISRG roots) is in the app builds; on iOS,
  ATS pinning covers URLSession, and whether React Native's WebSocket honours it is not
  yet verified on a device.
- **Staging is one VM:** whoever controls that machine (or the hosting provider) sees
  metadata and could serve a modified server. Message content stays encrypted, and
  backups are encrypted to a key held elsewhere.
- Access tokens are bearer tokens, not bound to the device key, so they are usable
  for ≤ 15 min if stolen. Refresh needs the key.
- ~~No security alerts to other devices~~: done (ADR-018). They are shown only while the
  app is open (no push until Phase 8).
- iOS Keychain items can survive an app uninstall, so a reinstall may find the old
  identity. This is acceptable for now; a first-launch marker that clears stale items is
  planned with SQLCipher (Phase 4).
- Argon2id (19 MiB) runs in pure JS. It has not yet been timed on low-end phones.
- SKY ID is 60 bits: good for telling people apart, not a substitute for safety numbers
  (Phase 4).
- `npm audit --omit=dev`: two high advisories in `domutils`, reached only through
  react-native-svg code SKY never calls. They are triaged with a review date in
  `tools/npm-audit/triage.json`, and the CI gate fails on anything untriaged
  (`DEPENDENCIES.md`).

Added in Phase 11:
- **No root/jailbreak warning and no app attestation.** There is no Play Integrity or
  App Attest; a modified app can talk to the server (MASVS-RESILIENCE-1/2/4 gaps). Both
  need a Google Cloud project and an Apple account.
- **iOS backups:** the SQLCipher file isn't yet flagged excluded from iCloud backup. It's
  encrypted, and the key is `ThisDeviceOnly`, so a backup alone doesn't open it.
- **Keyboards:** text fields don't yet ask for an incognito keyboard (Android
  `IME_FLAG_NO_PERSONALIZED_LEARNING`), so a keyboard with learning on may remember
  words typed.
- **Received media decoding:** photos, GIFs and WebP are re-encoded by Rust decoders
  first (ADR-026). Without the native core (web preview) GIF/WebP get only a type check.
  Re-encoding speed on low-end phones isn't measured yet (device plan D-10).
- **Not independently audited or pen-tested.** Briefs are ready (`AUDIT_BRIEF.md`,
  `PENTEST_SCOPE.md`); nothing has been run on physical phones (`DEVICE_TEST_PLAN.md`).
- **No iOS build yet:** the Swift modules have never been compiled.
- **Root and jailbreak checks are heuristics** (ADR-027): anyone in control of the phone
  can hide from them, and some custom ROMs trip them. SKY only warns; it never blocks,
  and it sends nothing about the result to the server.
