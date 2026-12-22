/**
 * What survives a restart (in the encrypted database), and what never does.
 */
import { initialState } from '@/state/store';
import { mergeSnapshot, parseSnapshot, takeSnapshot } from '@/state/persist';
import type { Chat, Message } from '@/features/messaging/types';
import type { State } from '@/state/types';

jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n)) }));

const NOW = 1_800_000_000_000;
const chat = (peer: string): Chat => ({ id: `u_${peer}`, kind: 'direct', peer, members: [`u_${peer}`], ttlMs: 86_400_000, personality: 'nightbloom', font: 'inter', wallpaper: 'default', textSize: 1, effect: 'pop', locked: false, muted: false, unread: 0 } as Chat);
const text = (id: string, chatId: string, sentAt: number, extra: Partial<Message> = {}): Message =>
  ({ id, chatId, from: chatId, kind: 'text', text: id, sentAt, ttlMs: 3_600_000, ...extra } as Message);

function withRealChat(): State {
  const s = initialState();
  const c = chat('mira');
  return {
    ...s,
    contacts: { ...s.contacts, u_mira: { id: 'u_mira', username: 'mira', displayName: 'Mira' } as State['contacts'][string] },
    chats: { ...s.chats, [c.id]: c },
    messages: { ...s.messages, [c.id]: [
      text('old', c.id, NOW - 7_200_000),            // expired
      text('fresh', c.id, NOW - 60_000),
      text('mine', c.id, NOW - 1000, { from: 'me', status: 'sending' }),
    ] },
  };
}

describe('saved state', () => {
  it('keeps only real chats and unexpired messages; demo data is never saved', () => {
    const snap = takeSnapshot(withRealChat(), NOW);
    expect(snap.chats.map((c) => c.id)).toEqual(['u_mira']);
    expect(snap.contacts.every((c) => c.id.startsWith('u_'))).toBe(true);
    expect(snap.messages.u_mira!.map((m) => m.id)).toEqual(['fresh', 'mine']);
    expect(snap.messages.u_mira![1]!.status).toBe('failed'); // in flight → retry after restart
    expect(JSON.stringify(snap)).not.toContain('vault');
    expect(JSON.stringify(snap)).not.toContain('unlocked');
  });

  it('round-trips, lets newer live messages win, and drops what expired meanwhile', () => {
    const json = JSON.stringify(takeSnapshot(withRealChat(), NOW));
    const snap = parseSnapshot(json)!;
    const live = initialState();
    live.chats.u_mira = { ...chat('mira'), unread: 2 };
    live.messages.u_mira = [text('fresh', 'u_mira', NOW - 60_000, { text: 'edited' } as Partial<Message>), text('new', 'u_mira', NOW)];
    const later = NOW + 3_570_000; // 'fresh' expires at NOW + 3_540_000
    const merged = mergeSnapshot(live, snap, later);
    expect(merged.messages.u_mira!.map((m) => m.id)).toEqual(['mine', 'new']);
    expect(merged.chats.u_mira!.unread).toBe(2);
    const early = mergeSnapshot(live, snap, NOW);
    expect(early.messages.u_mira!.map((m) => [m.id, (m as { text?: string }).text])).toEqual([['fresh', 'edited'], ['mine', 'mine'], ['new', 'new']]);
  });

  it('ignores anything malformed', () => {
    for (const bad of ['', 'null', '{"v":2}', '{"v":1,"chats":"x"}', '[]']) expect(parseSnapshot(bad)).toBeNull();
  });
});

