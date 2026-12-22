import nacl from 'tweetnacl';
import { chatSegments, open, openSpace, parseSegments, seal, sealSpace, stashSegment, sweep, type SpaceContent } from '@/features/lock/sealedSpace';
import type { Chat, Message } from '@/features/messaging/types';

jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n)) }));
const rng = (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n));
const kp = () => nacl.box.keyPair.fromSecretKey(rng(32));
const NOW = 1_800_000_000_000;
const chat = { id: 'u_mira', kind: 'direct', peer: 'mira', members: ['u_mira'], ttlMs: 3_600_000, locked: true } as Chat;
const msg = (id: string, sentAt: number, ttlMs = 3_600_000): Message => ({ id, chatId: 'u_mira', from: 'u_mira', sentAt, ttlMs, kind: 'text', text: `secret ${id}` });

describe('sealed spaces', () => {
  it('anyone with the public key can add; only the secret key reads', () => {
    const k = kp();
    const s = seal(k.publicKey, new Uint8Array([1, 2, 3]), rng);
    expect(open(k.secretKey, s)).toEqual(new Uint8Array([1, 2, 3]));
    expect(open(kp().secretKey, s)).toBeNull();
    expect(open(k.secretKey, s.slice(0, -4) + 'AAAA')).toBeNull();
    expect(open(k.secretKey, '!!')).toBeNull();
  });

  it('round-trips a space and never stores its text in the clear', () => {
    const k = kp();
    const content: SpaceContent = { chats: [chat], messages: { u_mira: [msg('a', NOW - 1000)] }, vault: [{ id: 'n1', kind: 'note', title: 'pins', body: 'locker 42', createdAt: NOW }], stash: [] };
    const segs = sealSpace(k.publicKey, content, NOW, rng);
    const json = JSON.stringify(segs);
    for (const plain of ['secret', 'locker', 'mira', 'pins']) expect(json).not.toContain(plain);
    expect(openSpace(k.secretKey, parseSegments(json), NOW)).toEqual(content);
  });

  it('expired locked messages are deleted without the key', () => {
    const k = kp();
    const segs = [
      ...sealSpace(k.publicKey, { chats: [chat], messages: { u_mira: [msg('old', NOW - 3_000_000)] }, vault: [], stash: [] }, NOW, rng),
      ...chatSegments(k.publicKey, chat, [msg('new', NOW)], NOW, rng),
    ];
    const later = NOW + 1_000_000; // 'old' gone, 'new' still there
    const swept = sweep(segs, later);
    expect(swept.length).toBeLessThan(segs.length);
    expect(swept.some((s) => s.exp === null)).toBe(true); // the chat itself stays
    expect(openSpace(k.secretKey, swept, later).messages.u_mira!.map((m) => m.id)).toEqual(['new']);
  });

  it('merges added chats and stashed arrivals, in order', () => {
    const k = kp();
    const w = { v: 1 as const, t: 'react' as const, id: 'AbCdEfGhIjKlMnOp', emoji: '❤️', on: true };
    const segs = [
      ...chatSegments(k.publicKey, chat, [msg('a', NOW - 10)], NOW, rng),
      stashSegment(k.publicKey, { chatId: 'u_mira', from: 'mira', sentAt: NOW - 5, expiresAt: NOW + 1000, w, mine: false }, rng),
    ];
    const c = openSpace(k.secretKey, segs, NOW);
    expect(c.chats.map((x) => x.id)).toEqual(['u_mira']);
    expect(c.stash).toHaveLength(1);
    expect(c.stash[0]!.w).toEqual(w);
  });

  it('skips junk instead of failing', () => {
    expect(parseSegments('nope')).toEqual([]);
    expect(parseSegments('[{"d":1},{"exp":null,"d":"x"}]')).toEqual([{ exp: null, d: 'x' }]);
    expect(openSpace(kp().secretKey, [{ exp: null, d: 'x' }], NOW).chats).toEqual([]);
  });
});
