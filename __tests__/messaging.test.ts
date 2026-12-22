/// <reference types="jest" />
import { pad, PAD_BLOCK, unpad } from '@/features/security/padding';
import { openBlob, sealBlob } from '@/features/media/blobCrypto';
import { signalSend } from '@/features/messaging/signalSend';
import { ApiError } from '@/net/api';
import { decodeWire, encodeWire, MAX_TEXT, type Wire } from '@/features/messaging/protocol';
import { strToU8 } from '@/features/messaging/utf8';

import { extOf, packVoice, unpackVoice } from '@/features/media/packing';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(require('crypto').randomBytes(n)) }));

const ID = 'AbCdEfGhIjKlMnOpQrStUv';

describe('padding (before Signal encryption)', () => {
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
});

describe('attachment encryption', () => {
  it('seals attachments with a one-off key, and refuses tampering', () => {
    const data = new Uint8Array(5000).fill(3);
    const { sealed, key } = sealBlob(data);
    expect(openBlob(sealed, key)).toEqual(data);
    const wrong = key.slice();
    wrong[0] = wrong[0]! ^ 1;
    expect(openBlob(sealed, wrong)).toBeNull();
    const t = sealed.slice(); t[40] = t[40]! ^ 1;
    expect(openBlob(t, key)).toBeNull();
    expect(openBlob(new Uint8Array(3), key)).toBeNull();
    expect(sealBlob(data).key).not.toEqual(key);
  });
});

describe('sending follows the server device list', () => {
  const mgr = () => ({ encrypt: jest.fn(async (_to: string, _p: Uint8Array, _o?: { senderCertificate?: Uint8Array }) => ({ body: new Uint8Array([1]), devices: [1], sealed: !!_o?.senderCertificate })), resetSession: jest.fn(async () => {}) });

  it('drops stale sessions and retries once on device_mismatch', async () => {
    const m = mgr();
    const post = jest.fn().mockRejectedValueOnce(new ApiError(409, 'device_mismatch')).mockResolvedValueOnce({ id: 'x' });
    await expect(signalSend(m, 'bob', strToU8('hi'), post)).resolves.toEqual({ id: 'x', sealed: false });
    expect(m.resetSession).toHaveBeenCalledWith('bob');
    expect(m.encrypt).toHaveBeenCalledTimes(2);
  });

  it('gives up after one retry, and never retries other errors', async () => {
    const m = mgr();
    const post = jest.fn().mockRejectedValue(new ApiError(409, 'device_mismatch'));
    await expect(signalSend(m, 'bob', strToU8('hi'), post)).rejects.toThrow('device_mismatch');
    expect(post).toHaveBeenCalledTimes(2);
    const m2 = mgr();
    await expect(signalSend(m2, 'bob', strToU8('hi'), jest.fn().mockRejectedValue(new ApiError(429, 'rate_limited')))).rejects.toThrow();
    expect(m2.resetSession).not.toHaveBeenCalled();
  });

  it('seals when it can, and falls back to identified when the access key is refused', async () => {
    const cert = new Uint8Array([9]);
    const m = mgr();
    const sealedPost = jest.fn().mockResolvedValueOnce({ id: 's' });
    await expect(signalSend(m, 'bob', strToU8('hi'), jest.fn(), { certificate: cert, post: sealedPost })).resolves.toEqual({ id: 's', sealed: true });
    expect(m.encrypt).toHaveBeenCalledWith('bob', expect.anything(), { senderCertificate: cert });

    const m2 = mgr();
    const post = jest.fn().mockResolvedValueOnce({ id: 'i' });
    const refused = jest.fn().mockRejectedValueOnce(new ApiError(401, 'unauthorized'));
    await expect(signalSend(m2, 'bob', strToU8('hi'), post, { certificate: cert, post: refused })).resolves.toEqual({ id: 'i', sealed: false });
    expect(m2.encrypt).toHaveBeenLastCalledWith('bob', expect.anything(), {});
    expect(m2.resetSession).not.toHaveBeenCalled();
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
    { v: 1, t: 'msg', id: ID, body: { kind: 'voice', blob: '0b2d6f2c-5a7e-4c1b-9a64-2f0c1e9d8a77', key: 'k'.repeat(43), ms: 4200, views: 1 } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'image', blob: '0b2d6f2c-5a7e-4c1b-9a64-2f0c1e9d8a77', key: 'k'.repeat(43), w: 2048, h: 1536 } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'image', blob: '0b2d6f2c-5a7e-4c1b-9a64-2f0c1e9d8a77', key: 'k'.repeat(43), w: 600, h: 800, views: 5 } },
    { v: 1, t: 'shot', what: 'chat' },
    { v: 1, t: 'shot', what: 'media' },
    { v: 1, t: 'msg', id: ID, body: { kind: 'text', text: 'yay' }, fx: 'confetti' },
    { v: 1, t: 'msg', id: ID, body: { kind: 'duo', mine: 'laugh', yours: 'wink', caption: 'us fr' } },
    { v: 1, t: 'duo', on: true },
    { v: 1, t: 'duo', on: false },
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
    { v: 1, t: 'msg', id: ID, body: { kind: 'voice', blob: 'b', key: 'k', ms: 100, views: 2 } }, // listen once only
    { v: 1, t: 'msg', id: ID, body: { kind: 'image', blob: 'b', key: 'k', w: 10, h: 10, views: 4 } }, // 1, 2, 3 or 5
    { v: 1, t: 'msg', id: ID, body: { kind: 'image', blob: 'b', key: 'k', w: 0, h: 10 } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'image', blob: 'b', key: 'k', w: 10.5, h: 10 } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'image', blob: 'b', key: 'k', w: 10, h: 99_999 } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'image', blob: 'b'.repeat(41), key: 'k', w: 10, h: 10 } },
    { v: 1, t: 'shot', what: 'everything' },
    { v: 1, t: 'msg', id: ID, body: { kind: 'text', text: 'x' }, fx: 'fireworks' },
    { v: 1, t: 'msg', id: ID, body: { kind: 'duo', mine: 'evil', yours: 'wink', caption: 'x' } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'duo', mine: 'laugh', yours: 'wink', caption: 'x'.repeat(41) } },
    { v: 1, t: 'duo', on: 'yes' },
    { v: 1, t: 'sync', to: 'bob', w: { v: 1, t: 'shot', what: 'chat' } }, // not something devices sync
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
