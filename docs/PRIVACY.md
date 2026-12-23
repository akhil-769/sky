# Privacy review (Phase 11)

An inventory of every piece of data the SKY server stores, built from the migrations
(`server/migrations/0001`–`0014`), with how long it is kept and who can read it. This
is the basis for the store data-safety answers (`docs/STORE_READINESS.md`) and the
privacy policy. When a migration adds a column, this file is updated in the same commit.

**The server never holds message content, media content, contact lists, the
phone's address book, plaintext private keys, location, or analytics.** Message and media
bodies arrive end-to-end encrypted (Signal Protocol for 1:1, MLS for groups), and most
1:1 traffic is sealed sender, so the server doesn't know who sent it.

## What the server stores

### Account (`accounts`)
| Data | Why | Kept |
|---|---|---|
| Username, SKY ID (random) | How people find and address you | Until the account is deleted |
| Display name, bio, avatar | Shown to connections (and to strangers only if `strangers_see` allows) | Until changed or deleted |
| Discoverable flag, `strangers_see`, group-invite policy | Your privacy settings | Until deleted |
| Recovery PIN hash (Argon2id), registration-lock salt/hash, failure counter | Account recovery and registration lock | Until deleted |
| `created_at` | Abuse limits | Until deleted |
| `autodelete_days`, `delete_after`, `delete_reminded` | Auto-delete after inactivity (30/90/183/365 days), and the deadline a reminder push went out for | Only while auto-delete is on |

There is no phone number, email address, real name, date of birth or IP address.

### Devices and keys (`devices`, `signal_prekeys`, `mls_key_packages`, `access_keys`)
Device public keys (identity, Signal, key-exchange and MLS signature keys), prekeys,
key packages, the device's name (chosen by you, up to 40 characters), the push token and
platform, and the 32-byte push encryption key. Only **public** keys are stored. The
access key is stored as a hash. Prekeys and key packages are deleted when used. A
revoked device is kept, marked revoked with a reason, so your other devices can show
the security event, and deleted with the account.

### Sessions (`sessions`, `access_tokens`, `refresh_history`, `challenges`)
Hashes of tokens, never the tokens themselves:
- access tokens last 15 minutes and are swept once expired;
- refresh tokens expire after 30 days idle;
- sign-in challenges last 2 minutes and are swept an hour after expiry.

### Social graph (`connections`, `connection_requests`, `blocks`, `ghost_grants`, `qr_tokens`, `pairing_codes`, `vibe_grants`, `vibe_settings`)
Who you're connected to, pending requests, blocks, Ghost and VIBE permissions, and the
hashes of your QR and pairing codes (pairing codes last 5 minutes). The server needs
this graph to enforce who may message whom. It is **the most sensitive metadata the server holds**:
see "Known limits" below.

### Messages in transit (`envelopes`, `envelope_deliveries`, `blobs`)
Encrypted envelopes and encrypted files, queued until delivered.
- Envelopes: kept from 5 seconds to 7 days (the sender's choice), deleted when every
  device has acknowledged them, and swept when they expire.
- Files: deleted on expiry, or 2 minutes after the last allowed view for view-limited
  media.
- Sealed-sender envelopes have no sender field.

### Groups (`groups`, `group_members`, `group_devices`, `group_messages`, `group_deliveries`, `group_invites`, `group_links`, `group_requests`, `group_blocks`, `group_auths`)
Group IDs, members and roles, the MLS epoch, settings, invites and links (link tokens
hashed, with an optional encrypted preview), and encrypted group messages until
delivered or expired (at most 7 days, or the group timer). Signed approvals (ADR-031):
which admin device approved whom, the group epoch and the time, or that someone joined
with a link, and the link's public key. At most the four newest per person per group,
visible to the group's admins, and deleted with the group or the account. The server
already knows who's in which group; these let admins' phones check it. The group's
admin list, removals and link uses that phones share (ADR-032) travel inside MLS and
are kept only on the phones, in the encrypted database. Group names, pictures and
message content are inside MLS and never reach the server.

### Safety (`reports`, `security_events`)
Reports you file (about a group, or a person from a 1:1 chat): the target, the reason, and only the evidence you chose to attach (messages you picked, as your phone decrypted them). The person reported isn't told who reported them.
Security events: device added or removed, recovery, with the device name. **Both are
deleted after 90 days.**

### VIBE (`vibes`)
Sender, recipient, a pattern ID, delivery time, and the acknowledgement hash. Deleted
after 1 day.

### Device linking (`device_links`)
A one-time encrypted hand-over between your devices; deleted after 10 minutes.

### Key transparency (`kt_*`)
The public AKD directory: for each username, a commitment to its identity key and to
the set of its devices' MLS signature keys (ADR-030), plus signed epoch roots. Device
keys are public keys; the log reveals how many devices an account has used for groups
over time to someone who can look it up (yourself, connections and group co-members). Identity keys are public by design. Labels are VRF outputs, so the
directory doesn't list usernames to someone walking it. Kept for the life of the
service: history is what lets you audit it. When an account is deleted, its entry
stops being updated; it can't be erased without breaking the proofs (documented in
ADR-024).

