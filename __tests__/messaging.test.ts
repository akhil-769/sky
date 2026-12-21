/// <reference types="jest" />
import { createKx, open, openBlob, pad, PAD_BLOCK, seal, sealBlob, unpad } from '@/features/security/interimBox';
import { decodeWire, encodeWire, MAX_TEXT, type Wire } from '@/features/messaging/protocol';
import { strToU8 } from '@/features/messaging/utf8';

import { extOf, packVoice, unpackVoice } from '@/features/media/packing';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(require('crypto').randomBytes(n)) }));

const ID = 'AbCdEfGhIjKlMnOpQrStUv';

describe('interim box', () => {
  const alice = createKx(), bob = createKx(), eve = createKx();
  const msg = strToU8('meet at the open mic 🎤');

  it('round-trips between the two parties only', () => {
    const sealed = seal(msg, bob.publicKey, alice.secretKey);
    expect(open(sealed, alice.publicKey, bob.secretKey)).toEqual(msg);
    expect(open(sealed, alice.publicKey, eve.secretKey)).toBeNull();
    expect(open(sealed, eve.publicKey, bob.secretKey)).toBeNull(); // not from Eve
  });

  it('rejects any tampering and never throws on junk', () => {
    const sealed = seal(msg, bob.publicKey, alice.secretKey);
    for (const i of [0, 30, sealed.length - 1]) {
      const t = sealed.slice();
      t[i] = t[i]! ^ 1;
      expect(open(t, alice.publicKey, bob.secretKey)).toBeNull();
    }
    expect(open(new Uint8Array(5), alice.publicKey, bob.secretKey)).toBeNull();
  });

  it('uses a fresh nonce every time and hides length within a block', () => {
    const a = seal(msg, bob.publicKey, alice.secretKey);
    const b = seal(msg, bob.publicKey, alice.secretKey);
    expect(a).not.toEqual(b);
    expect(seal(strToU8('k'), bob.publicKey, alice.secretKey).length).toBe(seal(strToU8('x'.repeat(200)), bob.publicKey, alice.secretKey).length);
  });

  it('pads to whole blocks and refuses forged padding', () => {
    for (const n of [0, 1, 251, 252, 253, 1000]) {
      const p = pad(new Uint8Array(n).fill(7));
      expect(p.length % PAD_BLOCK).toBe(0);
      expect(unpad(p)).toEqual(new Uint8Array(n).fill(7));
    }
    const p = pad(new Uint8Array(3));
    p[200] = 1;
    expect(unpad(p)).toBeNull();
    const q = pad(new Uint8Array(3));
    new DataView(q.buffer).setUint32(0, 9999);
    expect(unpad(q)).toBeNull();
  });

  it('seals attachments with a one-off key', () => {
    const data = new Uint8Array(5000).fill(3);
    const { sealed, key } = sealBlob(data);
    expect(openBlob(sealed, key)).toEqual(data);
    const wrong = key.slice();
    wrong[0] = wrong[0]! ^ 1;
    expect(openBlob(sealed, wrong)).toBeNull();
  });
});

describe('wire protocol', () => {
  const ok: Wire[] = [
    { v: 1, t: 'msg', id: ID, body: { kind: 'text', text: 'hi' }, replyTo: ID },
    { v: 1, t: 'msg', id: ID, body: { kind: 'voice', blob: '0b2d6f2c-5a7e-4c1b-9a64-2f0c1e9d8a77', key: 'k'.repeat(43), ms: 4200 } },
    { v: 1, t: 'react', id: ID, emoji: '🔥', on: true },
    { v: 1, t: 'edit', id: ID, text: 'fixed' },
    { v: 1, t: 'delete', id: ID },
    { v: 1, t: 'timer', ttlMs: 3_600_000 },
    { v: 1, t: 'read', ids: [ID] },
  ];
  it.each(ok)('round-trips %#', (w) => expect(decodeWire(encodeWire(w))).toEqual(w));

  const bad: unknown[] = [
    'not json', [], { v: 2, t: 'msg' },
    { v: 1, t: 'msg', id: 'short', body: { kind: 'text', text: 'x' } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'text', text: 'x'.repeat(MAX_TEXT + 1) } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'html', html: '<b>' } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'text', text: 'x' }, replyTo: '../../etc' },
    { v: 1, t: 'timer', ttlMs: 1 }, { v: 1, t: 'timer', ttlMs: 8 * 86_400_000 },
    { v: 1, t: 'read', ids: [] }, { v: 1, t: 'react', id: ID, emoji: '', on: true },
    { v: 1, t: 'msg', id: ID, body: { kind: 'voice', blob: 'b', key: 'k', ms: 999_999 } },
  ];
  it.each(bad)('rejects hostile input %#', (b) => {
    expect(decodeWire(strToU8(typeof b === 'string' ? b : JSON.stringify(b)))).toBeNull();
  });
  it('rejects invalid UTF-8', () => expect(decodeWire(new Uint8Array([0xff, 0xfe]))).toBeNull());
});

describe('voice note packing (container type stays inside the encrypted blob)', () => {
  it('round-trips and rejects unknown containers', () => {
    const audio = new Uint8Array([1, 2, 3, 10, 4]);
    const v = unpackVoice(packVoice('webm', audio));
    expect(v?.ext).toBe('webm');
    expect(Array.from(v!.audio)).toEqual([1, 2, 3, 10, 4]);
    expect(unpackVoice(packVoice('exe', audio))?.ext).toBe('m4a');
    expect(unpackVoice(new Uint8Array([104, 116, 109, 108, 10, 0]))).toBeNull(); // "html\n"
    expect(unpackVoice(new Uint8Array([1, 2, 3]))).toBeNull();
  });
  it('derives the extension from a recording uri', () => {
    expect(extOf('file:///cache/rec-1.m4a')).toBe('m4a');
    expect(extOf('blob:http://x/abc')).toBe('m4a');
  });
});
