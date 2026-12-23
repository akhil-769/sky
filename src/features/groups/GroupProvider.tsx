/**
 * Real groups in the app (Phase 9, ADR-023): runs the GroupEngine for the signed-in
 * device and turns what it decrypts into chats. Screens use `useGroups()`.
 *
 * - Needs the installed app (the MLS core is native, its state lives in the SQLCipher
 *   database); elsewhere `available` is false and the group screens say so.
 * - Catches up whenever the socket (re)connects or the server says a group changed,
 *   coalescing bursts.
 * - Ghost Mode in groups: no read receipts, typing or presence unless I turn on
 *   sharing for that group; then they go inside MLS, and only then do I see others'
 *   (ADR-035). Presence is never sent.
 *   Alias Mode: members show under my private names for them, as everywhere.
 * - Groups carry text, stickers, avatar stickers, polls, reactions, edits, deletes and
 *   timers, and photos, videos, voice notes, files and GIFs. Media are group blobs (server
 *   `group_blobs`): each has its own key, sent inside MLS; only current members can
 *   open them, and view limits are counted per member. Duo stickers stay 1:1.
 */
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { ApiError } from '@/net/api';
import { useSession } from '@/features/identity/session';
import { encryptedDbAvailable, openEncryptedDb } from '@/storage/encryptedDb';
import { groupChatId, peerId, useActions, useRawAppState } from '@/state/store';
import type { State } from '@/state/types';
import type { Message } from '@/features/messaging/types';
import type { Wire } from '@/features/messaging/protocol';
import { messageBodyOf, useMessenger } from '@/features/messaging/MessengerProvider';
import { GroupEngine, type GroupInvite, type GroupSink, type Role, type Roster } from './engine';
import { nativeMls } from './mlsCore';
import { onGroupFrame, setGroupSender, viewingChat } from './groupBus';
import type { Preview } from './links';

const STATE_KEY = 'mls/state/v1';
const NOTES_KEY = 'mls/notes/v1';
/** The last MLS state that loaded at startup (ADR-035). */
const BACKUP_KEY = 'mls/state/prev/v1';
/** Body kinds groups carry (media needs a group access rule on the server first). */
// Media carries only a blob id and its key; the bytes are a group blob only members can open.
const GROUP_BODIES = new Set(['text', 'sticker', 'avatarSticker', 'poll', 'image', 'voice', 'file', 'gif', 'video']);

export type Groups = {
  /** False in the web preview and Expo Go: real groups need the installed app. */
  available: boolean;
  ready: boolean;
  invites: GroupInvite[];
  /** Groups I asked to join by link, waiting for an admin. */
  requested: string[];
  create: (meta: Preview, opts: { timerS: number | null; approval: boolean }, invite: string[]) => Promise<string>;
  roster: (gid: string) => Promise<Roster | null>;
  setMeta: (gid: string, meta: Preview) => Promise<void>;
  invite: (gid: string, usernames: string[]) => Promise<void>;
  acceptInvite: (id: string) => Promise<void>;
  declineInvite: (id: string) => Promise<void>;
  remove: (gid: string, username: string) => Promise<void>;
  setRole: (gid: string, username: string, role: Role) => Promise<void>;
  settings: (gid: string, patch: { approval?: boolean; timerS?: number | null }) => Promise<void>;
  approve: (gid: string, username: string, yes: boolean) => Promise<void>;
  /** Sign this phone's approval for someone already on the member list (ADR-031). */
  approveMember: (gid: string, username: string) => Promise<void>;
  leave: (gid: string, block?: boolean) => Promise<void>;
  report: (gid: string, reason: string, evidence?: string) => Promise<void>;
  createLink: (gid: string, ttlS: number, maxUses?: number) => Promise<{ id: string; link: string; expiresAt: number }>;
  revokeLink: (gid: string, linkId: string) => Promise<void>;
  resolveLink: GroupEngine['resolveLink'];
  joinLink: GroupEngine['joinLink'];
  /** chat id → username → typing until (ms). Only while I share in that group (ADR-035). */
  typing: Record<string, Record<string, number>>;
};

/** How long "typing…" shows after a signal, and the oldest signal still shown. */
export const GROUP_TYPING_MS = 6000;

const Ctx = createContext<Groups | null>(null);

export const groupAvailable = () => nativeMls() !== null && encryptedDbAvailable();

