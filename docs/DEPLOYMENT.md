# Deploying SKY for Android: from nothing to a shared APK and a Play upload

This is the whole path, in order. Steps marked **(you)** need your accounts or your
computer; no one else can do them for you. The server details are in
[`deploy/README.md`](../deploy/README.md); this guide links to it rather than repeating it.

What it costs: the server, the domain, GitHub Actions (public repository) and Firebase
can all be free. Google Play charges a one-time developer registration fee.

## 0. What you'll end up with
| Thing | Where it comes from |
|---|---|
| A server at `https://<you>.duckdns.org` | A free VM + `deploy/` scripts |
| `sky-release.apk`: install directly, share with friends | CI artifact `android-release-<commit>` |
| `sky-release.aab`: upload to Google Play | CI artifact `android-bundle-<commit>` |

## 1. A server (you)
**Shortcut for Oracle:** in the Oracle console open **Cloud Shell** (`>_`), switch its
**Network** menu to **Public Network**, and run the script below. It does steps 1 and 2 and
prints the server's address. It was tested with Oracle's CLI against a stand-in service.
```bash
curl -fsSLO https://raw.githubusercontent.com/akhil-769/sky/main/deploy/oracle-create.sh && bash oracle-create.sh
```

1. Create a free VM: **Oracle Cloud Always Free**, shape *VM.Standard.A1.Flex* (ARM),
   Ubuntu 24.04, 2 OCPU / 12 GB is plenty. Add your SSH public key.
2. Open ports 80 and 443 in the VM's subnet *Security List* in the Oracle console
   (ingress TCP 80 and 443, source `0.0.0.0/0`). `setup-host.sh` opens them in the VM's
   own firewall; it keeps Oracle's iptables rules and doesn't install `ufw` there.
   **Idle VMs:** Oracle can reclaim an Always Free VM that stays mostly idle for 7 days,
   and a small SKY server is mostly idle. Read Oracle's "Always Free Resources" page
   before relying on one, and keep backups off the VM (`RCLONE_REMOTE`).
3. Get a free name at **duckdns.org** and point it at the VM's public IP.
4. Make the backup key on **your computer** (never the server), as `deploy/README.md`
   describes (`age-keygen`).

## 2. Install the server
**Shortcut for Oracle**, in the same Cloud Shell (`SKY_DOMAIN=<you>.duckdns.org` in front of
`bash` uses your own name; without it the address comes from the server's IP through sslip.io,
and moving to another server then means a new app build):
```bash
curl -fsSLO https://raw.githubusercontent.com/akhil-769/sky/main/deploy/install-sky.sh && bash install-sky.sh
```
It covers steps 2 and 3 and prints the four public values for step 6. The `install-test`
workflow runs it on a fresh ARM Ubuntu machine.

1. On GitHub: **Actions → server-release → Run workflow**. When it finishes, download
   `sky-server-linux-aarch64-<commit>` (ARM, for Oracle) or `…-x86_64-…` (other VMs).
2. On the VM, run `setup-host.sh` with your DuckDNS name, then `deploy.sh` with the
   binary and its checksum. Both steps are in `deploy/README.md` ("Set up the server",
   "Deploy or upgrade the server").
3. Check from your computer: `curl https://<you>.duckdns.org/healthz` prints `ok`.

## 3. The keys the app pins (you)
These are **public** values that get built into the app. Make them once and never change them:
1. **Sealed sender:** on your computer, `./sky-server sealed-keys`. Keep
   `TRUST_ROOT_PRIVATE_KEY` offline. Put the three `SKY_SEALED_SENDER_*` lines in the
   server's `/etc/sky/sky.env` and restart. Note the trust root's **public** key.
2. **Key transparency:** `setup-host.sh` already made the server's keys. Print the
   public ones with `kt-public` (command in `deploy/README.md`).

## 4. Push notifications (you, optional but recommended)
1. In the Firebase console, create a project and add an Android app with package
   `app.sky.messenger`. Download `google-services.json`.
2. Create a service account key for Cloud Messaging. Install it on the server as
   `deploy/README.md` describes ("Push notifications").
