# Dependency security

CI runs four dependency and secret gates on every push (`.github/workflows/ci.yml`):

| Gate | Fails on |
|---|---|
| `npm audit --omit=dev --audit-level=high` | High or critical advisories in shipped JS dependencies |
| `cargo audit --deny warnings` | Any RustSec advisory, including unmaintained or yanked crates |
| gitleaks, full git history | Any detected secret |
| SBOM (SPDX JSON, Syft) | Not a gate. Saved as a build artifact for every run |

## Cryptography dependencies

| Where | Crate / package | Used for |
|---|---|---|
| Client | `@noble/curves` 2.x | Ed25519 device key (sign) |
| Client | `@noble/hashes` 2.x | SHA-256, HKDF, Argon2id |
| Client | `expo-crypto` | OS CSPRNG |
| Client | `expo-secure-store` | Keychain / Android Keystore |
| Server | `ed25519-dalek` 3 / `curve25519-dalek` 5.1 | Signature verification (`verify_strict`) |
| Server | `argon2` 0.5, `sha2`, `hmac`, `subtle` | Password hash, digests, MAC, constant-time compare |
| Client (Android) | `org.signal:libsignal-android` 0.86.5 | Signal protocol: PQXDH, Double Ratchet, safety numbers. ADR-017 |
| Client (iOS, compiled in CI) | `LibSignalClient` v0.86.7 (Signal's repository, pinned tag; prebuilt FFI checked against the SHA-256 Signal-iOS pins) | Same, iOS. 0.86.7 because Signal published no iOS checksum for 0.86.5; same 0.86 line and wire format. ADR-017 |
| Tests only | `@signalapp/libsignal-client` 0.86.6 (exact) | Same library on Node for tests and interop |
| Server | `libsignal-protocol` v0.110.0 (Signal's repository, pinned git tag) | Sealed-sender server and sender certificates only. ADR-018. Needs `protoc` to build |
| Client | `expo-sqlite` with SQLCipher | Encrypted on-device database |
| Client | `tweetnacl` 1.0.3 | Attachment blobs (per-file `secretbox` key carried inside the Signal message); chat lock / Vault: `box` to seal a space, `secretbox` to wrap its key (ADR-021) |
| Client | `expo-notifications` ~58.1, `expo-task-manager` ~58.0 | Push token, notification channels, the handler that opens encrypted pushes (also when SKY is closed). Adds POST_NOTIFICATIONS (asked only when turned on); RECEIVE_BOOT_COMPLETED is blocked |
| Client | `expo-document-picker` ~58.0 | System document picker for files and Vault documents. Uses the system UI: no storage permission (checked in prebuild) |
| Client | `expo-audio`, `expo-file-system` | Voice note recording and playback (no crypto) |
| Client | `expo-image-picker` ~58.0 | System photo picker only (photo-library permission disabled; no camera use) |
| Client | `expo-image-manipulator` ~58.0 | Re-encodes photos to JPEG before metadata stripping (no crypto) |
| Client | `expo-screen-capture` ~58.0 | FLAG_SECURE, screenshot detection (iOS, Android 14+), iOS app-switcher blur |
| Client | `expo-image` ~58.0 | Animated GIF/WebP display; always `cachePolicy="none"` for decrypted media |
| Client | `react-native-view-shot` 6.1.1 (exact) | Flattens SKY Camera edits to base64 JPEG in memory (no temp file) |
| Client | `jpeg-js` 0.4.4 (exact) | Decodes the 96 px selfie copy for colour suggestions (no crypto) |
| Server | `reqwest` 0.13 (rustls, HTTP/2) | GIF provider proxy; push to FCM and APNs (HTTP/2 for APNs). Redirects off |
| Server | `jsonwebtoken` 10 (aws-lc-rs backend) | Signing Google OAuth assertions (RS256) and APNs provider tokens (ES256). No token verification on the server's own auth path |
| Server | `crypto_secretbox` 0.1 (RustCrypto) | Encrypting push payloads per device (XSalsa20-Poly1305, NaCl-compatible; tested against tweetnacl) |
| Server (tests) | `aws-lc-rs` 1.20 | Making throwaway RSA/P-256 keys for the mock push providers at test time (no keys in git) |

The noble libraries have had independent audits and have no dependencies. tweetnacl-js
was audited by Cure53 (2017), has no dependencies, and its PRNG is wired to the OS CSPRNG
(`expo-crypto`) at import.
libsignal is Signal's own library (AGPL-3.0), used by Signal on every platform.
The dalek crates are the de-facto Rust Ed25519 implementation.
| Client (Android; iOS untested) and server | `openmls` =0.9.2, `openmls_rust_crypto`, `openmls_basic_credential`, `openmls_memory_storage`, `openmls_traits` 0.6, `tls_codec` 0.5 | MLS group encryption (RFC 9420), in SKY's crate `native/sky-mls`. The server uses it only to read key packages and handshake headers. ADR-023 |
| Client (Android) | `jni` 0.21 | The JNI entry point of `sky-mls` (no crypto) |
| Build (CI) | `cargo-ndk` 4.1.2 (`--locked`) | Cross-compiling `sky-mls` for Android ABIs in the Gradle build |
| Client (in `sky-mls`) and server | `akd_core` =0.13.1 (features `whatsapp_v1`, `vrf`, `protobuf`), `protobuf` 3 | Key transparency proof verification (VRF, Merkle proofs), in SKY's crate `native/sky-kt`. NCC Group audit (2023). ADR-024 |
| Server | `akd` =0.13.1 (features `whatsapp_v1`, `public_auditing`), `async-trait` | The key directory itself, on SKY's own Postgres storage adapter; audit proofs. ADR-024 |
| Client and server | `ed25519-dalek` 2 | Signing (server) and verifying (app) key transparency heads |
| Client (in `sky-mls`) | `blake3` 1 with the `pure` feature | Pulled in by AKD; the pure-Rust build keeps the Android build free of C/assembly steps |
| Tests only | `proptest` 1, `fast-check` 4 | Property tests of every untrusted-input parser (no runtime code) |
| CI only | `semgrep` 1.190.0 | SAST: SKY's own rules (`tools/semgrep/`) and community rulesets |
| Client (in `sky-mls`) | `jpeg-decoder` 0.3, `jpeg-encoder` 0.7, `gif` 0.14, `image-webp` 0.2 (pure Rust) | Re-encoding received photos, GIFs and WebP before display (no crypto). ADR-026 |
| Client | `jpeg-js` 0.4.4 (exact) | Also the fallback re-encoder for received photos where the native core is absent |
| Build | `expo-build-properties` ~58.0 | R8 minify and resource shrinking, cleartext off in release builds |
| CI only | MobSF v4.7.1 (Docker image pinned by digest) | Static scan of the release APK; untriaged high findings fail (`tools/mobsf/triage.json`) |

## Triage log

### 2026-12-21: RUSTSEC-2026-0620 (curve25519-dalek < 5.1.0, AVX-512 backend)
SKY builds on stable Rust, where 4.1.3's AVX-512 backend is never compiled in, so the
server was not exposed. We upgraded anyway, to `ed25519-dalek` 3.0 / `curve25519-dalek`
5.1.0, so CI can keep `--deny warnings` with no exceptions.

### 2026-12-21: 25 moderate npm advisories (accepted, monitored)
All of them are transitive and come from build tooling, not from code that handles user
input at runtime:

- `glob`, `minimatch` (through `@expo/fingerprint`, `expo` CLI tooling): ReDoS and
  ignore-pattern bypass when globbing *developer-supplied* patterns at build time.
- `css-what` (through `react-native-svg` → `css-select`): parser stack exhaustion on
  deeply nested CSS selectors. SKY never parses CSS from untrusted sources; SVGs are
  drawn from code.

They clear when Expo and react-native-svg update their dependencies. CI fails as soon as
anything high or critical appears.

### Overrides (2026-12-22)
- `plist` → ^5.2.2 (npm `overrides`). GHSA-rwwr-mcmf-whxp is uncontrolled recursion in
  binary plists. The package is reached only through Expo's prebuild tooling
  (`@expo/config-plugins` → `xcode` → `simple-plist`), never shipped in the app.
  plist 5 is ESM-only; `simple-plist` loads it through Node 22's `require(esm)`. Checked
  with a parse/stringify round trip and a full iOS + Android prebuild.
- `jest` and `jest-expo` moved to devDependencies, where test tooling belongs. This
  takes `jsdom`/`parse5` (GHSA-wp8c-jm64-5g84, a DoS) out of the shipped dependency set.


### 2026-12-23: domutils GHSA-42h4-gpjh-8xhf, GHSA-67qx-9g9r-35qr (high; accepted until 2027-03-31)
Published after Phase 10; they turned the CI audit red. Both are denial of service on
deeply nested or wide HTML/XML (and RSS feeds). `domutils` 3.x reaches SKY only through
`react-native-svg` → `css-select`, used by react-native-svg's `SvgCss`/`SvgXml` CSS
inlining, which SKY never calls: it renders only its own SVG components and never parses
received SVG or CSS. No patched 3.x exists; the patched `css-select` 7 is ESM-only, and
react-native-svg 15 still requires `css-select` 5, so an override isn't safe.

The CI audit is now `scripts/audit-npm.mjs`: it fails on any high or critical advisory
unless it is triaged in `tools/npm-audit/triage.json` with a reason and a review date,
and it fails again when that date passes.
