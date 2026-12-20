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
| Key transparency | Split-view attacks → existing KT design with gossip/auditing | Log rewrite → append-only proofs | Public log | — | — | — |
| Account lifecycle | Takeover via recovery → Registration Lock + rate limits + alerts | — | Security alerts to all devices | Deletion leaks reason → "deleted" only | — | — |
| Client hardening | Repackaged app → Play Integrity / App Attest as risk signals | OTA tampering → signed updates or OTA disabled | — | Backups, logs, caches, clipboard → allowBackup=false, no sensitive logs, clipboard auto-clear | — | Deep-link injection → strict validation |

## 5. Phase 1 controls already in place
- No persistence; no network calls; no analytics/ads SDKs.
- `allowBackup=false`; minimal Android permissions; contacts/location/storage blocked.
- OS CSPRNG for every code (`lib/random.ts`); no `Math.random` for identifiers.
- Untrusted avatar configs sanitised; tests cover hostile input.
- Ghost Mode visibility centralised and unit-tested (defaults deny; reciprocity).
- Locked-chat entry point always visible, so it doesn't reveal whether locked chats exist.
- OTA updates disabled.

## 6. Known gaps (tracked)
- No encryption anywhere yet (Phases 2–4). The UI states this on every chat.
- Lock screens and Vault are UI-only and accept any PIN (labelled).
- libsignal licensing decision pending (ADR-002).
- CI (SAST, dependency and secret scanning, SBOM) not set up yet: Phase 2 deliverable.
- `npm audit` reports advisories in transitive dev/build dependencies; to be triaged
  when CI is set up.
