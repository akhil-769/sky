# Security decision records

Short ADRs. Each records the decision, the alternatives and what would make us revisit.

## ADR-001 — Expo with development builds, not Expo Go
**Decision:** Expo SDK 58 with Continuous Native Generation and development builds.
**Why:** libsignal, MLS bindings, SQLCipher, push, camera and Tor all need native code.
Config plugins keep native config reviewable (`app.json`), with no hand-edited native dirs.
**Revisit if:** a required native module can't be integrated via config plugins.

## ADR-002 — 1:1 encryption: libsignal now, MLS for groups; evaluate MLS-for-1:1 later
**Options:** (a) libsignal for 1:1 + MLS for groups; (b) MLS for everything (1:1 = 2-member group).
**Decision:** (a) for launch.
**Why:**
- libsignal is mature, heavily audited, and provides PQXDH + Double Ratchet, sealed sender
  and safety numbers that match the spec directly.
- MLS for 1:1 works, but post-compromise security then depends on regular commits, and
  offline/asynchronous 1:1 setup is less battle-tested than X3DH/PQXDH prekeys.
- Cost: two protocols to maintain and audit. Mitigated by a single `crypto/` module with
  one envelope format and shared key-storage code.
**Constraints to track:**
- libsignal is **AGPL-3.0**. Shipping it means SKY's client must be AGPL-compatible
  (open source), or a different audited library must be chosen. **This needs a product
  and legal decision before Phase 4.**
- libsignal ships Swift and Java/Kotlin bindings, not React Native ones: we need an Expo
  native module wrapping them.
- OpenMLS (MIT) needs UniFFI-generated Kotlin/Swift bindings; maturity of mobile bindings
  must be evaluated in Phase 9.
**Revisit if:** the AGPL constraint is unacceptable, or MLS mobile bindings mature enough
to make a single protocol cheaper to audit.

## ADR-003 — Phase 1 keeps all state in memory
**Decision:** No persistence in Phase 1.
**Why:** The spec forbids sensitive data in AsyncStorage or plain files, and the encrypted
DB arrives in Phase 4. In-memory state can't leak to disk or backups.
**Consequence:** onboarding repeats on each cold start. This is accepted for the prototype.

## ADR-004 — OTA updates disabled
**Decision:** `updates.enabled = false` until code-signed updates are configured and
verified, and security-critical code is excluded from OTA.

## ADR-005 — Human-entered codes use Crockford Base32 from the OS CSPRNG
Recovery key: 160 bits (32 chars). Pairing code: 40 bits (8 chars), 5-minute TTL,
single use, protected by server-side rate limiting and burn-after-N-failures, because
40 bits alone does not resist unlimited online guessing.

## ADR-006 — Presence is never stored
There is no "last seen" field anywhere in the data model. Active status (Close Circle
only) is ephemeral and held in memory on the presence service with no history. Read
receipts and typing are delivered only when the reciprocal rule in
`features/ghost/policy.ts` passes, and the server applies the same rule.

## ADR-007 — Avatars are configs, not images
SKY Self is a small JSON config rendered on-device. Incoming configs are sanitised
(`sanitizeAvatar`) as untrusted input. Selfie-assisted creation (Phase 6) is on-device
only; selfies are never uploaded or retained, and no face geometry is stored.
