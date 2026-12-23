# Security policy

SKY is a privacy-first messenger in development. It is **not yet independently audited**
and must not be relied on for high-risk use. Security claims in the app and in
`docs/security/` describe only what is built and tested.

## Reporting a vulnerability
- Use the contact in `https://<server>/.well-known/security.txt` on a deployed SKY
  server (RFC 9116; configured with `SKY_SECURITY_CONTACT`). Once this repository is
  public, GitHub's private vulnerability reporting (Security → Report a vulnerability)
  works too.
- Please include steps to reproduce, the affected component (app, server, native core,
  deploy), and the version (`X-Sky-App` / Settings footer).
- Don't test against other people's accounts or data, and don't run denial-of-service
  tests against shared servers. Use your own server (`server/README.md`).

We aim to acknowledge reports within 3 working days and to give a first assessment
within 10. Coordinated disclosure: we'll agree a date with you, normally within 90 days.

## Scope
In scope: the app (`src/`, `modules/`), the server (`server/`), the native cores
(`native/sky-mls`, `native/sky-kt`), CI and deploy scripts.

Especially interesting:
- anything that reveals message content, keys or metadata to the server or others;
- bypassing Ghost Mode, view limits, chat lock, decoy PIN or VIBE consent;
- key transparency (a substituted key that clients don't flag);
- group membership (reading after removal).

Out of scope: findings that need a rooted or jailbroken phone with full storage access
(documented limits), denial of service by volume, and missing hardening that is already
listed as a gap in `docs/security/THREAT_MODEL.md` §6, unless you show real impact.

## How we respond
See `docs/security/INCIDENT_RESPONSE.md`. For critical client bugs the server can refuse
old app versions (`SKY_MIN_APP_VERSION`); for credential incidents operators can sign
accounts out everywhere (`sky-server revoke-sessions`).

## Documents
- How SKY's security works: [`docs/WHITEPAPER.md`](docs/WHITEPAPER.md); what the server
  stores: [`docs/PRIVACY.md`](docs/PRIVACY.md).
- Threat model and known gaps: [`docs/security/THREAT_MODEL.md`](docs/security/THREAT_MODEL.md);
  MASVS self-assessment: [`docs/security/MASVS.md`](docs/security/MASVS.md);
  what is tested, and how: [`docs/security/VERIFICATION.md`](docs/security/VERIFICATION.md).
- For outside reviewers: [`AUDIT_BRIEF.md`](docs/security/AUDIT_BRIEF.md),
  [`PENTEST_SCOPE.md`](docs/security/PENTEST_SCOPE.md),
  [`DEVICE_TEST_PLAN.md`](docs/security/DEVICE_TEST_PLAN.md). The bug bounty starts after
  launch ([`BUG_BOUNTY.md`](docs/security/BUG_BOUNTY.md)); until then, report here.
