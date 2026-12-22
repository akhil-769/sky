import { decoyView, initialState } from '@/state/store';
import { takeSnapshot, mergeSnapshot } from '@/state/persist';
import type { Chat, Message } from '@/features/messaging/types';
import type { State } from '@/state/types';

jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n)) }));
const NOW = Date.now();
const chat = (peer: string, locked = false): Chat => ({ id: `u_${peer}`, kind: 'direct', peer, members: [`u_${peer}`], ttlMs: 86_400_000, personality: 'nightbloom', font: 'inter', wallpaper: 'default', textSize: 1, effect: 'pop', locked, muted: false, unread: 0 } as Chat);
const msg = (chatId: string, text: string): Message => ({ id: `${chatId}-${text}`, chatId, from: chatId, kind: 'text', text, sentAt: NOW - 1000, ttlMs: 3_600_000 });

/** A phone with one ordinary real chat, one locked real chat (open), and a real Vault note. */
function phone(): State {
  const s = initialState();
  const open = chat('zedx'), locked = chat('quinx', true);
  return {
    ...s,
    contacts: { ...s.contacts, u_zedx: { id: 'u_zedx', username: 'zedx', displayName: 'Zed' } as State['contacts'][string], u_quinx: { id: 'u_quinx', username: 'quinx', displayName: 'Quin' } as State['contacts'][string] },
    chats: { ...s.chats, u_zedx: open, u_quinx: locked },
    messages: { ...s.messages, u_zedx: [msg('u_zedx', 'real hello')], u_quinx: [msg('u_quinx', 'locked secret')] },
    vault: { items: [{ id: 'n1', kind: 'note', title: 'bank', body: 'real vault note', createdAt: NOW }] },
    lock: { open: 'real', mode: 'real', lockedIds: { u_quinx: 'real' }, appLocked: false },
  };
}

describe('decoy PIN never reveals real data', () => {
  it('the decoy view holds no real chats, contacts, messages, Vault or requests', () => {
    const v = decoyView({ ...phone(), lock: { ...phone().lock, mode: 'decoy', open: 'real' } });
    const json = JSON.stringify(v.chats) + JSON.stringify(v.messages) + JSON.stringify(v.contacts) + JSON.stringify(v.vault) + JSON.stringify(v.lock);
    for (const secret of ['zed', 'quin', 'real hello', 'locked secret', 'real vault note']) expect(json).not.toContain(secret);
    expect(v.requests).toEqual([]);
    expect(v.vault.items).toEqual([]);
    expect(Object.values(v.chats).every((c) => !c.peer)).toBe(true); // demo chats only
    expect(Object.keys(v.chats).length).toBeGreaterThan(0);          // still looks lived-in
  });

  it('shows the decoy space only when that is the one open', () => {
    const s = phone();
    const decoyOpen: State = { ...s, vault: { items: [{ id: 'd1', kind: 'note', title: 'groceries', body: 'milk', createdAt: NOW }] }, lock: { ...s.lock, mode: 'decoy', open: 'decoy', lockedIds: { u_quinx: 'real' } } };
    expect(decoyView(decoyOpen).vault.items.map((v) => v.title)).toEqual(['groceries']);
  });
});

describe('locked chats at rest', () => {
  it('are never written to the ordinary database, only their ids', () => {
    const snap = takeSnapshot(phone(), NOW);
    const json = JSON.stringify(snap);
    expect(json).not.toContain('locked secret');
    expect(json).not.toContain('real vault note');
    expect(snap.chats.map((c) => c.id)).toEqual(['u_zedx']);
    expect(snap.lockedIds).toEqual({ u_quinx: 'real' });
  });

  it('stay out of memory after a restart until unlocked', () => {
    const snap = JSON.parse(JSON.stringify(takeSnapshot(phone(), NOW)));
    const fresh = mergeSnapshot(initialState(), snap, NOW);
    expect(fresh.chats.u_quinx).toBeUndefined();
    expect(fresh.lock.lockedIds).toEqual({ u_quinx: 'real' });
    expect(fresh.vault.items).toEqual([]);
  });
});
