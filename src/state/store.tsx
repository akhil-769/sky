/**
 * App state for the Phase 1 prototype.
 *
 * Deliberately IN MEMORY ONLY: SKY must never write chats, keys or settings to
 * AsyncStorage or plain files. Phase 4 replaces this with an encrypted
 * SQLCipher database keyed from the Keystore/Keychain.
 */
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_AVATAR, type AvatarConfig } from '@/features/avatar/config';
import { freshGhostPrefs, type GhostPrefs } from '@/features/ghost/policy';
import { DEFAULT_TTL_MS, pruneExpired, ttlLabel } from '@/features/messaging/expiry';
import type { Chat, Message, Sender } from '@/features/messaging/types';
import { generatePairingCode } from '@/features/identity/codes';
import { encodeCrockford } from '@/lib/base32';
import { secureRandomBytes } from '@/lib/random';
import { sampleChats, sampleContacts, sampleInvites, sampleMessages, sampleNotes, sampleRequests } from '@/data/sample';
import type { Contact, Me, Settings, State, VaultNote } from './types';

let seq = 0;
export const localId = (p: string) => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}`;
const newQrToken = () => encodeCrockford(secureRandomBytes(10));

function initialState(): State {
  const now = Date.now();
  return {
    onboarded: false,
    me: { username: '', displayName: '', skyId: '', avatar: DEFAULT_AVATAR, useAvatarAsPhoto: true, bio: '', status: '', qrToken: newQrToken() },
    settings: {
      theme: 'nightbloom', displayFont: 'script', cursive: true, textScale: 1, reduceMotion: 'system', effects: true, discoverable: true,
      groupInvitesFromStrangers: false, vibeAudience: 'friends', autoDelete: 'off',
      requestFilters: ['crypto', 'giveaway', '🚀'], strangersSee: { displayName: false, avatar: true, bio: false },
    },
    ghost: freshGhostPrefs(),
    contacts: sampleContacts(),
    chats: sampleChats(),
    messages: sampleMessages(now),
    requests: sampleRequests(now),
    groupInvites: sampleInvites(now),
    blocked: [],
    vault: { notes: sampleNotes(now) },
    savedLooks: [],
    lastVibeAt: {},
    unlocked: { lockedChats: false, vault: false },
    pairing: null,
  };
}

type Set = React.Dispatch<React.SetStateAction<State>>;

function makeActions(set: Set) {
  const patchChat = (chatId: string, patch: Partial<Chat>) =>
    set((s) => (s.chats[chatId] ? { ...s, chats: { ...s.chats, [chatId]: { ...s.chats[chatId]!, ...patch } } } : s));
  const mapMessages = (chatId: string, fn: (m: Message) => Message) =>
    set((s) => ({ ...s, messages: { ...s.messages, [chatId]: (s.messages[chatId] ?? []).map(fn) } }));

  return {
    completeOnboarding: (me: Partial<Me>, theme: Settings['theme']) =>
      set((s) => ({ ...s, onboarded: true, me: { ...s.me, ...me }, settings: { ...s.settings, theme } })),
    updateMe: (patch: Partial<Me>) => set((s) => ({ ...s, me: { ...s.me, ...patch } })),
    regenerateQr: () => set((s) => ({ ...s, me: { ...s.me, qrToken: newQrToken() } })),
    updateSettings: (patch: Partial<Settings>) => set((s) => ({ ...s, settings: { ...s.settings, ...patch } })),
    updateGhost: (fn: (g: GhostPrefs) => GhostPrefs) => set((s) => ({ ...s, ghost: fn(s.ghost) })),

    // ---- messaging (local only in Phase 1) ----
    send: (chatId: string, body: DistributiveOmit<Message, 'id' | 'chatId' | 'from' | 'sentAt' | 'ttlMs'>) =>
      set((s) => {
        const chat = s.chats[chatId];
        if (!chat) return s;
        const msg = { ...body, id: localId('m'), chatId, from: 'me', sentAt: Date.now(), ttlMs: chat.ttlMs } as Message;
        return { ...s, messages: { ...s.messages, [chatId]: [...(s.messages[chatId] ?? []), msg] } };
      }),
    editMessage: (chatId: string, id: string, text: string) =>
      mapMessages(chatId, (m) => (m.id === id && m.kind === 'text' && m.from === 'me' ? { ...m, text, editedAt: Date.now() } : m)),
    deleteMessage: (chatId: string, id: string) =>
      set((s) => ({ ...s, messages: { ...s.messages, [chatId]: (s.messages[chatId] ?? []).filter((m) => m.id !== id) } })),
    toggleReaction: (chatId: string, id: string, emoji: string) =>
      mapMessages(chatId, (m) => {
        if (m.id !== id) return m;
        const r = { ...(m.reactions ?? {}) };
        const who = r[emoji] ?? [];
        r[emoji] = who.includes('me') ? who.filter((x) => x !== 'me') : [...who, 'me' as Sender];
        if (r[emoji]!.length === 0) delete r[emoji];
        return { ...m, reactions: r };
      }),
    vote: (chatId: string, id: string, optionId: string) =>
      mapMessages(chatId, (m) =>
        m.id === id && m.kind === 'poll'
          ? { ...m, options: m.options.map((o) => ({ ...o, votes: o.id === optionId ? (o.votes.includes('me') ? o.votes.filter((v) => v !== 'me') : [...o.votes, 'me']) : o.votes.filter((v) => v !== 'me') })) }
          : m),
    markRead: (chatId: string) => patchChat(chatId, { unread: 0 }),
    setTimer: (chatId: string, ttlMs: number) =>
      set((s) => {
        const chat = s.chats[chatId];
        if (!chat) return s;
        const label = `Timer set to ${ttlLabel(ttlMs)} for new messages`;
        const ev: Message = { id: localId('e'), chatId, from: 'me', sentAt: Date.now(), ttlMs: Math.max(ttlMs, DEFAULT_TTL_MS), kind: 'event', event: 'timer', text: label };
        return { ...s, chats: { ...s.chats, [chatId]: { ...chat, ttlMs } }, messages: { ...s.messages, [chatId]: [...(s.messages[chatId] ?? []), ev] } };
      }),
    patchChat,
    createGroup: (name: string, members: string[]) => {
      const id = localId('g');
      set((s) => ({
        ...s,
        chats: { ...s.chats, [id]: { id, kind: 'group', name, members, ttlMs: DEFAULT_TTL_MS, personality: 'midnight', font: 'inter', wallpaper: 'default', textSize: 1, effect: 'pop', locked: false, muted: false, admins: ['me'], unread: 0 } },
        messages: { ...s.messages, [id]: [{ id: localId('e'), chatId: id, from: 'me', sentAt: Date.now(), ttlMs: DEFAULT_TTL_MS, kind: 'event', event: 'joined', text: `You created “${name}”. Timer: 24 h` }] },
      }));
      return id;
    },
    leaveChat: (chatId: string) =>
      set((s) => {
        const chats = { ...s.chats }; delete chats[chatId];
        const messages = { ...s.messages }; delete messages[chatId];
        return { ...s, chats, messages };
      }),

    // ---- people ----
    setAlias: (contactId: string, alias: string) =>
      set((s) => {
        const c = s.contacts[contactId];
        if (!c) return s;
        const a = alias.trim().replace(/^@/, '').slice(0, 24);
        return { ...s, contacts: { ...s.contacts, [contactId]: { ...c, alias: a || undefined } } };
      }),
    patchContact: (contactId: string, patch: Partial<Contact>) =>
      set((s) => (s.contacts[contactId] ? { ...s, contacts: { ...s.contacts, [contactId]: { ...s.contacts[contactId]!, ...patch } } } : s)),
    addContactRequest: (c: Contact) => set((s) => ({ ...s, contacts: { ...s.contacts, [c.id]: { ...c, relationship: 'requested' } } })),
    acceptRequest: (requestId: string) =>
      set((s) => {
        const r = s.requests.find((x) => x.id === requestId);
        if (!r) return s;
        const chatId = `ch_${r.from.id}`;
        const contact: Contact = { ...r.from, relationship: 'friend', vibe: { enabledByMe: false, enabledByThem: false, theirAudience: 'friends', mutedByThem: false } };
        const msg: Message = { id: localId('m'), chatId, from: r.from.id, sentAt: r.receivedAt, ttlMs: DEFAULT_TTL_MS, kind: 'text', text: r.text };
        return {
          ...s,
          requests: s.requests.filter((x) => x.id !== requestId),
          contacts: { ...s.contacts, [contact.id]: contact },
          chats: { ...s.chats, [chatId]: { id: chatId, kind: 'direct', members: [contact.id], ttlMs: DEFAULT_TTL_MS, personality: 'midnight', font: 'inter', wallpaper: 'default', textSize: 1, effect: 'pop', locked: false, muted: false, unread: 1 } },
          messages: { ...s.messages, [chatId]: [msg] },
        };
      }),
    rejectRequest: (requestId: string) => set((s) => ({ ...s, requests: s.requests.filter((x) => x.id !== requestId) })),
    blockRequest: (requestId: string) =>
      set((s) => {
        const r = s.requests.find((x) => x.id === requestId);
        return r ? { ...s, requests: s.requests.filter((x) => x.id !== requestId), blocked: [...s.blocked, { id: r.from.id, username: r.from.username }] } : s;
      }),
    unblock: (id: string) => set((s) => ({ ...s, blocked: s.blocked.filter((b) => b.id !== id) })),
    answerInvite: (inviteId: string, accept: boolean) =>
      set((s) => {
        const inv = s.groupInvites.find((i) => i.id === inviteId);
        if (!inv) return s;
        const rest = { ...s, groupInvites: s.groupInvites.filter((i) => i.id !== inviteId) };
        if (!accept) return rest;
        const id = localId('g');
        return {
          ...rest,
          chats: { ...s.chats, [id]: { id, kind: 'group', name: inv.groupName, members: [inv.invitedBy], ttlMs: DEFAULT_TTL_MS, personality: 'dreamy', font: 'inter', wallpaper: 'default', textSize: 1, effect: 'pop', locked: false, muted: false, unread: 0 } },
          messages: { ...s.messages, [id]: [{ id: localId('e'), chatId: id, from: 'me', sentAt: Date.now(), ttlMs: DEFAULT_TTL_MS, kind: 'event', event: 'joined', text: 'You joined. New members can’t read earlier messages.' }] },
        };
      }),

    // ---- vibe ----
    recordVibe: (chatId: string, contactId: string, pattern: string) =>
      set((s) => {
        const msg: Message = { id: localId('v'), chatId, from: 'me', sentAt: Date.now(), ttlMs: s.chats[chatId]?.ttlMs ?? DEFAULT_TTL_MS, kind: 'vibe', pattern, status: 'prototype-not-sent' };
        return { ...s, lastVibeAt: { ...s.lastVibeAt, [contactId]: Date.now() }, messages: { ...s.messages, [chatId]: [...(s.messages[chatId] ?? []), msg] } };
      }),

    // ---- avatar ----
    setAvatar: (avatar: AvatarConfig) => set((s) => ({ ...s, me: { ...s.me, avatar } })),
    saveLook: (avatar: AvatarConfig) => set((s) => ({ ...s, savedLooks: [avatar, ...s.savedLooks].slice(0, 6) })),
    deleteLook: (i: number) => set((s) => ({ ...s, savedLooks: s.savedLooks.filter((_, j) => j !== i) })),

    // ---- vault & locks (PROTOTYPE) ----
    addNote: (title: string, body: string) =>
      set((s) => ({ ...s, vault: { notes: [{ id: localId('n'), title, body, createdAt: Date.now() } as VaultNote, ...s.vault.notes] } })),
    deleteNote: (id: string) => set((s) => ({ ...s, vault: { notes: s.vault.notes.filter((n) => n.id !== id) } })),
    setUnlocked: (key: keyof State['unlocked'], value: boolean) => set((s) => ({ ...s, unlocked: { ...s.unlocked, [key]: value } })),

    // ---- pairing ----
    newPairingCode: () => set((s) => ({ ...s, pairing: generatePairingCode(secureRandomBytes, Date.now()) })),
    revokePairingCode: () => set((s) => ({ ...s, pairing: null })),
  };
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type Actions = ReturnType<typeof makeActions>;

const StateCtx = createContext<State | null>(null);
const ActionsCtx = createContext<Actions | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State>(initialState);
  const actions = useMemo(() => makeActions(setState), []);

  // Local expiry enforcement: remove expired messages every second.
  // (Phase 5 adds the matching server-side purge and encrypted-DB deletion.)
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    tick.current = setInterval(() => {
      setState((s) => {
        const now = Date.now();
        let changed = false;
        const next: State['messages'] = {};
        for (const [k, list] of Object.entries(s.messages)) {
          const kept = pruneExpired(list, now);
          if (kept !== list) changed = true;
          next[k] = kept;
        }
        return changed ? { ...s, messages: next } : s;
      });
    }, 1000);
    return () => { if (tick.current) clearInterval(tick.current); };
  }, []);

  return (
    <ActionsCtx.Provider value={actions}>
      <StateCtx.Provider value={state}>{children}</StateCtx.Provider>
    </ActionsCtx.Provider>
  );
}

export function useAppState(): State {
  const s = useContext(StateCtx);
  if (!s) throw new Error('useAppState outside StoreProvider');
  return s;
}
export function useActions(): Actions {
  const a = useContext(ActionsCtx);
  if (!a) throw new Error('useActions outside StoreProvider');
  return a;
}

/** The name I see for a contact: my private alias first (Alias Mode), else their display name. */
export function useContactName() {
  const { contacts } = useAppState();
  return (id: string) => {
    const c = contacts[id];
    if (!c) return 'Unknown';
    return c.alias ?? c.displayName;
  };
}
