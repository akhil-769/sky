# SKY: testing report (Android release)

Status on 2026-12-24, commit `main`. Everything under "Automated" runs on every push in
GitHub Actions (`.github/workflows/ci.yml`) and must pass before a build is kept.
"Not yet run" lists what needs physical phones or outside people. It is not
done, and nothing here claims it is.

## Summary
| Area | What runs | Result |
|---|---|---|
| App logic (TypeScript) | 345 Jest tests in 37 suites | Pass (5 skipped here; they run in their own CI jobs, below) |
| Server (Rust, real PostgreSQL 16) | 23 unit + 67 API tests | Pass (1 performance run is opt-in) |
| Live server, two real clients | Signal integration test over HTTP + WebSocket | Pass |
| Attacks on the live server (DAST) | 19 object-access, 45 auth and 280 malformed-request probes (OWASP API Top 10) | All refused correctly |
| MLS core (Rust, OpenMLS) | 23 tests | Pass |
| Key transparency core (Rust, AKD) | 9 tests (1 seed generator opt-in) | Pass |
| Signal native (Kotlin) | 10 JVM tests + Node ↔ Kotlin interop, both directions | Pass, none skipped (CI checks `skipped="0"`) |
| Fuzzing | 4 libFuzzer targets with AddressSanitizer, 2 min each per run | No crashes |
| Android release APK | R8 + Hermes build; MASVS checks; permission deny-list; MobSF static scan | Pass |
| Android Play bundle (AAB) | bundletool validation; ABIs (arm64-v8a, armeabi-v7a, x86_64); no backup; not debuggable; version code | Pass |
| Android emulator | Release build on Android 14 x86_64: install, nothing granted up front, start, first screen, no crash, no secrets in the log | Pass: first screen after 8 s, still running 20 s later |
| Security gates | Secret scan, dependency advisories (npm + cargo), SBOM | Pass |

## What the automated tests cover, by requirement
| # | Requirement | Main tests |
|---|---|---|
| 1 | Android app | Release APK and AAB builds; emulator smoke test (`scripts/emulator-smoke.sh`); `releaseInvariants` |
| 2 | Registration, login, recovery | `identity`, `linking`, server API tests (signed proofs, Registration Lock, recovery) |
| 3 | Real-time messaging | `messaging`, `signalManager`, `signalRelay.it` (live server), server relay tests |
| 4 | End-to-end encryption | `signal`, `signalInterop` (libsignal in Node ↔ Kotlin), `sealedSender`, `kt`, MLS core tests |
| 5 | Profiles, contact discovery | server directory and connection-request tests; `kt` (key changes are caught) |
| 6 | Photos, video, files, voice | `reencode`, `jpegClean`, `files`, `mp4` (real ffmpeg-made videos), `groupBlobs`, server blob tests |
| 7 | Push | `pushPayload`, `pushHandler`; server push senders against mock FCM/APNs |
| 8 | Delivery and read receipts | `messaging` (1:1, Ghost Mode), `groups` (reciprocal group receipts) |
| 9 | Offline and sync | `persist`, `messaging` (retry, de-duplication), server queue and expiry tests |
| 11 | Groups | `groups` (40 tests: engine, approvals, phone-side state, crash recovery), server MLS tests with real OpenMLS cores |
| 12 | App lock, privacy | `lockKeys`, `lockState`, `sealedSpace`, `networkProtection`, `deviceIntegrity`, `certPinning` |
| 13 | Multiple devices | `linking`; server tests for linking, history transfer, revocation |
| 14 | Disappearing, view-once | server view-limit tests (1:1 and per group member), expiry sweeps; `messaging` |
| 15 | Security, performance | DAST, fuzzing, property tests (`parsers.property`), MobSF; `docs/PERFORMANCE.md` |

Requirement 10 (calls) was removed from scope by the owner on 2026-12-23.

## How the tests were checked
- **Real components, not mocks, where it matters:** libsignal (Node and Kotlin), OpenMLS
  and AKD run for real. The server tests use a real PostgreSQL with the production roles
  and row-level security. DAST attacks the real server binary.
- **Mutation checks:** for new security checks, the code was broken on purpose to
  confirm the tests fail. Recently: group approvals, removals and link revocation
  (ADR-031/032), and group crash recovery (ADR-035). One weak test was found this way
  and strengthened.
- **Media:** cleaned videos were decoded with ffmpeg, which confirmed they still play and carry no
  location or device tags.

## Skipped or opt-in, and why
| Test | Where it runs |
|---|---|
| `signalInterop` (Jest) | The "Signal native" CI job, which first makes the Kotlin side |
| `signalRelay.it` (Jest) | The "Server" CI job, against the live binary |
| `relay_load` (server) | By hand: a 50-pair load run (`docs/PERFORMANCE.md`) |
| `write_fuzz_seeds` (KT) | By hand: regenerates fuzz seeds |

## Not yet run (needs the owner or outside people)
| What | Why it can't run here | Plan |
|---|---|---|
| Physical Android phones | No phones in CI | `docs/security/DEVICE_TEST_PLAN.md` D-1 to D-17, including a low-end phone |
| Real push delivery | Needs your Firebase project and phones | Device test plan (push) |
| Certificate pinning against a real server | Needs your domain and server | Device test plan |
| Tor via Orbot | Needs a phone with Orbot | Device test plan |
| Full messaging between two real phones | Needs the server and two phones | Device test plan; covered in CI by the live two-client test |
| Independent security audit and penetration test | Outside experts, paid | `docs/security/AUDIT_BRIEF.md`, `PENTEST_SCOPE.md` |
| Bug bounty | Runs after launch | `docs/security/BUG_BOUNTY.md` |
| Play Integrity | Needs a Play Console account and a Google Cloud project | After the first Play upload |
| iOS | Out of scope for this Android release | ADR-029 |

## Reproduce locally
```bash
npm ci --ignore-scripts && npx tsc --noEmit && npx jest
```
```bash
cd server && scripts/dev-db.sh start && cargo test --locked
```
```bash
cd native/sky-mls && cargo test --locked
```
```bash
cd native/sky-kt && cargo test --locked
```