Without this, SKY works, but messages arrive only while the app is open.

## 5. The signing key (you)
On your computer (Java's `keytool` comes with Android Studio or any JDK):
```bash
keytool -genkeypair -v -keystore sky-upload.jks -alias sky-upload -keyalg RSA -keysize 4096 -sigalg SHA256withRSA -validity 10000
```
- Keep `sky-upload.jks` and its password in a password manager and a second safe place.
  For the APK, losing it means friends must uninstall and reinstall to update. For
  Google Play, the upload key can be reset through Play support.
- Never commit it.

## 6. Tell GitHub (you)
Repository → **Settings → Secrets and variables → Actions**.

**Secrets** (hidden):
| Name | Value |
|---|---|
| `SKY_ANDROID_KEYSTORE_B64` | the keystore as base64: `base64 -w0 sky-upload.jks` (macOS: `base64 -i sky-upload.jks`) |
| `SKY_ANDROID_KEYSTORE_PASSWORD` | its password |
| `SKY_ANDROID_KEY_ALIAS` | `sky-upload` |
| `SKY_GOOGLE_SERVICES_JSON` | the whole content of `google-services.json` |

**Variables** (public, built into the app):
| Name | Value |
|---|---|
| `SKY_API_URL` | `https://<you>.duckdns.org` |
| `SKY_TRUST_ROOT` | the sealed-sender trust root public key (step 3.1) |
| `SKY_KT_SIGNING_KEY` | from `kt-public` (step 3.2) |
| `SKY_KT_VRF_KEY` | from `kt-public` (step 3.2) |

Missing variables don't break the build. Without the trust root the app doesn't use
sealed sender; without the KT keys it doesn't check the key log, and its Key log screen
says "Not checked". Missing secrets give an unsigned
(debug-signed) build that you shouldn't distribute.

## 7. Build
First run **Actions → release-settings → Run workflow**. In under a minute it says which
settings are missing or wrong, without printing them, and whether the server answers.

**Actions → ci → Run workflow** (or push a commit to `main`). When it's green:
- `android-release-<commit>` → `dist/sky-release.apk` and its `.sha256`;
- `android-bundle-<commit>` → `dist/sky-release.aab` and its `.sha256`, plus the
  emulator test's screenshot and log.

Each run gets a higher Android version code automatically (the run number), so every
build can update the previous one.

## 8. Share the APK
1. Send `sky-release.apk` (and the `.sha256` line, so people can check it).
2. On the phone: open it, allow "Install unknown apps" for the app you opened it from,
   install. Android 10 or newer.
3. Updates: install the newer APK over the old one. It must be signed with the same key.

## 9. Google Play
1. Create a Play Console developer account (one-time fee). Personal accounts have to
   run a closed test with real testers for a set time before production. Check the
   current numbers in Play Console, as Google changes them.
2. Create the app. Use **Play App Signing**: Google keeps the app signing key, and your
   `sky-upload.jks` is the upload key.
3. Upload `sky-release.aab` to **Internal testing** first, then closed testing.
4. Fill in the store listing and the **Data safety** form. The answers are in
   [`STORE_READINESS.md`](STORE_READINESS.md) and [`PRIVACY.md`](PRIVACY.md).
5. After the first upload, Play Integrity can be added (needs a Google Cloud project).
   It isn't in this release.

## 10. Before inviting anyone
- Run the device test plan on at least two real phones, one of them low-end:
  [`security/DEVICE_TEST_PLAN.md`](security/DEVICE_TEST_PLAN.md).
- Read [`security/SECURITY_AUDIT_REPORT.md`](security/SECURITY_AUDIT_REPORT.md). It's
  an internal review: get an independent audit before promoting SKY as secure.
- Set `SKY_SECURITY_CONTACT` on the server so people can report problems
  (`deploy/README.md`), and keep [`security/INCIDENT_RESPONSE.md`](security/INCIDENT_RESPONSE.md) at hand.

## Upgrading later
- Server: run **server-release**, then `deploy.sh` with the new binary (migrations run automatically).
- App: push to `main` or run **ci**, then share the new APK or upload the new AAB.
