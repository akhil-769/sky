# Bug bounty policy (draft for after launch)

**Status: not yet running.** §33 calls for a bug bounty after launch. This is the policy we
will publish then, through a platform (HackerOne, Intigriti or YesWeHack) or on our own
site. Until then, report through `SECURITY.md`. We still credit valid reports, but can't
pay yet.

## Scope
**In scope:**
- the SKY apps from the official stores;
- the production API at `api.<domain>`;
- the source in this repository: app, server, `native/sky-mls`, `native/sky-kt`,
  `modules/`, `deploy/`.

**Out of scope:**
- third-party services (Google FCM, Apple APNs, the GIF provider, app stores);
- staging and test hosts;
- the upstream libraries themselves (libsignal, OpenMLS, AKD, SQLCipher). Report those
  upstream, and tell us if SKY is affected.

## Rewards (USD, guide amounts)

| Severity | Examples | Reward |
|---|---|---|
| Critical | Reading another user's messages, media or keys; remote code execution on a phone or the server; key substitution clients don't detect; access to the production database | 5,000–20,000 |
| High | Account or device takeover; reading after removal from a group; finding who sent a sealed message; bypassing the app lock or decoy PIN without the PIN on an unrooted phone; mass enumeration of private profiles | 1,500–5,000 |
| Medium | Learning another user's connections or group memberships; bypassing view limits, Ghost Mode, VIBE consent or blocks; content in push payloads; crashing every recipient with one message | 400–1,500 |
| Low | Information leaks with limited impact, rate-limit bypasses, missing hardening with a demonstrated effect | 100–400 |

We pay for impact, not for the category. A chain earns the reward for its final impact.
Duplicates go to the first report.

## Not eligible
- Findings that need a rooted or jailbroken phone, or physical access to an unlocked
  phone, unless they break a promise SKY makes for that case (the app lock, the decoy
  PIN, locked chats).
- Known gaps listed in `docs/security/THREAT_MODEL.md` §6 or `docs/security/MASVS.md`,
  unless you show greater impact than documented.
- Volumetric denial of service, spam, and social engineering of staff or users.
- Reports from automated scanners with no demonstrated impact; missing headers with no
  exploit; self-XSS; clickjacking on pages with no actions.
- The metadata the server needs by design, listed in `docs/PRIVACY.md` "Known limits".

## Safe harbour
If you follow this policy, we won't take legal action or ask anyone else to, and we
consider your research authorised under anti-hacking laws. Follow these rules:
- Test only your own accounts, or accounts whose owners agreed.
- Never access, keep or share other people's data. If you reach any, stop, tell us, and
  delete it.
- Don't degrade the service for others.
- Give us 90 days, or until a fix ships if that's sooner, before you disclose. We agree
  publication with you and credit you in the advisory if you want.

## Response targets
- Acknowledgement within 3 working days.
- Triage and severity within 10 working days.
- Critical issues fixed within 14 days.
- Payment within 30 days of triage.
