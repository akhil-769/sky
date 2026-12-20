# SKY — Phases & status

Work goes one phase at a time, with a review stop at the end of each.

| # | Phase | Status |
|---|---|---|
| 1 | Product design: brand, design system, navigation, onboarding, all main screens, interactive prototype | **Done — awaiting review** |
| 2 | Identity: device keys, username service, SKY ID, QR, pairing, requests, CI security pipeline | Next |
| 3 | Messaging: real-time 1:1 over WebSockets, replies, reactions, voice notes, Ghost Mode server rules | |
| 4 | Security: libsignal E2EE, key management, safety numbers, SQLCipher, session revocation, hardening, multi-device, transfer | |
| 5 | Ephemeral: server expiry, view limits, screenshot alerts, secure media | |
| 6 | Personalisation: Alias sync, effects, GIFs, SKY Camera, avatar overlay, avatar & duo stickers, selfie assist | |
| 7 | Advanced privacy: real chat lock, decoy PIN, encrypted Vault, files, Network Protection, auto-delete | |
| 8 | Remote Vibe: FCM/APNs push, channels, consent & cooldown on the server | |
| 9 | Groups: MLS, invites, roles, group safety | |
| 10 | Key transparency, backend hardening | |
| 11 | Testing & release: MASTG/MobSF, pen test, independent crypto audit, bug bounty | |

## Phase 1 deliverables

| Deliverable | Where |
|---|---|
| Architecture + threat model outline | `docs/ARCHITECTURE.md`, `docs/security/` |
| Brand design system | `docs/DESIGN_SYSTEM.md`, `src/ui/` |
| Complete navigation | `src/app/` (Expo Router, guarded groups, custom tab bar) |
| Animated onboarding with Ghost Mode | `src/app/onboarding/` |
| Home | `src/app/(app)/(tabs)/chats.tsx` |
| Chat (1:1 + group) | `src/app/(app)/chat/[id].tsx`, `src/features/messaging/` |
| People & identity | `people.tsx`, `qr.tsx`, `pairing.tsx`, `requests.tsx`, `new-group.tsx` |
| SKY Self creator | `src/features/avatar/`, `src/app/(app)/self.tsx` |
| Privacy dashboard | `src/app/(app)/privacy.tsx` |
| Chat personality editor | `src/app/(app)/personality/[id].tsx` |
| SKY Vault interface | `src/app/(app)/vault.tsx` |
| Remote Vibe composer | `src/app/(app)/vibe/[id].tsx` |

### What actually works in Phase 1
- Local messaging: send, reply, react, edit, delete, polls, stickers, avatar stickers.
- Disappearing timers (10 s … 24 h, custom) with a live local sweeper; expiry counts from send time.
- Ghost Mode policy (defaults deny; reciprocal read receipts/typing; Close Circle).
- Alias Mode (private names), per-chat personalities, four app themes, text size, reduced motion.
- SKY Self creator: 17 categories, undo/redo, randomise, saved looks, accessibility & cultural options.
- Real scannable QR with a revocable token; pairing codes with live expiry; recovery key, all from the OS CSPRNG.
- Request inbox with on-device keyword/emoji filters and blurred images.
- Vibe composer with consent/cooldown checks and a local vibration preview.

### Clearly marked as prototype
Nothing is encrypted, persisted or sent over the network. Lock screens and Vault accept
any PIN. Unbuilt features open a phase sheet that says what they will do and when.

### Open questions for review
1. **libsignal is AGPL-3.0** (ADR-002): is an open-source client acceptable?
2. Backend language for Phase 2 (Rust is suggested for shared crypto code with OpenMLS; Go is an alternative).
3. GIF provider choice (licensing + privacy terms) for Phase 6.
