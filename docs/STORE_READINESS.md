# Store readiness (Phase 11)

What Google Play and the App Store will ask, with SKY's answers drawn from the code and
`docs/PRIVACY.md`. Items marked **To do** need an account, legal text or assets that only
the owner can provide.

## Both stores

| Requirement | Status |
|---|---|
| Privacy policy URL | **To do.** Publish `docs/PRIVACY.md` as plain-language policy on the website, with a legal review for GDPR (controller, legal basis: contract; data-subject rights; EU hosting, ADR-016) |
| In-app account deletion | Done. Settings → Account → Delete account (`AccountSheets.tsx`, `DELETE /v1/me`; cascades, tested) |
| Account deletion on the web (Play requirement) | **To do.** A web page that asks for a signed request from the app, or explains how to delete in-app plus auto-delete. SKY has no email or phone, so it can't verify a web request any other way |
| User-generated content: report | Done. Report people, messages and groups, with only the evidence the reporter chooses (`reports`, 90-day retention) |
| User-generated content: block | Done. Blocking people and groups, enforced by the server (`blocks`, `group_blocks`) |
| User-generated content: moderation and terms | **To do.** Terms of use with a zero-tolerance clause for abusive content (Apple 1.2), a contact for reports, and a documented process for acting on them within 24 hours. The server can disable accounts and groups (incident runbook); the operator needs a staffed process |
| Content rating | Messaging with user-generated content: expect Teen / 12+ (*unrestricted web access: no*; *user interaction: yes*) |
| Encryption export | Uses standard encryption (Signal Protocol, MLS, TLS) for messaging, exempt under EAR 5A992 / mass-market. iOS `usesNonExemptEncryption: true` is set. **To do:** file the annual self-classification report to BIS and answer App Store Connect's export questions |
| Minimum age | 13 (16 in some EU states under GDPR Art. 8). **To do:** add to the terms and onboarding |

## Google Play

**Data safety form:**

| Question | Answer |
|---|---|
| Does the app collect or share any of the required user data types? | Yes (collects; does not share) |
| Is all collected data encrypted in transit? | Yes (TLS 1.2+, certificate pinning) |
| Can users request that data be deleted? | Yes (in-app deletion, automatic deletion after inactivity) |
| Personal info: name | Collected, optional: display name. Purpose: app functionality. Not shared |
| Personal info: user IDs | Collected, required: username and SKY ID. App functionality, account management |
| Photos and videos | **Not collected.** Photos are end-to-end encrypted; the developer can't read them. Google's definition excludes end-to-end encrypted data |
| Audio (voice notes) | Not collected (end-to-end encrypted) |
| Messages | Not collected (end-to-end encrypted) |
| Contacts | Not collected (SKY never reads the address book; the permission is blocked) |
| Location | Not collected (permission blocked, EXIF stripped) |
| App activity, web history, app info and performance, device or other IDs | Not collected. No analytics or crash reporting. Push tokens are used only to deliver notifications, which is exempt as "necessary for the app to function" in Play's guidance, but declare *Device or other IDs → App functionality* to be safe |
| Is data processed ephemerally? | Yes, for queued encrypted messages (deleted on delivery, 7 days at most) |

**Other Play items:**
- **Permissions.** Camera and microphone are declared through Expo's modules and requested
  only on use. Notifications use `POST_NOTIFICATIONS` (Android 13+), asked for on use.
  Photos come through the system Photo Picker, with no media permission (all
  `READ_MEDIA_*` are blocked). No sensitive-permission declarations are needed.
- **Foreground service:** none.
- **Minimum Android version:** 10 (API 29), enforced in the build and checked in the APK.
  Older versions no longer get reasonable security updates (MobSF high finding), and 10
  brings TLS 1.3 by default and mandatory file-based encryption. About 5 % of active
  Android devices are older.
- **Target API level:** Expo SDK 58 targets API 36, which meets Play's 2026 requirement.
  Check it at submission.
- **App signing:** Play App Signing with an upload key. CI signs when the
  `SKY_ANDROID_KEYSTORE_B64` secrets are set (`.github/workflows/ci.yml`). **To do:**
  create the upload key and keep it offline.
- **R8 mapping:** upload `mapping.txt` (a CI artifact) to Play Console, so crash traces
  can be read there. SKY sends none itself.
- **Families policy:** not designed for children; don't opt in.

## App Store

**Privacy "nutrition label":**
- *Data linked to you*: **Contact info → name** (optional display name) and
  **Identifiers → user ID** (username), both for App Functionality.
- *Data not linked to you*: none.
- *Data used to track you*: none.
- Messages, photos, audio and files are end-to-end encrypted. Apple's definitions exclude
  data the developer can't read, so they're not declared.

**Other App Store items:**
- **Purpose strings** (Info.plist): camera, microphone and photo library, each explaining
  the single use. Set through the Expo config plugins (`app.json` plugins). **To do:**
  review the wording on the first iOS build.
- **Privacy manifest** (`PrivacyInfo.xcprivacy`): Expo generates one. Required-reason
  APIs used: UserDefaults (CA92.1, Expo's own use), file timestamps (C617.1) and
  system boot time (35F9.1). **To do:** confirm in the generated manifest on the first
  iOS build.
- **Sign in with Apple:** not required, because SKY offers no third-party sign-in.
- **Guideline 5.1.1(v):** account deletion in-app is done.
- **Push:** APNs key. **To do:** create it in the Apple Developer account
  (`SKY_APNS_*` server settings).
- **iOS build:** not yet produced (Phase 11 gap). The native modules have Swift sources,
  but CI builds Android only.

## Listing copy rules
- Never say "unhackable", "100 % secure", "anonymous" or "military-grade". Say what is
  built: end-to-end encryption with the Signal Protocol and MLS, key transparency, no
  phone number, no ads or trackers.
- Say plainly that SKY has **not yet been independently audited**, until the audit is
  published.
- Screenshots must show real UI with demo accounts, never real people's chats.
