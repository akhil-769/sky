# Deploying SKY (staging): one EU VM

Decision: ADR-016. One Ubuntu 24.04 VM in the EU runs everything:
Caddy (TLS 1.3) → `sky-server` on 127.0.0.1 → PostgreSQL 16 over a local socket.
Nightly encrypted backups. Nothing listens publicly except SSH, 80 and 443.

```
internet ─443─▶ Caddy (TLS 1.3, HSTS, 3 MB body cap, no access log)
                  │ 127.0.0.1:8787, X-Forwarded-For set by Caddy
                  ▼
               sky-server  (OS user `sky`, systemd sandbox, exposure score 1.2)
                  │ unix socket, peer auth → role sky_app (row-level security applies)
                  ▼
               PostgreSQL 16 (localhost only)  ◀── sky-migrate (OS user `skymigrate` → sky_owner)
                  │
                  └─▶ sky-backup (nightly, age-encrypted, no messages or voice notes)
```

## What you need first (only you can do these)
1. **A VM**: Ubuntu 24.04 LTS, EU region (e.g. Hetzner in Germany/Finland or OVH in
   France), about 2 vCPU / 4 GB RAM / 40 GB disk. Add your SSH public key when creating it.
2. **A domain** and a DNS `A` (and `AAAA` if the VM has IPv6) record, e.g.
   `api.yourdomain` → the VM's address. Caddy needs it to get a certificate.
3. **A backup key on your own computer**, never on the server:
   ```bash
   age-keygen -o sky-backup-key.txt
   ```
   Keep that file safe and offline. Its `Public key: age1…` line is the `AGE_RECIPIENT` below.

## Set up the server (once)
On the VM, as root:
```bash
git clone https://github.com/akhil-769/sky.git /opt/sky/src
```
```bash
cd /opt/sky/src/deploy && SKY_DOMAIN=api.yourdomain SKY_ACME_EMAIL=you@yourdomain AGE_RECIPIENT=age1... ./setup-host.sh
```
It is safe to re-run. It never shows or replaces the generated server secret
(`/etc/sky/sky.env`, readable only by root and the `sky` user). If no SSH key is
installed it leaves password login alone instead of locking you out.

### Sealed-sender keys (once)
On your own computer, not the VM, with a `sky-server` binary from the release artifact:
```bash
./sky-server sealed-keys
```
- Keep `TRUST_ROOT_PRIVATE_KEY` offline (a password manager or paper). Never put it on
  the server; you need it only to issue a new server certificate.
- Add the three `SKY_SEALED_SENDER_*` lines to `/etc/sky/sky.env` and restart.
- Build the app with `EXPO_PUBLIC_SKY_TRUST_ROOT=…`. Release builds without it never use
  sealed sender. Without the server lines, the server makes a throwaway root at every
  start (development only).

### Key transparency keys
`setup-host.sh` writes `SKY_KT_SIGNING_KEY` and `SKY_KT_VRF_KEY` into `/etc/sky/sky.env`
when it creates that file. A host set up before Phase 10 needs them added once, before
the Phase 10 server first starts:
```bash
sudo -u sky /opt/sky/bin/sky-server kt-keys   # copy the two SKY_KT_* lines into sky.env
```
- They must never change: the server refuses to open the directory with other keys.
- Print what the app pins, on the VM: `sudo -u sky env $(sudo cat /etc/sky/sky.env | xargs) /opt/sky/bin/sky-server kt-public`,
  then build the app with `EXPO_PUBLIC_SKY_KT_SIGNING_KEY=…` and `EXPO_PUBLIC_SKY_KT_VRF_KEY=…`.
  Release builds without them don't check key transparency (and say so in the app).
- If a server already started without them, it used the public development keys and
  bound the (still empty or test-only) directory to them. Stop it, empty the KT tables as
  the schema owner (`TRUNCATE kt_meta, kt_store, kt_values, kt_heads, kt_pending;`), add the
  keys and start it: the server re-queues every account's stored identity key at start.
- Auditing: anyone can run `sky-server kt-audit https://api.yourdomain` with the pinned
  signing key (`SKY_KT_SIGNING_KEY_PUBLIC=…`) to check that every epoch only added to the log.

### Security contact, minimum app version, incidents
- `SKY_SECURITY_CONTACT=mailto:security@yourdomain` publishes
  `https://api.yourdomain/.well-known/security.txt` (RFC 9116). Without it, that's a 404.
