/**
 * App state.
 *
 * Never written to AsyncStorage or plain files. Real chats, their messages and
 * settings are saved only to the SQLCipher database (src/state/persist.ts and
 * Persistence.tsx); demo data stays in memory. Identity lives in the OS keystore
 * and the profile is reloaded from the server at launch.
 */
import { cleanAlias, type Prefs } from '@/features/messaging/prefs';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_AVATAR, type AvatarConfig } from '@/features/avatar/config';
import { freshGhostPrefs, type GhostPrefs } from '@/features/ghost/policy';
import { applyReaction, applyVote, reactionOf, toggleChoice } from '@/features/messaging/reactions';
import { DEFAULT_TTL_MS, pruneExpired, ttlLabel } from '@/features/messaging/expiry';
import type { Chat, Message, MessageStatus, Sender, VibeStatus } from '@/features/messaging/types';
import type { Contact, Me, Settings, State, StickerRef } from './types';
import type { Space } from '@/features/lock/lockKeys';
import type { SpaceContent, VaultItem } from '@/features/lock/sealedSpace';
import { mergeSnapshot, type Snapshot } from './persist';

/** Real (server-backed) peers use their username in both ids, e.g. `u_mira.k`. */
export const peerId = (username: string) => `u_${username}`;
/** Chat id of a real (MLS) group. */
export const groupChatId = (gid: string) => `g_${gid}`;
const sameRef = (a: StickerRef, b: StickerRef) => a.kind === b.kind && (a.kind === 'sticker' ? a.id === (b as typeof a).id : a.expression === (b as typeof a).expression);
const STATUS_RANK: Record<MessageStatus, number> = { failed: 0, sending: 1, sent: 2, delivered: 3, read: 4 };

