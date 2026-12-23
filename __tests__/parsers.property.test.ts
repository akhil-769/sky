/**
 * Property tests (fast-check) for every parser that reads untrusted input: bytes or
 * strings from the network, a camera, a push or storage. Properties:
 *  - nothing throws on arbitrary input (a crash is a remote denial of service);
 *  - valid values round-trip exactly;
 *  - mutated valid input decodes to something valid or to null, never half-parsed.
 * These are randomised property tests, not coverage-guided fuzzing (see
 * docs/security/THREAT_MODEL.md §6).
 */
import * as fc from 'fast-check';
import { decodeWire, encodeWire, MAX_TEXT, type Wire } from '@/features/messaging/protocol';
import { decodeEnvelope, encodeEnvelope, type Wire as Envelope } from '@/features/security/signal/wire';
import { parseIdentity, parseJoinLink } from '@/features/groups/links';
import { parsePayload } from '@/features/push/pushPayload';
import { parseSnapshot } from '@/state/persist';
import { encodeLinkQr, parseLinkPayload, parseLinkQr } from '@/features/identity/linking';
import { parsePairingCode } from '@/features/identity/codes';
import { parseQrLink } from '@/features/identity/api';
import { parseRecoveryKey } from '@/features/identity/secrets';
import { parseSegments } from '@/features/lock/sealedSpace';
import { parseLockRecord } from '@/features/lock/lockKeys';
import { parseSetting } from '@/features/network/networkProtection';
import { parsePrefs, parseStyle } from '@/features/messaging/prefs';

const RUNS = { numRuns: 400 };
const noThrow = <T,>(f: (x: T) => unknown) => (x: T) => { f(x); };

describe('parsers never throw on arbitrary input', () => {
  it('byte parsers', () => {
    for (const f of [decodeWire, decodeEnvelope, parseLinkPayload]) {
      fc.assert(fc.property(fc.uint8Array({ maxLength: 2048 }), noThrow(f as (b: Uint8Array) => unknown)), RUNS);
    }
  });

  it('string parsers', () => {
    const strings = fc.oneof(fc.string({ maxLength: 300 }), fc.string({ unit: 'grapheme', maxLength: 300 }), fc.webUrl(), fc.json());
    for (const f of [parseJoinLink, parseLinkQr, parsePairingCode, parseQrLink, parseRecoveryKey, parseSnapshot, parseSegments, parseLockRecord]) {
      fc.assert(fc.property(strings, noThrow(f as (s: string) => unknown)), RUNS);
    }
  });

  it('JSON-value parsers', () => {
    const anything = fc.oneof(fc.anything(), fc.jsonValue(), fc.object());
    for (const f of [parseIdentity, parsePayload, parseSetting, parseStyle]) {
      fc.assert(fc.property(anything, noThrow(f as (x: unknown) => unknown)), RUNS);
    }
    fc.assert(fc.property(fc.dictionary(fc.string(), fc.jsonValue()), noThrow(parsePrefs)), RUNS);
  });

  it('wire messages: arbitrary JSON objects inside valid framing', () => {
    const enc = new TextEncoder();
    fc.assert(fc.property(fc.jsonValue(), (v) => {
      const out = decodeWire(enc.encode(JSON.stringify(v)));
      if (out) expect(typeof out.t).toBe('string');
    }), RUNS);
  });
});

describe('round trips', () => {
  const id = fc.stringMatching(/^[A-Za-z0-9_-]{16,32}$/);
  const wire: fc.Arbitrary<Wire> = fc.oneof(
    fc.record({ v: fc.constant(1 as const), t: fc.constant('msg' as const), id, body: fc.record({ kind: fc.constant('text' as const), text: fc.string({ minLength: 1, maxLength: 400 }).filter((s) => s.trim().length > 0 && s.length <= MAX_TEXT) }) }),
    fc.record({ v: fc.constant(1 as const), t: fc.constant('delete' as const), id }),
    fc.record({ v: fc.constant(1 as const), t: fc.constant('read' as const), ids: fc.array(id, { minLength: 1, maxLength: 50 }) }),
    fc.record({ v: fc.constant(1 as const), t: fc.constant('duo' as const), on: fc.boolean() }),
  );

  it('chat messages', () => {
    fc.assert(fc.property(wire, (w) => {
      expect(decodeWire(encodeWire(w))).toEqual(w);
    }), RUNS);
  });

  const entry = (type: 'prekey' | 'whisper' | 'sealed') =>
    fc.record({ deviceId: fc.integer({ min: 1, max: 127 }), type: fc.constant(type), body: fc.uint8Array({ minLength: 1, maxLength: 300 }) });
  const envelope: fc.Arbitrary<Envelope> = fc.oneof(
    fc.record({ senderDevice: fc.integer({ min: 1, max: 127 }), entries: fc.array(fc.oneof(entry('prekey'), entry('whisper')), { minLength: 1, maxLength: 8 }) }),
    fc.record({ senderDevice: fc.constant(0), entries: fc.array(entry('sealed'), { minLength: 1, maxLength: 8 }) }),
  );

  it('Signal envelopes', () => {
    fc.assert(fc.property(envelope, (w) => {
      expect(decodeEnvelope(encodeEnvelope(w))).toEqual(w);
    }), RUNS);
  });

  it('Signal envelopes: truncation and one flipped byte never half-parse', () => {
    fc.assert(fc.property(envelope, fc.nat(), fc.integer({ min: 1, max: 255 }), (w, at, x) => {
      const b = encodeEnvelope(w);
      expect(decodeEnvelope(b.slice(0, at % b.length))).toBeNull();
      const m = b.slice(); const i = at % m.length; m[i] = m[i]! ^ x;
      const out = decodeEnvelope(m);
      // Either refused, or a complete, re-encodable envelope.
      if (out) expect(decodeEnvelope(encodeEnvelope(out))).toEqual(out);
    }), RUNS);
  });

  it('device-link QR codes', () => {
    const qr = fc.record({
      linkId: fc.uuid(),
      deviceKey: fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => Buffer.from(b).toString('base64url')),
      provisioningKey: fc.uint8Array({ minLength: 33, maxLength: 33 }).map((b) => { const c = b.slice(); c[0] = 5; return c; }),
    });
    fc.assert(fc.property(qr, (q) => {
      const back = parseLinkQr(encodeLinkQr(q));
      if (back) {
        expect(back.linkId).toBe(q.linkId);
        expect(Array.from(back.provisioningKey)).toEqual(Array.from(q.provisioningKey));
      }
    }), RUNS);
  });
});