- `SKY_MIN_APP_VERSION=0.10.0` makes older apps show "Update SKY" (for critical fixes).
- `sudo -u sky env $(sudo cat /etc/sky/sky.env | xargs) /opt/sky/bin/sky-server revoke-sessions <username>`
  (or `--everyone`) signs devices out. See `docs/security/INCIDENT_RESPONSE.md`.
- A second `sky-server` on the same database waits as a standby and takes over when the
  active one stops (one active instance, ADR-025).

### Push notifications and VIBEs (optional)
Without these the server sends no pushes; open apps still get everything over their socket.
- **Android (Firebase):** in the Firebase console, create a project with an Android app
  `app.sky.messenger`.
  - Download its `google-services.json` and build the app with
    `SKY_GOOGLE_SERVICES_FILE=/path/to/google-services.json`. It is never committed.
  - Create a service account key for Cloud Messaging. Copy the JSON to
    `/etc/sky/fcm.json` (owner root, group `sky`, mode 0640). Add
    `SKY_FCM_SERVICE_ACCOUNT=/etc/sky/fcm.json` to `/etc/sky/sky.env`.
- **iOS (APNs):** create an APNs key (.p8) in your Apple developer account.
  - Copy it to `/etc/sky/apns.p8` (root:sky, 0640).
  - Add `SKY_APNS_KEY_FILE=/etc/sky/apns.p8`, `SKY_APNS_KEY_ID=…`, `SKY_APNS_TEAM_ID=…` and
    `SKY_APNS_TOPIC=app.sky.messenger` to `/etc/sky/sky.env`. Add `SKY_APNS_SANDBOX=1` for
    development builds.
- Restart. The log line `push providers fcm=true apns=true` confirms it. Payloads are
  encrypted per device, so these providers never see content or names (ADR-022).

## Deploy or upgrade the server
1. On GitHub: **Actions → server-release → Run workflow**. Download the artifact; it
   contains `sky-server` and `sky-server.sha256`.
2. Copy both to the VM, then:
   ```bash
   sudo /opt/sky/src/deploy/deploy.sh ./sky-server "$(cut -d' ' -f1 sky-server.sha256)"
   ```
   It refuses a binary whose checksum doesn't match, runs migrations as the schema
   owner, restarts the server and waits for `/healthz`.
3. Check from your computer: `curl https://api.yourdomain/healthz` prints `ok`.

## Point the app at it
```bash
EXPO_PUBLIC_SKY_API=https://api.yourdomain npx expo start
```
Production has no CORS allow-list: only the native app talks to it. To try the web
preview against staging, add `SKY_CORS_ORIGINS=https://your-preview-origin` to
`/etc/sky/sky.env` and restart.

## Day to day
| Task | Command |
|---|---|
| Status / logs | `systemctl status sky-server` · `journalctl -u sky-server -f` (method, route, status, latency only) |
| Backups | `ls /var/backups/sky` · run now: `systemctl start sky-backup` |
| Restore (on any machine with the key) | `age -d -i sky-backup-key.txt sky-….dump.age \| pg_restore --no-owner -d sky` |
| Off-site copy | install `rclone`, configure a remote, add `RCLONE_REMOTE=remote:bucket/sky` to `/etc/sky/backup.env` |
| Rotate the server secret | edit `/etc/sky/sky.env`, restart. Only live pairing codes stop working |

## What backups contain
Accounts, public keys, connections, blocks and hashed secrets. **Not** queued
messages, voice notes, challenges or sign-in tokens: backing them up would keep
disappearing messages past their timer. Backups are kept 7 days, so a deleted account
is gone from backups within a week.

## Rehearsed
Every step here was run on a fresh Ubuntu 24.04 machine with Postgres 16 and Caddy
2.6 (`localhost` instead of a real domain), apart from systemd, ufw and real
certificates, which need a real VM. Checked:
- **Setup and migrations:** setup is idempotent; migrations run as `sky_owner`.
- **Least privilege:** `sky` can't connect as the owner or switch off row-level security.
- **Edge (Caddy):** TLS 1.2 is refused, HSTS and other headers are set, HTTP redirects, bodies over 3 MB get 413.
- **Real client IPs:** forged `X-Forwarded-For` headers can't dodge rate limits.
- **Messaging:** the two-user messaging test passes 20/20 over HTTPS and secure WebSockets.
- **Backups:** encrypted, and restore works.
