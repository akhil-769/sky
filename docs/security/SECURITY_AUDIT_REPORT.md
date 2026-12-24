# SKY: internal security review (Android release)

> **This is not an independent audit.** It was written by the people (and the AI
> assistant) who built SKY, so it can't catch what they all missed. Before SKY is
> offered to the public as secure, outside experts should audit it and run a penetration
> test (`AUDIT_BRIEF.md`, `PENTEST_SCOPE.md`). Nothing here claims SKY can't be hacked.

Date: 2026-12-24. Scope: the Android app, the Rust server and its deployment, the
native cores (Signal via libsignal, MLS via OpenMLS, key transparency via AKD) and CI.
iOS is out of scope.

## Method
- **Threat model:** STRIDE per module, assets and adversaries (`THREAT_MODEL.md`),
  including a malicious server, a network attacker, a malicious contact or group
  member, a stolen unlocked phone and a stolen locked phone.
- **Design review:** each security decision is recorded with its limits and its tests
  (`DECISIONS.md`, ADR-001 to ADR-035). The verification matrix maps each security claim
  to its tests (`VERIFICATION.md`).
- **Automated, on every push:** typecheck, lint, unit and integration tests; DAST
  against the live server (OWASP API Top 10); coverage-guided fuzzing with
  AddressSanitizer; property tests of the parsers; MobSF static analysis of the
  release APK; MASVS checks on the APK; secret scanning; npm and cargo advisories; SBOM.
- **Mutation checks** on the newest security checks (the tests fail when the checks are
  broken on purpose).

## What holds, and how it's shown
| Claim | Evidence |
|---|---|
| The server never sees message content or private keys | Signal and MLS run on the phones; the server stores ciphertext only; tests check the relay's stored bytes |
| 1:1 encryption is the real Signal protocol | libsignal in Node and Kotlin, interop tested both ways |
| Groups use MLS (RFC 9420); removed members can't read new messages | Server tests with real OpenMLS cores |
| The server can't secretly add people or devices to a group | Signed approvals (ADR-031), device keys in key transparency (ADR-030), roles kept on the phones (ADR-032) |
| Key changes are caught | Key transparency with pinned keys and gossip between contacts (ADR-024, 028) |
| Media metadata doesn't leave the phone | JPEG re-encode and segment strip; MP4 cleaning, checked again on receipt (ADR-026, 034) |
| Only the right people get media | Per-recipient tickets; group media for current members only; per-member view limits (ADR-034); DAST object-access probes |
| Database isolation | Row-level security on every table, production roles in tests, least-privilege DB users |
| Local data at rest | SQLCipher; locked chats and Vault sealed with PIN-derived keys (Argon2id); no backups (`allowBackup=false`) |
| No secrets in the app or the repo | Bundle scan, secret scan in CI; signing key and server secrets only in GitHub secrets and `/etc/sky` |
| Hardened release build | R8, Hermes, no cleartext, certificate pinning, no broad permissions (CI deny-list), FLAG_SECURE on sensitive screens |

## Findings from this review
| ID | Severity | Finding | Status |
|---|---|---|---|
| F-01 | High | The server could add people to a group by putting them on the member list | **Fixed:** an admin phone's signed approval is required (ADR-031) |
| F-02 | High | Group admin roles and removals were taken from the server | **Fixed:** they live on the phones, shared by admins inside MLS (ADR-032). Residual: F-12 |
| F-03 | Medium | Sample people and chats were shipped in production builds | **Fixed:** removed; new installs start empty |
| F-04 | Medium | Android keyboards could learn messages, PINs and recovery keys | **Fixed:** every field asks keyboards not to learn (ADR-033) |
| F-05 | Medium | A phone that lost its group state stayed stuck: the server still counted it as in the group | **Fixed:** backup state and automatic rejoin (ADR-035) |
| F-06 | Medium | Shared videos would carry GPS, device and time metadata | **Designed out:** cleaned before sending, checked on receipt (ADR-034) |
| F-07 | Low | Group media needed a server access rule for many readers | **Done safely:** separate group blobs, members only, separate ticket label (ADR-034) |
| F-08 | Low | The incognito-keyboard CI check looked for the wrong file name, so it would fail rather than pass falsely | **Fixed** |

## Open risks (accepted for now, or needing outside work)
| ID | Severity | Risk | Mitigation / next step |
|---|---|---|---|
| F-09 | High | **No independent audit or penetration test** | Commission one before public launch |
| F-10 | High | **Not yet tested on physical phones** (pinning against the real server, push, Tor, biometrics, low-end performance) | Run `DEVICE_TEST_PLAN.md` D-1 to D-17 |
| F-11 | Medium | Video isn't re-encoded: the codec stream reaches Android's media decoder | Container and codec checks; play only on tap; Android runs decoders in a restricted process |
| F-12 | Medium | A phone joining a group trusts the server's first admin list (trust on first use) | Server-made admins after that are flagged in the chat |
| F-13 | Medium | The relay sees metadata: who talks to whom (partly hidden by sealed sender), when, sizes, IP addresses; who posts to which group | Padding, sealed sender for 1:1; Network Protection (Tor via Orbot) for IPs |
| F-14 | Medium | Google sees when a phone gets a push (not the content or sender) | Pushes carry no content or names; push can be turned off |
| F-15 | Medium | With a full copy of the phone's storage *and* its keystore key, the 6-digit lock PIN can be guessed offline | Argon2id slows each guess; a longer PIN option is a later step |
| F-16 | Low | Key transparency gossip only between contacts; someone with no contacts relies on auditors | Public audit tool (`sky-server kt-audit`) |
| F-17 | Low | One active server instance; in-memory rate limits reset on restart | Standby takes over (ADR-025) |
| F-18 | Low | Files and videos opened in another app may be kept by that app | Told to the user before opening |
| F-19 | Info | Release signing key and server secrets don't exist yet | Created by the owner; kept out of git (`docs/DEPLOYMENT.md`) |

## What an independent audit should focus on
1. The Signal integration: session handling, sealed sender, safety numbers, multi-device.
2. The MLS integration: the engine's approval, role and removal checks; crash recovery.
3. Key transparency: proof verification, pinned keys, gossip, first-contact trust.
4. The server's access control (row-level security, ticket MACs, group membership)
   and abuse limits.
5. Media parsing on receipt: JPEG/GIF/WebP re-encoders (Rust), the MP4 checker (TypeScript).
6. Local storage: SQLCipher keys, sealed spaces, the decoy PIN, wipe.