describe('sticker library persistence', () => {
  it('keeps valid refs only, at most 12 each', () => {
    const { mergeSnapshot, takeSnapshot } = jest.requireActual('@/state/persist') as typeof import('@/state/persist');
    const { initialState } = jest.requireActual('@/state/store') as typeof import('@/state/store');
    const base = initialState();
    const snap = takeSnapshot(base, Date.now());
    const lib = { recent: [{ kind: 'sticker', id: 'gn' }, { kind: 'self', expression: 'wink' }, { kind: 'evil' }, 'x', null], favs: Array.from({ length: 20 }, () => ({ kind: 'sticker', id: 'iconic' })) };
    const merged = mergeSnapshot(base, { ...snap, stickerLib: lib as never }, Date.now());
    expect(merged.stickerLib.recent).toEqual([{ kind: 'sticker', id: 'gn' }, { kind: 'self', expression: 'wink' }]);
    expect(merged.stickerLib.favs).toHaveLength(12);
  });
});

describe('history sent to a new device (review fixes)', () => {
  const { transferSnapshot } = jest.requireActual('@/state/persist') as typeof import('@/state/persist');
  it('leaves private contact pictures on this phone', () => {
    const s = withRealChat();
    s.contacts.u_mira = { ...s.contacts.u_mira!, picture: 'data:image/jpeg;base64,AAAA', alias: 'chaos' };
    const t = transferSnapshot(s, NOW, 1_000_000)!;
    expect(t.trimmed).toBe(false);
    expect(t.json).not.toContain('picture');
    expect(t.json).toContain('chaos'); // aliases do go to my own devices
  });

  it('drops the oldest messages to fit, instead of sending nothing', () => {
    const s = withRealChat();
    s.messages.u_mira = Array.from({ length: 200 }, (_, i) => text(`m${String(i).padStart(3, '0')}`, 'u_mira', NOW - 100_000 + i * 100, { text: 'x'.repeat(500) } as Partial<Message>));
    const whole = transferSnapshot(s, NOW, 10_000_000)!;
    const t = transferSnapshot(s, NOW, Math.floor(whole.json.length / 2))!;
    expect(t.trimmed).toBe(true);
    const kept = (JSON.parse(t.json) as { messages: Record<string, Message[]> }).messages.u_mira!;
    expect(kept.length).toBeGreaterThan(50);
    expect(kept.length).toBeLessThan(200);
    expect(kept[kept.length - 1]!.id).toBe('m199'); // newest kept
    expect(t.json.length).toBeLessThanOrEqual(whole.json.length / 2);
  });

  it('gives up only if even settings and contacts are too big', () => {
    expect(transferSnapshot(withRealChat(), NOW, 50)).toBeNull();
  });
});

describe('sticker library: only known stickers and expressions', () => {
  it('drops names that are not built-in stickers', () => {
    const { mergeSnapshot, takeSnapshot } = jest.requireActual('@/state/persist') as typeof import('@/state/persist');
    const { initialState } = jest.requireActual('@/state/store') as typeof import('@/state/store');
    const base = initialState();
    const lib = { recent: [{ kind: 'sticker', id: 'toString' }, { kind: 'sticker', id: '__proto__' }, { kind: 'self', expression: 'constructor' }, { kind: 'sticker', id: 'gn' }], favs: [] };
    const merged = mergeSnapshot(base, { ...takeSnapshot(base, NOW), stickerLib: lib as never }, NOW);
    expect(merged.stickerLib.recent).toEqual([{ kind: 'sticker', id: 'gn' }]);
  });

  it('keeps the plain id list in step with the sticker pack', () => {
    // The pack module pulls in UI code, so read its source.
    const src = (jest.requireActual('fs') as typeof import('fs')).readFileSync(`${__dirname}/../src/features/stickers/stickers.tsx`, 'utf8');
    const block = src.slice(src.indexOf('export const STICKERS'), src.indexOf('];', src.indexOf('export const STICKERS')));
    const ids = [...block.matchAll(/\{ id: '([^']+)'/g)].map((m) => m[1]);
    const { STICKER_IDS } = jest.requireActual('@/features/stickers/stickerIds') as typeof import('@/features/stickers/stickerIds');
    expect(ids.length).toBeGreaterThan(5);
    expect([...STICKER_IDS].sort()).toEqual(ids.sort());
  });
});
