import { SealedSender, pinnedTrustRoot } from '@/features/messaging/sealedSender';
import { SentLog, remainingTtl } from '@/features/messaging/sentLog';
import { decodeWire, encodeWire } from '@/features/messaging/protocol';
import { b64url } from '@/lib/b64';

jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n)) }));

const root = new Uint8Array(33).fill(7); root[0] = 5;
function setup(pinned: Uint8Array | null, dev: boolean) {
  const store = new Map<string, Uint8Array>();
  const uploads: string[] = [];
  let certCalls = 0;
  const api = {
    certificate: jest.fn(async () => { certCalls++; return { certificate: b64url(new Uint8Array([certCalls])), expires_at: Date.now() + 86_400_000, trust_root: b64url(root) }; }),
    setAccessKey: jest.fn(async (k: string) => { uploads.push(k); }),
  };
  const kv = { getKv: async (k: string) => store.get(k) ?? null, setKv: async (k: string, v: Uint8Array) => { store.set(k, v); } };
  return { s: new SealedSender(kv, api, pinned, dev), api, uploads };
}

describe('sealed sender (app side)', () => {
  it('caches the certificate and refreshes it near expiry', async () => {
    const { s, api } = setup(root, false);
    const c1 = await s.certificate();
    expect(await s.certificate()).toEqual(c1);
    expect(api.certificate).toHaveBeenCalledTimes(1);
    await s.certificate(Date.now() + 86_400_000 - 1000); // < 1 h left
    expect(api.certificate).toHaveBeenCalledTimes(2);
  });

  it('never seals without a trust root, or when the pin and the server disagree', async () => {
    expect(await setup(null, false).s.certificate()).toBeNull();      // release build, no pin
    expect(await setup(null, true).s.certificate()).not.toBeNull();   // development build
    const other = new Uint8Array(33).fill(9); other[0] = 5;
    const { s } = setup(other, false);
    expect(await s.certificate()).toBeNull();
    expect(s.trustRoot()).toEqual(other); // received sealed messages still check the pin
  });

  it('creates and uploads one access key, and rotates it when a holder leaves', async () => {
    const { s, uploads } = setup(root, false);
    const k = await s.myKey();
    expect(await s.myKey()).toBe(k);
    expect(uploads).toEqual([k]);
    await s.sharedWith('bob'); await s.sharedWith('cleo');
    expect(await s.needsMyKey('bob')).toBe(false);
    await s.setPeerKey('bob', 'x'.repeat(22));
    expect(await s.checkHolders(new Set(['bob', 'cleo']))).toBe(false);
    expect(await s.checkHolders(new Set(['cleo']))).toBe(true); // bob was removed
    const k2 = await s.myKey();
    expect(k2).not.toBe(k);
    expect(uploads).toEqual([k, k2]);
    expect(await s.needsMyKey('cleo')).toBe(true); // re-share the new one
    expect(await s.peerKey('bob')).toBeNull();
  });

  it('reads the pinned root from the build', () => {
    expect(pinnedTrustRoot(Buffer.from(root).toString('base64'))).toEqual(root);
    expect(pinnedTrustRoot('nope')).toBeNull();
    expect(pinnedTrustRoot(undefined)).toBeNull();
  });
});

describe('retry receipts', () => {
  const pt = new Uint8Array([1]);
  const now = Date.now();
  const e = (to: string, at = now, expiresAt = now + 86_400_000, kind: 'message' | 'receipt' = 'message') => ({ to, chatId: `u_${to}`, plaintext: pt, kind, at, expiresAt });
  it('resends only the asker’s own envelopes, once, within a day and a rate limit', () => {
    const log = new SentLog();
    log.record('e1', e('bob'));
    log.record('e2', e('cleo'));
    log.record('e3', e('bob', now - 2 * 86_400_000));
    expect(log.takeForRetry('bob', ['e1', 'e2', 'e3', 'nope'], now).length).toBe(1);
    expect(log.takeForRetry('bob', ['e1'], now)).toEqual([]);
    for (let i = 0; i < 40; i++) log.record(`x${i}`, e('dan'));
    expect(log.takeForRetry('dan', Array.from({ length: 40 }, (_, i) => `x${i}`), now).length).toBe(30);
  });

  it('never resends past the message’s timer, and keeps its kind and remaining time', () => {
    const log = new SentLog();
    log.record('short', e('bob', now - 10_000, now - 5_000)); // a 5 s message, expired
    log.record('rcpt', e('bob', now, now + 60_000, 'receipt'));
    const got = log.takeForRetry('bob', ['short', 'rcpt'], now);
    expect(got.map((x) => x.kind)).toEqual(['receipt']);
    expect(remainingTtl(got[0]!, now)).toBe(60);
    expect(remainingTtl({ expiresAt: now + 1000 }, now)).toBe(5);
  });
});

describe('new wire messages', () => {
  const ID = 'abcdefghijklmnop';
  const env = '0b2d6f2c-5a7e-4c1b-9a64-2f0c1e9d8a77';
  it('accepts well-formed ones', () => {
    for (const w of [
      { v: 1, t: 'ak', k: 'A'.repeat(22) },
      { v: 1, t: 'dlv', ids: [ID] },
      { v: 1, t: 'retry', ids: [env] },
      { v: 1, t: 'sync', to: 'mira.k', w: { v: 1, t: 'msg', id: ID, body: { kind: 'text', text: 'hi' } } },
    ] as const) expect(decodeWire(encodeWire(w as never))).toEqual(w);
  });
  it('refuses malformed or nested ones', () => {
    const bad = [
      { v: 1, t: 'ak', k: 'short' },
      { v: 1, t: 'retry', ids: ['not-a-uuid'] },
      { v: 1, t: 'sync', to: 'Mira K', w: { v: 1, t: 'delete', id: ID } },
      { v: 1, t: 'sync', to: 'mira.k', w: { v: 1, t: 'ak', k: 'A'.repeat(22) } },
      { v: 1, t: 'sync', to: 'mira.k', w: { v: 1, t: 'sync', to: 'x.yz', w: { v: 1, t: 'delete', id: ID } } },
    ];
    for (const w of bad) expect(decodeWire(encodeWire(w as never))).toBeNull();
  });
});
