# sky.

A privacy-first messenger for Gen Z: expressive like a sticker app, private like Signal,
with a look of its own. **You start invisible.**

> **Status: Phase 1 — interactive prototype.** The interface is real and interactive,
> but nothing is encrypted, stored or sent yet. Every screen says what is real.
> See [`docs/PHASES.md`](docs/PHASES.md).

## Run it

```bash
npm install
npx expo start          # press w for web, or open in Expo Go
npm test                # domain unit tests
npm run typecheck
```

Phase 1 uses only modules bundled in Expo Go. From Phase 2 onwards, native crypto
modules need a development build (`npx expo run:android` / `run:ios`, or EAS).

App state lives in memory, so onboarding starts fresh on every launch (ADR-003).

![Phase 1 screens](docs/screens/phase1-overview.png)

## Docs
- [Architecture](docs/ARCHITECTURE.md)
- [Design system](docs/DESIGN_SYSTEM.md)
- [Threat model](docs/security/THREAT_MODEL.md) · [Security decisions](docs/security/DECISIONS.md)
- [Phases & status](docs/PHASES.md)

## Principles
No phone number, email or real name. No permissions at setup. Messages fade after 24 h.
Ghost Mode for everyone. No homemade crypto. No claim without an implementation and a test.
