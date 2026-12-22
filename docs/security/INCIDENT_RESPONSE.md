# Incident response plan

Short, practical steps for the people who run a SKY server. SKY's design limits what an
incident can expose: the server never holds message content, private keys or contact
lists in plaintext. Metadata (who is connected to whom, when devices were online, push
tokens) is what is at risk, and it is treated as sensitive.

## 1. Roles
- **Incident lead:** decides, keeps the timeline, and makes the call on user notice.
- **Operator:** has access to the VM (SSH keys, FIDO2 where available).
- For a two-person team, both roles may be one person; write everything down anyway.

## 2. Detect and triage (first hour)
Sources:
- vulnerability reports (`SECURITY.md`);
- CI security gates (secrets, advisories);
- server logs (journald: `journalctl -u sky-server`);
- key transparency alerts reported by users;
- auditors (`sky-server kt-audit`).

Severity:
- **Critical:** private keys or server secrets exposed; key transparency signing
  key exposed; remote code execution; a bug that lets one user read another's data.
- **High:** session or token theft at scale; a bypass of consent (VIBE, Ghost Mode,
  view limits); a denial of service that is easy to repeat.
- **Medium/low:** everything else.

## 3. Contain
| Situation | Action |
|---|---|
| Stolen tokens / suspicious sessions | `sky-server revoke-sessions <username>` or `--everyone`. Access tokens die at once, sockets within a minute; devices sign in again with their device keys. |
| A vulnerable app version | Set `SKY_MIN_APP_VERSION` in `/etc/sky/sky.env`, restart. Older apps show "Update SKY"; nothing is deleted. |
| Server compromise suspected | Take the VM off the network (firewall), snapshot the disk for analysis, then rebuild from a clean image (`deploy/README.md`). Never keep serving from a suspect host. |
| `SKY_SERVER_SECRET` exposed | Rotate it and restart. It keys pairing-code hashes, signed GIF media links and 60-second media view tickets; after rotation, live pairing codes, GIF links and open tickets stop working (people make new ones). Nothing else depends on it. |
| Sealed-sender server key exposed | Issue a new server certificate with the offline trust root (`sky-server sealed-keys` on an offline machine), deploy it. If the **trust root** is exposed, ship an app update with a new pinned root. |
| Key transparency signing key exposed | The log itself stays valid (it is append-only and auditable), but heads could be forged. Ship an app update pinning a new key; start a new directory; tell auditors. |
| Database dump exposed | Assume metadata is public. Content and private keys aren't in it. Registration Lock PINs are Argon2id-protected but low entropy: tell users to change their PIN. |
| Push provider credentials exposed | Revoke them in Firebase / Apple and deploy new ones. Payloads are encrypted per device, so old pushes reveal nothing. |

## 4. Eradicate and recover
- Patch, with a test that reproduces the issue, and a review by a second person for
  anything in crypto, auth or key code.
- Deploy through CI only (no hand-built binaries).
- Restore from the last good encrypted backup (`deploy/sky-backup.sh`) if data was
  altered. Backups are encrypted to a key that isn't on the server.

## 5. Tell people
- Users affected by a Critical or High incident are told within 72 hours of
  confirmation: what happened, what was and wasn't exposed, what to do. In plain words.
- Where data-protection law applies (GDPR for the EU staging server), the controller
  notifies the supervisory authority within 72 hours.
- Publish a post-incident note once fixed (no exploit details before most users updated).

## 6. Learn
Within two weeks:
- a blameless write-up (timeline, root cause, what helped, what didn't);
- updates to the threat model, tests and this plan.

## Minimal, content-free logs
The server logs:
- request route templates (never paths with usernames or ids), status codes and timings;
- an `audit` target for operator actions and security events, with counts, never
  content or names.

journald on the VM keeps logs for 14 days (`deploy/setup-host.sh`). There are no
analytics, crash reporters or third-party log services.
