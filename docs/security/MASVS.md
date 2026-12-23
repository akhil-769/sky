# OWASP MASVS v2 checklist (L2 + resilience)

The spec (§25.1) asks for MASVS L2 plus resilience, tested with the MASTG. This is SKY's
self-assessment: for each control, what implements it and how it's checked. It is **not**
a substitute for an independent MASTG assessment (see `PENTEST_SCOPE.md`).

Status: **Met** (implemented and tested in CI) · **Partial** (implemented, but some part is
untested on phones or incomplete) · **Gap** (not implemented; tracked).

| Control | Status | Implementation · Evidence |
|---|---|---|
| **MASVS-STORAGE-1** Sensitive data stored securely | Met (Android); in code (iOS: compiles, app not yet linked or run) | SQLCipher database, key in Keystore/Keychain (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`); locked chats and Vault sealed with PIN-derived keys (Argon2id). `persist.test.ts`, `sealedSpace.test.ts`, `lockKeys.test.ts`. iOS: the database directory is excluded from iCloud and Finder backups when it opens (`modules/sky-device`, ADR-027); it is also ciphertext under a device-only key. |
| **MASVS-STORAGE-2** No leakage of sensitive data | Met | `allowBackup=false` (APK check); no AsyncStorage, no app logging (semgrep rules); decrypted media in memory only (`mediaMemory.test.ts`), FLAG_SECURE on media, locked chats, Vault, lock screen; app-switcher blur on iOS. Keyboard learning: autocorrect off in SKY's text fields, but no platform "incognito keyboard" flag (gap below). |
| **MASVS-CRYPTO-1** Strong, current cryptography | Met | libsignal (PQXDH, Double Ratchet), OpenMLS, AKD, Argon2id, XSalsa20-Poly1305 (tweetnacl), OS random only (`src/lib/random.ts`, semgrep `sky-no-math-random-for-secrets`). No homemade crypto (ADR-017, -023, -024). |
| **MASVS-CRYPTO-2** Key management | Met | Key hierarchy identity → device → session → per-media keys; prekey rotation and refill; keys in platform stores; wiped buffers where the runtime allows (JS strings can't be wiped: documented in the threat model). |
| **MASVS-AUTH-1** Secure authentication | Met | No passwords: device keys sign server challenges; 15-minute access tokens, rotating refresh tokens with reuse detection; Registration Lock. DAST API2 checks; `refresh_rotates_and_reuse_revokes_session`. |
| **MASVS-AUTH-2** Local authentication per platform | Partial | App PIN (Argon2id, escalating lockout); biometric unlock through Keystore/Keychain-bound items (`expo-secure-store` `requireAuthentication`). Not yet verified on phones (D-8). |
| **MASVS-AUTH-3** Extra authentication for sensitive operations | Met | Account deletion and device revocation need a fresh signed challenge; Registration Lock changes need the current PIN. |
| **MASVS-NETWORK-1** All traffic secured | Met | TLS 1.3 at the edge (Caddy), cleartext refused (`usesCleartextTraffic=false`, network security config); APK check. |
| **MASVS-NETWORK-2** Identity pinning | Partial | SPKI pins (ISRG roots, two pins) on Android (network security config) and iOS (ATS). Checked in the APK; rejection on the wire not yet verified on a phone (D-3). iOS WebSocket pinning unverified. |
| **MASVS-PLATFORM-1** Secure IPC | Met | No exported components besides the launcher (APK check); deep links (`sky://`) validated strictly (`parsers.property.test.ts`, `identity.test.ts`, `groups.test.ts`). |
| **MASVS-PLATFORM-2** Secure WebViews | Met | No WebViews at all (`releaseInvariants.test.ts`). |
| **MASVS-PLATFORM-3** Secure UI | Met | FLAG_SECURE on sensitive screens; notifications carry no content (`pushHandler.test.ts`); screenshot alerts where the OS allows. |
| **MASVS-CODE-1** Up-to-date platform | Met | Expo SDK 58 targets the current Android API level; `targetSdkVersion` printed by the APK check. |
| **MASVS-CODE-2** Enforced updates | Met | Server minimum version → 426 and an "Update SKY" screen (`version.test.ts`, `old_apps_are_told_to_update_…`). |
| **MASVS-CODE-3** No known-vulnerable components | Met | `npm audit` (high), `cargo audit` on server and both cores, SBOM; triage in `DEPENDENCIES.md`. |
| **MASVS-CODE-4** Untrusted input validated | Met | Strict parsers for all network/QR/push/storage input, property-tested; received photos, GIFs and WebP re-encoded by pure-Rust decoders with limits (ADR-026); files type-checked by content. |
| **MASVS-RESILIENCE-1** Platform integrity | Partial | Root, jailbreak and hooking heuristics (`modules/sky-device`, ADR-027), shown as a warning on the privacy dashboard and never a block; wording tested in `deviceIntegrity.test.ts`. Not yet run on a rooted or jailbroken phone. No Play Integrity / App Attest (needs Google Cloud and Apple accounts). |
| **MASVS-RESILIENCE-2** Anti-tampering | Gap | Release APK signed with the upload key in CI (when configured); no runtime signature or integrity check. |
| **MASVS-RESILIENCE-3** Anti-static analysis | Partial | R8 obfuscation and Hermes bytecode (APK check). No string encryption, deliberately (no secrets in the app to protect). |
| **MASVS-RESILIENCE-4** Anti-dynamic analysis | Partial | Hooking frameworks (Frida, Xposed, LSPosed, Substrate, libhooker, ElleKit) in SKY's process are reported as an integrity warning (ADR-027); no debugger detection. SKY's security doesn't depend on it: there are no secrets in the app, and the server enforces limits and consent. |
| **MASVS-PRIVACY-1** Minimal access to sensitive data | Met | No contacts, location, storage or media permissions (blocked in the manifest, APK check); camera/mic only on tap after an explanation. |
| **MASVS-PRIVACY-2** Prevents identification | Met | No phone number or email; no analytics, ad or crash SDKs (`releaseInvariants.test.ts`); sealed sender; metadata kept minimal (`PRIVACY.md`). |
| **MASVS-PRIVACY-3** Transparency | Met | Privacy dashboard in the app; `PRIVACY.md`; this checklist and the threat model are public. |
| **MASVS-PRIVACY-4** User control | Met | Ghost Mode, per-person sharing, auto-delete, account deletion, device management, Network Protection. |

## How the MASTG tests map to CI

| MASTG area | Automated in CI | Needs a tester with a phone |
|---|---|---|
| Static analysis (manifest, permissions, binaries) | `scripts/check-apk.sh`, MobSF static scan, permissions check | — |
| Data storage on device | Unit tests of storage code | Inspect app sandbox on a rooted test phone (D-1) |
| Network (TLS, pinning) | Config checks | Interception with a user CA and mitmproxy (D-3) |
| Platform interaction | Exported components, deep-link parsers | Intent fuzzing with drozer (D-4) |
| Code quality (input) | Property tests, semgrep | — |
| Resilience | R8/Hermes check | Frida/objection review (D-9): check the integrity warning fires |

## Tracked gaps from this checklist
1. ~~Root/jailbreak warning (RESILIENCE-1)~~: Phase 12, ADR-027 (heuristic, warns only).
2. Play Integrity and App Attest as abuse signals (RESILIENCE-1/2).
3. ~~iOS: mark the database excluded from iCloud backup (STORAGE-1)~~: Phase 12.
4. Incognito keyboard flag on Android (`IME_FLAG_NO_PERSONALIZED_LEARNING`) for message
   and PIN fields; React Native exposes no prop for it, so it needs a small native
   change (STORAGE-2).

## MobSF baseline (v4.7.1, first full scan of the release APK, 2026-12-23)
- **Score** 41/100, and 44 after minSdk 29. No trackers. Pinning and the domain cleartext policy are recognised as
  secure.
- **High findings and what was done:**
  - Debug certificate, SHA-1 certificate: both come from the debug keystore used by CI
    builds without the upload key. Triaged (`tools/mobsf/triage.json`). The signing step
    rejects an upload key with SHA-1 or MD5.
  - Installable on Android 7.0: **fixed.** minSdk is now 29, and checked in the APK.
  - AES-CBC with PKCS padding: in library code, located through the R8 mapping: media3's
    HLS `Aes128DataSource` (CBC is what HLS specifies; SKY plays no HLS) and a
    Glide-mapped class (expo-image). SKY's own native modules use no `javax.crypto`.
    Triaged on that evidence; the scan prints it on every run.
- **Warnings worth knowing** (from libraries, reviewed):
  - two exported receivers, both guarded by system permissions (FCM `c2dm.SEND`, and
    profileinstaller `DUMP`);
  - SHA-1/MD5 and `java.util.Random` in library code;
  - WebView code paths in dependencies (SKY renders no WebView, enforced by a test);
  - "External storage" and "raw SQL" patterns from library code: SKY's database is
    SQLCipher with parameterised statements, and every storage permission is blocked;
  - `eval`/HTTP strings in the JS bundle, from React Native internals. The production
    bundle secret scan passes.
- The score is a heuristic over many library findings. The gate is "no untriaged high".