export function GroupProvider({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const state = useRawAppState();
  const a = useActions();
  const [ready, setReady] = useState(false);
  const [invites, setInvites] = useState<GroupInvite[]>([]);
  const [requested, setRequested] = useState<string[]>([]);
  const [typing, setTyping] = useState<Record<string, Record<string, number>>>({});
  const stateRef = useRef<State>(state);
  useLayoutEffect(() => { stateRef.current = state; }, [state]);
  const sessionRef = useRef(session);
  useLayoutEffect(() => { sessionRef.current = session; }, [session]);
  // Key transparency for MLS device keys lives in the messenger's KT instance (ADR-030).
  const msgr = useMessenger();
  const ktDevicesRef = useRef(msgr.ktDevices);
  const ktSetKeyRef = useRef(msgr.ktSetMyDeviceKey);
  useLayoutEffect(() => { ktDevicesRef.current = msgr.ktDevices; ktSetKeyRef.current = msgr.ktSetMyDeviceKey; }, [msgr.ktDevices, msgr.ktSetMyDeviceKey]);
  const engine = useRef<GroupEngine | null>(null);
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const available = groupAvailable();
  const signedIn = session.status === 'signedIn';

  const sink = useMemo<GroupSink>(() => ({
    upsert: (gid, r) => {
      const me = sessionRef.current.account?.username;
      if (!r) return a.upsertGroup(gid, null);
      const others = r.members.filter((m) => m.username !== me);
      const mine = r.members.find((m) => m.username === me);
      const myDevice = mine?.devices.find((d) => d.id === sessionRef.current.account?.deviceId);
      a.upsertGroup(gid, {
        role: r.role, approval: r.approval, timerS: r.timer_s,
        members: others.map((m) => m.username), admins: others.filter((m) => m.role === 'admin').map((m) => m.username),
        meAdmin: r.role === 'admin', pending: !myDevice?.in_group,
      });
    },
    meta: (gid, m, by) => {
      const chat = stateRef.current.chats[groupChatId(gid)];
      a.groupMeta(gid, m.name, m.desc);
      if (chat && chat.name !== m.name && by !== 'link') {
        a.addEvent(groupChatId(gid), 'joined', by === 'me' ? `You named the group “${m.name}”` : `@${by} named the group “${m.name}”`);
      }
    },
    currentMeta: (gid) => {
      const c = stateRef.current.chats[groupChatId(gid)];
      return c?.name ? { name: c.name, ...(c.description ? { desc: c.description } : {}) } : null;
    },
    message: (gid, from, w, sentAt, expiresAt) => {
      const cid = groupChatId(gid);
      if (w.t === 'typing') {
        // Reciprocal, never my own devices, and a stale one (queued while offline) is dropped.
        if (from === 'me' || !stateRef.current.chats[cid]?.group?.share || Date.now() - sentAt > GROUP_TYPING_MS) return;
        const until = Date.now() + GROUP_TYPING_MS;
        setTyping((t) => ({ ...t, [cid]: { ...t[cid], [from]: until } }));
        return;
      }
      if (w.t === 'msg' && from !== 'me') {
        // Their message ends their "typing…".
        setTyping((t) => (t[cid]?.[from] ? { ...t, [cid]: { ...t[cid], [from]: 0 } } : t));
      }
      applyGroupWire(a, cid, from, w, sentAt, expiresAt);
    },
    event: (gid, text) => a.addEvent(groupChatId(gid), 'joined', text),
    gone: (gid, why) => a.groupGone(gid, why === 'left' ? 'You left this group.' : 'You’re no longer in this group. Nothing new reaches you.'),
    invites: (list, req) => { setInvites(list); setRequested(req); },
    status: (gid, ids, s) => a.setStatus(groupChatId(gid), ids, s),
    known: () => Object.values(stateRef.current.chats).filter((c) => c.group && !c.group.left).map((c) => c.group!.id),
  }), [a]);

  const scheduleSync = useCallback(() => {
    if (syncTimer.current) return;
    syncTimer.current = setTimeout(() => {
      syncTimer.current = null;
      engine.current?.sync().catch(() => {});
    }, 250);
  }, []);

  // One engine per signed-in device.
  useEffect(() => {
    if (!signedIn || !available) {
      engine.current = null;
      setGroupSender(null);
      onGroupFrame(null);
      const id = setTimeout(() => { setReady(false); setInvites([]); setRequested([]); }, 0);
      return () => clearTimeout(id);
    }
    const acct = sessionRef.current.account;
    const core = nativeMls();
    if (!acct || !core) return;
    let alive = true;
    const e = new GroupEngine({
      core,
      api: (m, p, b) => sessionRef.current.call(m, p, b),
      failure: (x) => (x instanceof ApiError && !x.offline ? { status: x.status, code: x.code } : null),
      kv: {
        get: async () => (await (await openEncryptedDb()).first<{ v: Uint8Array }>('SELECT v FROM kv WHERE k = ?', [STATE_KEY]))?.v ?? null,
        set: async (v) => { await (await openEncryptedDb()).run('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [STATE_KEY, v]); },
      },
      backup: {
        get: async () => (await (await openEncryptedDb()).first<{ v: Uint8Array }>('SELECT v FROM kv WHERE k = ?', [BACKUP_KEY]))?.v ?? null,
        set: async (v) => { await (await openEncryptedDb()).run('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [BACKUP_KEY, v]); },
      },
      me: { username: acct.username, deviceId: acct.deviceId },
      sink,
      devices: (u, keys) => ktDevicesRef.current(u, keys),
      // Who was removed from which group, when (ADR-031): in the encrypted database.
      notes: {
        get: async () => {
          const v = (await (await openEncryptedDb()).first<{ v: Uint8Array }>('SELECT v FROM kv WHERE k = ?', [NOTES_KEY]))?.v;
          return v ? new TextDecoder().decode(v) : null;
        },
        set: async (v) => { await (await openEncryptedDb()).run('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [NOTES_KEY, new TextEncoder().encode(v)]); },
      },
    });
    engine.current = e;
    setGroupSender((chatId, wire, trackId) => {
      const gid = stateRef.current.chats[chatId]?.group?.id;
      if (gid) e.send(gid, wire, trackId).catch(() => {});
    });
    onGroupFrame((f) => {
      if (f.type === 'group_event') e.syncGroup(f.group).catch(() => {});
      else scheduleSync();
    });
    e.start().then(async () => {
      if (!alive) return;
      setReady(true);
      scheduleSync();
      // My own MLS device key must be in the public log (ADR-030).
      const me = await core('identity').catch(() => null);
      if (alive && typeof me?.signature_key === 'string') ktSetKeyRef.current(me.signature_key);
    }).catch(() => {});
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') scheduleSync(); });
    return () => { alive = false; sub.remove(); setGroupSender(null); onGroupFrame(null); engine.current = null; };
  }, [signedIn, available, sink, scheduleSync]);

  // "Group invites from non-friends" is enforced by the server: keep it in step.
  const fromStrangers = state.settings.groupInvitesFromStrangers;
  useEffect(() => {
    if (!ready) return;
    sessionRef.current.call('PUT', '/v1/groups/settings', { from_strangers: fromStrangers }).catch(() => {});
  }, [ready, fromStrangers]);

  const need = useCallback(() => {
    if (!engine.current) throw new ApiError(0, 'groups_unavailable');
    return engine.current;
  }, []);

  const value = useMemo<Groups>(() => ({
    available, ready, invites, requested,
    create: (meta, opts, inv) => need().create(meta, opts, inv),
    roster: (gid) => need().syncGroup(gid),
    setMeta: (gid, meta) => need().setMeta(gid, meta),
    invite: async (gid, names) => { await need().invite(gid, names); },
    acceptInvite: (id) => need().acceptInvite(id),
    declineInvite: (id) => need().declineInvite(id),
    remove: (gid, u) => need().remove(gid, u),
    setRole: (gid, u, r) => need().setRole(gid, u, r),
    settings: (gid, p) => need().settings(gid, p),
    approve: async (gid, u, yes) => { await need().approve(gid, u, yes); },
    approveMember: (gid, u) => need().approveMember(gid, u),
    leave: (gid, block) => need().leave(gid, block),
    report: async (gid, reason, evidence) => { await need().report(gid, reason, evidence); },
    createLink: (gid, ttl, max) => need().createLink(gid, ttl, max),
    revokeLink: async (gid, id) => { await need().revokeLink(gid, id); },
    resolveLink: (raw) => need().resolveLink(raw),
    joinLink: (raw, preview) => need().joinLink(raw, preview),
    typing,
  }), [available, ready, invites, requested, need, typing]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useGroups(): Groups {
  const g = useContext(Ctx);
  if (!g) throw new Error('useGroups outside GroupProvider');
  return g;
}

type StoreActions = ReturnType<typeof useActions>;

/** A decrypted, validated chat item from a group member (or my other device). */
export function applyGroupWire(a: StoreActions, chatId: string, from: string, w: Wire, sentAt: number, expiresAt: number) {
  const who = from === 'me' ? 'me' : peerId(from);
  switch (w.t) {
    case 'msg': {
      if (!GROUP_BODIES.has(w.body.kind)) return;
      const m = {
        ...messageBodyOf(w.body), id: w.id, chatId, from: who, sentAt, ttlMs: Math.max(1000, expiresAt - sentAt),
        ...(w.replyTo ? { replyTo: w.replyTo } : {}), ...(w.fx ? { fx: w.fx } : {}), ...(who === 'me' ? { status: 'sent' as const } : {}),
      } as Message;
      return a.addMessage(chatId, m, who !== 'me' && viewingChat() !== chatId);
    }
    case 'react': return a.remoteReact(chatId, w.id, who, w.emoji, w.on);
    case 'vote': return a.remoteVote(chatId, w.id, who, w.opts);
    case 'edit': return a.remoteEdit(chatId, w.id, who, w.text);
    case 'delete': return a.remoteDelete(chatId, w.id, who);
    case 'timer': return who === 'me' ? a.setTimer(chatId, w.ttlMs) : a.remoteTimer(chatId, w.ttlMs, who, `@${from}`);
    case 'read': return a.groupRead(chatId, w.ids, who);
  }
}