## What the server does not store
- **IP addresses.** They are used only in memory, for rate limiting, in a fixed-window
  counter that resets every minute or hour and on every restart (`server/src/ratelimit.rs`).
  They are never written to the database or the logs.
- **Request logs with identities.** Each request logs only the method, the route
  *template* (`/v1/users/{username}`, never the filled-in value), the status and the
  time taken. `logs_never_contain_secrets` (server/tests/api.rs) runs the API and
  fails if a token, key, username, message body or IP address appears in the log.
- **Online status or last seen.** No API returns either (`no_api_exposes_presence`).
- **Read receipts and typing indicators.** These travel as encrypted messages the
  server can't tell apart from others.
- **Push content.** Push messages carry an encrypted wake-up and no names or text
  (§25.6).

## On the phone
- **Storage.**
  - Messages, contacts, keys and settings live in an SQLCipher database. Its key is held
    in the Android Keystore or iOS Keychain.
  - Private keys never leave the device.
  - `allowBackup=false`, so nothing goes into Google backups.
  - iCloud backup exclusion is a known gap (MASVS.md).
- **Permissions.** None at install; camera, microphone, photos and notifications are each
  asked for only when you use the feature, after an explanation screen
  (`__tests__/releaseInvariants.test.ts`).
- **Third parties.** No analytics, crash reporting, ads or tracking SDKs, enforced by a
  test. GIF search goes through SKY's server, so the GIF provider never sees your IP.

## Deleting data
- **Delete account** (Settings) removes the account row; foreign keys cascade to devices,
  keys, sessions, connections, queued messages, files, group memberships and VIBEs in
  the same transaction.
- **Auto-delete** does the same after the inactivity period you chose (swept every five
  minutes, `sweep()` in server/src/lib.rs). If notifications are on, one encrypted
  reminder push goes out 7 days before (`push::send_auto_delete_reminders`).
- **Group messages already delivered** to other people stay on their phones, as with any
  messenger.

## Known limits (honest list)
1. **The social graph.** The server can see who is connected to whom, and group
   membership, because it enforces message permissions. Sealed sender hides *who sent
   each message*, but not the graph. Hiding it (as in private contact discovery with
   SGX, or anonymous credentials for groups) is future work.
2. **Timing and size.** The server sees when you are online, through your socket and
   your fetches, and the rough size of envelopes. It doesn't store either, but a
   compromised server could observe them live. Network Protection (Tor via Orbot) hides
   your IP from the server.
3. **Push providers.** Google (FCM) and Apple (APNs) see that a SKY wake-up was sent to
   a device token, and when. They never see content or names.
4. **Key transparency.** It is append-only by design, so a deleted account's key
   history remains in the public directory as commitments.
5. **Reports.** These include only what the reporter chose to attach, which is
   plaintext they decided to share.

## Data requests
SKY can hand over only what is listed above. A transparency report template is in
`docs/TRANSPARENCY_REPORT_TEMPLATE.md`.