let seq = 0;
export const localId = (p: string) => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}`;

export function initialState(): State {
  return {
    onboarded: false,
    restored: false,
    me: { username: '', displayName: '', skyId: '', avatar: DEFAULT_AVATAR, useAvatarAsPhoto: true, bio: '', status: '', registrationLock: false },
    settings: {
      theme: 'midnight', displayFont: 'grotesk', cursive: false, textScale: 1, reduceMotion: 'system', effects: true, discoverable: true,
      groupInvitesFromStrangers: false, vibeAudience: 'friends', autoDelete: 'off',
      requestFilters: ['crypto', 'giveaway', '🚀'], strangersSee: { displayName: false, avatar: true, bio: false },
    },
    ghost: freshGhostPrefs(),
    // No sample content: a new install starts empty (real people come from the server).
    contacts: {},
    chats: {},
    messages: {},
    requests: [],
    groupInvites: [],
    blocked: [],
    vault: { items: [] },
    savedLooks: [],
    stickerLib: { recent: [], favs: [] },
    lastVibeAt: {},
    lock: { open: null, mode: 'real', lockedIds: {}, appLocked: false },
  };
}

type Set = React.Dispatch<React.SetStateAction<State>>;

/** Exported for tests (driven with a plain state holder). */
export function makeActions(set: Set) {
  const patchChat = (chatId: string, patch: Partial<Chat>) =>
    set((s) => (s.chats[chatId] ? { ...s, chats: { ...s.chats, [chatId]: { ...s.chats[chatId]!, ...patch } } } : s));
  const mapMessages = (chatId: string, fn: (m: Message) => Message) =>
    set((s) => ({ ...s, messages: { ...s.messages, [chatId]: (s.messages[chatId] ?? []).map(fn) } }));

  return {
    completeOnboarding: (me: Partial<Me>, theme: Settings['theme']) =>
      set((s) => ({ ...s, onboarded: true, me: { ...s.me, ...me }, settings: { ...s.settings, theme } })),
    updateMe: (patch: Partial<Me>) => set((s) => ({ ...s, me: { ...s.me, ...patch } })),
    /** Merge what the encrypted database held at launch (see persist.ts). */
    hydrate: (snap: Snapshot) => set((s) => mergeSnapshot(s, snap, Date.now())),
    setRestored: () => set((s) => (s.restored ? s : { ...s, restored: true })),
    updateSettings: (patch: Partial<Settings>) => set((s) => ({ ...s, settings: { ...s.settings, ...patch } })),
    updateGhost: (fn: (g: GhostPrefs) => GhostPrefs) => set((s) => ({ ...s, ghost: fn(s.ghost) })),

    // ---- messaging (local only in Phase 1) ----
    send: (chatId: string, body: DistributiveOmit<Message, 'id' | 'chatId' | 'from' | 'sentAt' | 'ttlMs'>, id?: string) =>
      set((s) => {
        const chat = s.chats[chatId];
        if (!chat) return s;
        const msg = { ...body, id: id ?? localId('m'), chatId, from: 'me', sentAt: Date.now(), ttlMs: chat.ttlMs } as Message;
        return { ...s, messages: { ...s.messages, [chatId]: [...(s.messages[chatId] ?? []), msg] } };
      }),
    editMessage: (chatId: string, id: string, text: string) =>
      mapMessages(chatId, (m) => (m.id === id && m.kind === 'text' && m.from === 'me' ? { ...m, text, editedAt: Date.now() } : m)),
    deleteMessage: (chatId: string, id: string) =>
      set((s) => ({ ...s, messages: { ...s.messages, [chatId]: (s.messages[chatId] ?? []).filter((m) => m.id !== id) } })),
    /** Demo chats: same rule as real ones (one reaction each; the same one again removes it). */
    toggleReaction: (chatId: string, id: string, emoji: string) =>
      mapMessages(chatId, (m) => (m.id !== id ? m : { ...m, reactions: applyReaction(m.reactions, 'me', emoji, reactionOf(m.reactions, 'me') !== emoji) })),
    /** Demo chats: tap an option. */
    vote: (chatId: string, id: string, optionId: string) =>
      mapMessages(chatId, (m) => (m.id === id && m.kind === 'poll' ? applyVote(m, 'me', toggleChoice(m, 'me', optionId)) : m)),
    /** A whole vote, from them, from me, or from my other device. */
    remoteVote: (chatId: string, id: string, who: Sender, opts: string[]) =>
      mapMessages(chatId, (m) => (m.id === id && m.kind === 'poll' ? applyVote(m, who, opts) : m)),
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
        const a = cleanAlias(alias);
        return { ...s, contacts: { ...s.contacts, [contactId]: { ...c, alias: a || undefined } } };
      }),
    /** Alias Mode settings for a real chat (from me, or from my other device's sync). */
    applyPrefs: (chatId: string, p: Prefs) =>
      set((s) => {
        let next = s;
        const c = s.contacts[chatId];
        if (c && p.alias !== undefined) next = { ...next, contacts: { ...next.contacts, [chatId]: { ...c, alias: p.alias || undefined } } };
        const c2 = next.contacts[chatId];
        if (c2 && p.duo !== undefined) next = { ...next, contacts: { ...next.contacts, [chatId]: { ...c2, duo: { mine: p.duo, theirs: c2.duo?.theirs ?? false } } } };
        const chat = next.chats[chatId];
        if (chat && (p.style || p.muted !== undefined)) next = { ...next, chats: { ...next.chats, [chatId]: { ...chat, ...p.style, ...(p.muted !== undefined ? { muted: p.muted } : {}) } } };
        return next;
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

    // ---- real chats (Phase 3): only ever called with data that was decrypted and validated ----
    upsertPeer: (p: { username: string; displayName: string; avatar: AvatarConfig; bio?: string }) =>
      set((s) => {
        const id = peerId(p.username);
        const prev = s.contacts[id];
        const contact: Contact = {
          id, username: p.username, displayName: p.displayName, avatar: p.avatar, bio: p.bio, alias: prev?.alias, picture: prev?.picture, duo: prev?.duo, relationship: 'friend',
          vibe: prev?.vibe ?? { enabledByMe: false, enabledByThem: false, theirAudience: 'friends', mutedByThem: false },
        };
        return { ...s, contacts: { ...s.contacts, [id]: contact } };
      }),
    /** Connection ended (removed, blocked, or account gone): forget the chat on this phone. */
    dropPeer: (username: string) =>
      set((s) => {
        const id = peerId(username);
        const contacts = { ...s.contacts }; delete contacts[id];
        const chats = { ...s.chats }; delete chats[id];
        const messages = { ...s.messages }; delete messages[id];
        return { ...s, contacts, chats, messages };
      }),
    ensurePeerChat: (username: string) =>
      set((s) => {
        const id = peerId(username);
        // A locked chat that's sealed away is never recreated in the inbox.
        if (s.chats[id] || s.lock.lockedIds[id]) return s;
        const chat: Chat = { id, kind: 'direct', peer: username, members: [id], ttlMs: DEFAULT_TTL_MS, personality: 'midnight', font: 'inter', wallpaper: 'default', textSize: 1, effect: 'pop', locked: false, muted: false, unread: 0 };
        return { ...s, chats: { ...s.chats, [id]: chat }, messages: { ...s.messages, [id]: s.messages[id] ?? [] } };
      }),
    /**
     * A real (MLS) group from the server's roster, or a placeholder right after a
     * welcome (`r` null). `members`/`admins`: usernames other than mine.
     */
    upsertGroup: (gid: string, r: { role: 'admin' | 'member'; approval: boolean; timerS: number | null; members: string[]; admins: string[]; meAdmin: boolean; pending: boolean } | null) =>
      set((s) => {
        const id = groupChatId(gid);
        if (s.lock.lockedIds[id] && !s.chats[id]) return s; // sealed away: left alone
        const prev = s.chats[id];
        const base: Chat = prev ?? { id, kind: 'group', name: 'New group', members: [], ttlMs: DEFAULT_TTL_MS, personality: 'midnight', font: 'inter', wallpaper: 'default', textSize: 1, effect: 'pop', locked: false, muted: false, unread: 0, group: { id: gid, role: 'member', approval: false, timerS: 86_400, pending: true } };
        const chat: Chat = !r ? { ...base, group: { ...base.group!, pending: false, left: false } } : {
          ...base,
          members: r.members.map(peerId),
          admins: [...(r.meAdmin ? ['me'] : []), ...r.admins.map(peerId)] as Chat['admins'],
          ttlMs: (r.timerS ?? 7 * 86_400) * 1000,
          group: { id: gid, role: r.role, approval: r.approval, timerS: r.timerS, pending: r.pending, left: false, ...(base.group?.share ? { share: true } : {}) },
        };
        return { ...s, chats: { ...s.chats, [id]: chat }, messages: { ...s.messages, [id]: s.messages[id] ?? [] } };
      }),
    /**
     * A member read my group messages. Kept only while I share in this group myself
     * (reciprocal, ADR-035); my own other devices' reads aren't receipts.
     */
    groupRead: (chatId: string, ids: string[], who: Sender) =>
      set((s) => {
        const chat = s.chats[chatId];
        if (!chat?.group?.share || who === 'me') return s;
        const want = new Set(ids);
        const list = s.messages[chatId];
        if (!list?.some((m) => m.from === 'me' && want.has(m.id))) return s;
        return { ...s, messages: { ...s.messages, [chatId]: list.map((m) => (m.from === 'me' && want.has(m.id) && !m.readBy?.includes(who) ? { ...m, readBy: [...(m.readBy ?? []), who] } : m)) } };
      }),
    groupMeta: (gid: string, name: string, description: string | undefined) => patchChat(groupChatId(gid), { name, description }),
    /** Removed or left: no more sending; what's there stays until it expires. */
    groupGone: (gid: string, text: string) =>
      set((s) => {
        const id = groupChatId(gid);
        const chat = s.chats[id];
        if (!chat?.group || chat.group.left) return s;
        const ev: Message = { id: localId('e'), chatId: id, from: 'me', sentAt: Date.now(), ttlMs: DEFAULT_TTL_MS, kind: 'event', event: 'joined', text };
        return { ...s, chats: { ...s.chats, [id]: { ...chat, group: { ...chat.group, left: true } } }, messages: { ...s.messages, [id]: [...(s.messages[id] ?? []), ev] } };
      }),
    addMessage: (chatId: string, m: Message, countUnread: boolean) =>
      set((s) => {
        const chat = s.chats[chatId];
        const list = s.messages[chatId] ?? [];
        if (!chat || list.some((x) => x.id === m.id)) return s; // replay-safe
        const next = [...list, m].sort((x, y) => x.sentAt - y.sentAt);
        return { ...s, messages: { ...s.messages, [chatId]: next }, chats: countUnread ? { ...s.chats, [chatId]: { ...chat, unread: chat.unread + 1 } } : s.chats };
      }),
    /** Status only moves forward (sent → delivered → read), except to `failed` from `sending`. */
    setStatus: (chatId: string, ids: string[], status: MessageStatus) =>
      mapMessages(chatId, (m) => {
        if (m.from !== 'me' || !ids.includes(m.id)) return m;
        const cur = m.status ?? 'sent';
        const ok = status === 'failed' ? cur === 'sending' : STATUS_RANK[status] > STATUS_RANK[cur];
        return ok ? { ...m, status } : m;
      }),
    remoteReact: (chatId: string, id: string, who: Sender, emoji: string, on: boolean) =>
      mapMessages(chatId, (m) => {
        if (m.id !== id) return m;
        // "Off" only removes the reaction it names (a late "off" mustn't undo a newer one).
        if (!on && reactionOf(m.reactions, who) !== emoji) return m;
        return { ...m, reactions: applyReaction(m.reactions, who, emoji, on) };
      }),
    /** A peer may only edit or delete their own messages. */
    remoteEdit: (chatId: string, id: string, who: Sender, text: string) =>
      mapMessages(chatId, (m) => (m.id === id && m.from === who && m.kind === 'text' ? { ...m, text, editedAt: Date.now() } : m)),
    remoteDelete: (chatId: string, id: string, who: Sender) =>
      set((s) => ({ ...s, messages: { ...s.messages, [chatId]: (s.messages[chatId] ?? []).filter((m) => !(m.id === id && m.from === who)) } })),
    remoteTimer: (chatId: string, ttlMs: number, who: Sender, name: string) =>
      set((s) => {
        const chat = s.chats[chatId];
        if (!chat) return s;
        const ev: Message = { id: localId('e'), chatId, from: who, sentAt: Date.now(), ttlMs: Math.max(ttlMs, DEFAULT_TTL_MS), kind: 'event', event: 'timer', text: `${name} set the timer to ${ttlLabel(ttlMs)}` };
        return { ...s, chats: { ...s.chats, [chatId]: { ...chat, ttlMs } }, messages: { ...s.messages, [chatId]: [...(s.messages[chatId] ?? []), ev] } };
      }),
    /** Received view-limited media: how many views the server says are left. */
    setViewsLeft: (chatId: string, id: string, viewsLeft: number) =>
      // Used up: the key is forgotten too (the server has already deleted the file).
      mapMessages(chatId, (m) => ((m.kind === 'image' || m.kind === 'voice' || m.kind === 'file' || m.kind === 'video') && m.id === id && m.from !== 'me' ? { ...m, viewsLeft, ...(viewsLeft === 0 ? { key: '' } : {}) } : m)),
    addEvent: (chatId: string, event: 'keyChange' | 'screenshot' | 'joined', text: string) =>
      set((s) => {
        if (!s.chats[chatId]) return s;
        const ev: Message = { id: localId('e'), chatId, from: 'me', sentAt: Date.now(), ttlMs: DEFAULT_TTL_MS, kind: 'event', event, text };
        return { ...s, messages: { ...s.messages, [chatId]: [...(s.messages[chatId] ?? []), ev] } };
      }),

    // ---- vibe ----
    recordVibe: (chatId: string, contactId: string, pattern: string) =>
      set((s) => {
        const msg: Message = { id: localId('v'), chatId, from: 'me', sentAt: Date.now(), ttlMs: s.chats[chatId]?.ttlMs ?? DEFAULT_TTL_MS, kind: 'vibe', pattern, vibeStatus: 'prototype-not-sent' };
        return { ...s, lastVibeAt: { ...s.lastVibeAt, [contactId]: Date.now() }, messages: { ...s.messages, [chatId]: [...(s.messages[chatId] ?? []), msg] } };
      }),

    /** Update one of my VIBEs (after the server answers). */
    patchVibe: (chatId: string, msgId: string, patch: { vibeStatus?: VibeStatus; vibeId?: string; note?: string }) =>
      set((s) => {
        const list = s.messages[chatId];
        if (!list?.some((m) => m.id === msgId)) return s;
        return { ...s, messages: { ...s.messages, [chatId]: list.map((m) => (m.id === msgId && m.kind === 'vibe' ? { ...m, ...patch } : m)) } };
      }),
    /** The server says these of my VIBEs reached the other phone. */
    vibesDelivered: (vibeIds: string[]) =>
      set((s) => {
        const want = new Set(vibeIds);
        let changed = false;
        const messages = { ...s.messages };
        for (const [cid, list] of Object.entries(s.messages)) {
          if (!list.some((m) => m.kind === 'vibe' && m.vibeStatus === 'sent' && m.vibeId && want.has(m.vibeId))) continue;
          changed = true;
          messages[cid] = list.map((m) => (m.kind === 'vibe' && m.vibeStatus === 'sent' && m.vibeId && want.has(m.vibeId) ? { ...m, vibeStatus: 'delivered' as const } : m));
        }
        return changed ? { ...s, messages } : s;
      }),

    // ---- avatar ----
    setAvatar: (avatar: AvatarConfig) => set((s) => ({ ...s, me: { ...s.me, avatar } })),
    /** A sticker was sent: it moves to the front of Recent. */
    usedSticker: (r: StickerRef) =>
      set((s) => ({ ...s, stickerLib: { ...s.stickerLib, recent: [r, ...s.stickerLib.recent.filter((x) => !sameRef(x, r))].slice(0, 12) } })),
    toggleFavSticker: (r: StickerRef) =>
      set((s) => {
        const on = s.stickerLib.favs.some((x) => sameRef(x, r));
        return { ...s, stickerLib: { ...s.stickerLib, favs: on ? s.stickerLib.favs.filter((x) => !sameRef(x, r)) : [r, ...s.stickerLib.favs].slice(0, 12) } };
      }),
    /** What they told me about duo stickers (E2EE). */
    setTheirDuo: (chatId: string, on: boolean) =>
      set((s) => {
        const c = s.contacts[chatId];
        return c ? { ...s, contacts: { ...s.contacts, [chatId]: { ...c, duo: { mine: c.duo?.mine ?? false, theirs: on } } } } : s;
      }),
    saveLook: (avatar: AvatarConfig) => set((s) => ({ ...s, savedLooks: [avatar, ...s.savedLooks].slice(0, 6) })),
    deleteLook: (i: number) => set((s) => ({ ...s, savedLooks: s.savedLooks.filter((_, j) => j !== i) })),

    // ---- chat lock, Vault, decoy (src/features/lock) ----
    /** A space was unlocked: bring its locked chats and Vault into memory. */
    spaceOpened: (space: Space, c: SpaceContent) =>
      set((s) => {
        const chats = { ...s.chats };
        const messages = { ...s.messages };
        const lockedIds = { ...s.lock.lockedIds };
        for (const ch of c.chats) { chats[ch.id] = { ...ch, locked: true }; lockedIds[ch.id] = space; messages[ch.id] = c.messages[ch.id] ?? []; }
        return { ...s, chats, messages, vault: { items: c.vault }, lock: { ...s.lock, open: space, lockedIds } };
      }),
    /** The space was sealed again: its chats and Vault leave memory. */
    spaceClosed: () =>
      set((s) => {
        if (!s.lock.open) return s;
        const chats = { ...s.chats };
        const messages = { ...s.messages };
        for (const [id, sp] of Object.entries(s.lock.lockedIds)) if (sp === s.lock.open) { delete chats[id]; delete messages[id]; }
        return { ...s, chats, messages, vault: { items: [] }, lock: { ...s.lock, open: null } };
      }),
    /** Lock a chat into a space. If that space isn't open, the caller has already sealed it, so it leaves memory. */
    lockChat: (chatId: string, space: Space) =>
      set((s) => {
        const chat = s.chats[chatId];
        if (!chat) return s;
        const lock = { ...s.lock, lockedIds: { ...s.lock.lockedIds, [chatId]: space } };
        if (s.lock.open === space) return { ...s, chats: { ...s.chats, [chatId]: { ...chat, locked: true } }, lock };
        const chats = { ...s.chats }; delete chats[chatId];
        const messages = { ...s.messages }; delete messages[chatId];
        return { ...s, chats, messages, lock };
      }),
    /** Back to the inbox (the space is open, so the chat is in memory). */
    unlockChat: (chatId: string) =>
      set((s) => {
        const lockedIds = { ...s.lock.lockedIds }; delete lockedIds[chatId];
        const chat = s.chats[chatId];
        return { ...s, chats: chat ? { ...s.chats, [chatId]: { ...chat, locked: false } } : s.chats, lock: { ...s.lock, lockedIds } };
      }),
    setLockMode: (mode: Space) => set((s) => ({ ...s, lock: { ...s.lock, mode } })),
    setAppLocked: (appLocked: boolean) => set((s) => ({ ...s, lock: { ...s.lock, appLocked } })),
    addVaultItem: (item: VaultItem) => set((s) => (s.lock.open ? { ...s, vault: { items: [item, ...s.vault.items] } } : s)),
    updateVaultItem: (id: string, patch: { title?: string; body?: string }) =>
      set((s) => ({ ...s, vault: { items: s.vault.items.map((v) => (v.id === id ? { ...v, ...patch } as VaultItem : v)) } })),
    deleteVaultItem: (id: string) => set((s) => ({ ...s, vault: { items: s.vault.items.filter((v) => v.id !== id) } })),
  };
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type Actions = ReturnType<typeof makeActions>;

const StateCtx = createContext<State | null>(null);
const RawStateCtx = createContext<State | null>(null);

/**
 * What the screens see after the decoy PIN: the decoy space only (no real chats).
 * Real chats, real contacts, requests and invites aren't in it at all, so no screen
 * can show them by mistake. (They're still in memory and still receive messages:
 * decoy mode protects against someone looking at the screen, not against forensics.)
 */
export function decoyView(s: State): State {
  const chats: State['chats'] = {};
  const messages: State['messages'] = {};
  for (const c of Object.values(s.chats)) {
    const sp = s.lock.lockedIds[c.id];
    if (sp === 'real' || (!sp && (c.peer || c.group))) continue;
    chats[c.id] = c;
    messages[c.id] = s.messages[c.id] ?? [];
  }
  const contacts: State['contacts'] = {};
  for (const c of Object.values(s.contacts)) if (c.id !== peerId(c.username)) contacts[c.id] = c;
  const lockedIds: Record<string, Space> = {};
  for (const [id, sp] of Object.entries(s.lock.lockedIds)) if (sp === 'decoy') lockedIds[id] = sp;
  return {
    ...s, chats, messages, contacts, requests: [], groupInvites: [], blocked: [],
    vault: s.lock.open === 'decoy' ? s.vault : { items: [] },
    lock: { ...s.lock, open: s.lock.open === 'decoy' ? 'decoy' : null, lockedIds },
  };
}
const ActionsCtx = createContext<Actions | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State>(initialState);
  const actions = useMemo(() => makeActions(setState), []);

  // Local expiry enforcement: remove expired messages every second.
  // The server enforces the same expiry for what it holds (envelopes and media are
  // refused past it and swept), and Persistence saves the pruned state to the
  // encrypted database, so expired messages leave the phone's storage too.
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

  const shown = useMemo(() => (state.lock.mode === 'decoy' ? decoyView(state) : state), [state]);
  return (
    <ActionsCtx.Provider value={actions}>
      <RawStateCtx.Provider value={state}>
        <StateCtx.Provider value={shown}>{children}</StateCtx.Provider>
      </RawStateCtx.Provider>
    </ActionsCtx.Provider>
  );
}

/** What the screens show (the decoy view after the decoy PIN). */
export function useAppState(): State {
  const s = useContext(StateCtx);
  if (!s) throw new Error('useAppState outside StoreProvider');
  return s;
}

/** Everything, for the messenger, persistence and the lock itself. Never for display. */
export function useRawAppState(): State {
  const s = useContext(RawStateCtx);
  if (!s) throw new Error('useRawAppState outside StoreProvider');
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
  return useCallback((id: string) => {
    const c = contacts[id];
    // Group members I'm not connected with: their username, nothing more.
    if (!c) return id.startsWith('u_') ? `@${id.slice(2)}` : 'Unknown';
    return c.alias ?? c.displayName;
  }, [contacts]);
}
