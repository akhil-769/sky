import nacl from 'tweetnacl';
import { autoDeleteNotice, openPayload, parsePayload, vibeNotice, VIBE_PATTERNS, VIBE_TIMINGS } from '@/features/push/pushPayload';
import { b64url } from '@/lib/b64';
import { strToU8 } from '@/features/messaging/utf8';

const key = new Uint8Array(32).fill(4);
const seal = (o: unknown, k = key) => {
  const n = nacl.randomBytes(24);
  const ct = nacl.secretbox(strToU8(JSON.stringify(o)), n, k);
  const out = new Uint8Array(24 + ct.length); out.set(n); out.set(ct, 24);
  return b64url(out);
};
const vibe = { t: 'vibe', id: '737545cc-9bf5-4ffd-98a3-5c8a1a3632cc', from: 'mira', p: 'heartbeat', ack: 'A'.repeat(43), at: 1_800_000_000_000 };

describe('push payloads', () => {
  it('open only with this device key and only in the exact shapes', () => {
    expect(openPayload(key, seal({ t: 'msg' }))).toEqual({ t: 'msg' });
    expect(openPayload(key, seal(vibe))).toEqual(vibe);
    expect(openPayload(new Uint8Array(32).fill(5), seal(vibe))).toBeNull();
    expect(openPayload(key, 'not-base64!!')).toBeNull();
    expect(openPayload(key, 42)).toBeNull();
    expect(openPayload(key, seal({ t: 'msg' }).slice(0, 30))).toBeNull();
  });
  it('refuses extra fields, odd senders, unknown patterns and bad tokens', () => {
    expect(parsePayload({ t: 'msg', from: 'x' })).toBeNull();
    expect(parsePayload({ ...vibe, extra: 1 })).toBeNull();
    expect(parsePayload({ ...vibe, from: 'Évil\u202E' })).toBeNull();
    expect(parsePayload({ ...vibe, p: 'earthquake' })).toBeNull();
    expect(parsePayload({ ...vibe, ack: 'short' })).toBeNull();
    expect(parsePayload({ ...vibe, id: 'x' })).toBeNull();
    expect(parsePayload({ ...vibe, at: -1 })).toBeNull();
    expect(parsePayload({ ...vibe, __proto__: { t: 'msg' } })).toEqual(vibe);
  });
  it('the notification shows only who (as saved) and the pattern; stale VIBEs never buzz', () => {
    const v = parsePayload(vibe)!;
    expect(vibeNotice(v as never, 'Mira ✨', vibe.at + 1000)).toEqual({ fresh: true, title: 'VIBE', body: 'Mira ✨ · Heartbeat', channel: 'vibe-heartbeat' });
    expect(vibeNotice(v as never, null, vibe.at + 1000).body).toBe('@mira · Heartbeat');
    const late = vibeNotice(v as never, null, vibe.at + 10 * 60_000);
    expect([late.fresh, late.channel, late.title]).toEqual([false, 'vibe-missed', 'Missed VIBE']);
  });
  it('every pattern has a sane Android timing (starts with a wait, under 3 s)', () => {
    for (const p of VIBE_PATTERNS) {
      const t = VIBE_TIMINGS[p];
      expect(t[0]).toBe(0);
      expect(t.length % 2).toBe(0);
      expect(t.reduce((a, b) => a + b, 0)).toBeLessThan(3000);
    }
  });
});

describe('auto-delete reminder payload (Phase 12)', () => {
  it('accepts exactly { t, on } with a real date', () => {
    expect(parsePayload({ t: 'autodel', on: '2027-01-05' })).toEqual({ t: 'autodel', on: '2027-01-05' });
    for (const bad of [
      { t: 'autodel' }, { t: 'autodel', on: '2027-1-5' }, { t: 'autodel', on: '2027-13-45' },
      { t: 'autodel', on: 20270105 }, { t: 'autodel', on: '2027-01-05', from: 'x' },
    ]) expect(parsePayload(bad)).toBeNull();
  });
  it('says how long is left, and nothing about anyone else', () => {
    const now = Date.UTC(2027, 0, 1, 15);
    expect(autoDeleteNotice('2027-01-08', now).body).toContain('by 2027-01-08 (7 days left)');
    expect(autoDeleteNotice('2027-01-02', now).body).toContain('(1 day left)');
    expect(autoDeleteNotice('2027-01-01', now).body).toContain('today is the last day');
    expect(autoDeleteNotice('2026-12-30', now).body).toContain('today is the last day');
  });
});
