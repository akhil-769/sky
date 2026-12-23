/**
 * Real 1:1 messaging: Signal protocol end to end (Phase 4, ADR-017).
 *
 * Owns this device's Signal sessions (through SignalManager), the relay socket,
 * delivery and read status, typing, the Ghost Mode grant sync and "active now".
 * Screens talk to it through `useMessenger()`.
 *
 * Trust rules:
 * - Every envelope is untrusted: decrypted by libsignal (which authenticates the
 *   sender's session), then validated by `decodeWire`, else dropped. A peer can only
 *   edit or delete its own messages (enforced in the store).
 * - A person's identity key is trusted on first use. A change is shown in the chat;
 *   if I had verified them, sending stays blocked until I look at the new safety
 *   number and approve it.
 * - Expiry uses the server's send time and expiry, not the sender's claim.
 * - Receipts and typing are sent only if *my* Ghost settings allow them for that
 *   person. The server separately requires both sides to allow them.
 * - The socket is closed whenever the app leaves the foreground.
 * - Sealed sender (ADR-018): messages go sealed when I have a certificate and their
 *   access key, so the relay doesn't learn who sent them; otherwise identified.
 *   Receipts and typing stay identified (the server enforces Ghost Mode on them).
 *   A sealed message is accepted only from a certificate that chains to the pinned
 *   trust root, and only from a connection.
 * - My other devices get a copy of what I send (`sync`), accepted only from myself.
 * - Undecryptable envelopes (not replays) reset the session and ask the sender to
 *   resend once (`retry`); resends come from a day-long, in-memory log.
 */
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { b64url, fromB64url } from '@/lib/b64';
import { secureRandomBytes } from '@/lib/random';
import { ApiError, request } from '@/net/api';
import { Relay, type RelayFrame, type RelayStatus } from '@/net/relay';
import { DEFAULT_AVATAR, sanitizeAvatar } from '@/features/avatar/config';
import { enabledFor } from '@/features/ghost/policy';
import { useSession } from '@/features/identity/session';
import type { Profile } from '@/features/identity/types';
import { openBlob, sealBlob } from '@/features/media/blobCrypto';
import { createAppSignal, e2eeAvailable } from '@/features/security/signal/appSignal';
import { DecryptError, UntrustedIdentityError, type IdentityEvent, type SignalManager } from '@/features/security/signal/manager';
import { std } from '@/features/security/signal/bridge';
import { nativeSignalCore } from '@/features/security/signal/nativeCore';
import { approveLink } from '@/features/identity/linkDevice';
import { KEYS, getSecure } from '@/storage/secure';
import { peerId, useActions, useRawAppState } from '@/state/store';
import type { State } from '@/state/types';
import { packVoice, unpackVoice } from '@/features/media/packing';
import { decodeWire, encodeWire, type Effect, type ViewLimit, type Wire, type WireBody } from './protocol';
import { duoCanReceive, duoCanSend, type Prefs } from './prefs';
import { fetchBlob, revokeBlob, uploadBlob, uploadGroupBlob, type BlobScope } from '@/features/media/blobAccess';
import { forget, forgetAll, keepOnly } from '@/features/media/mediaMemory';
import { fetchGif, reencodeAnimated, type GifResult } from '@/features/media/gifs';
import { reencodeReceivedAsync } from '@/features/media/jpegClean';
import { checkFile } from '@/features/media/fileTypes';
import { useLock } from '@/features/lock/LockProvider';
import { emitVibe } from '@/features/push/vibeBus';
import { isVibePattern } from '@/features/push/pushPayload';
import type { Stashed } from '@/features/lock/sealedSpace';
import type { PreparedPhoto } from '@/features/media/photo';
import { SealedSender, pinnedTrustRoot } from './sealedSender';
import { KeyTransparency, pinnedKtKeys, type ContactKt, type DeviceCheck, type KtAlert, type KtAnswer, type SelfDevices, type SelfKt } from '@/features/kt/transparency';
import { nativeMls } from '@/features/groups/mlsCore';
import { emitGroupFrame, sendToGroup, setViewingChat } from '@/features/groups/groupBus';
import { SentLog, remainingTtl } from './sentLog';
import { signalSend, type Sealing } from './signalSend';
import type { Message } from './types';
import { cleanMp4 } from '@/features/media/mp4';
import type { PreparedVideo } from '@/features/media/video';

type Grants = { receipts: boolean; typing: boolean; active: boolean };

/** 'unavailable': no libsignal here (web preview, Expo Go). Real chats need the app. */
export type E2eeState = 'starting' | 'ready' | 'unavailable' | 'error';
export type SafetyInfo = { digits: string; qr: string; verified: boolean; needsApproval: boolean };

/** QR payload for safety numbers: versioned prefix + libsignal's scannable bytes. */
export const SAFETY_QR_PREFIX = 'SKYSN1:';

/** A change to my account's devices, pushed by the server while I'm online. */
export type SecurityAlert = { id: string; kind: 'device_linked' | 'device_revoked' | 'recovered'; deviceName: string | null; at: number };

/** Wire types a person sends in a chat; these are copied to my other devices. */
const SYNCED = new Set<Wire['t']>(['msg', 'react', 'vote', 'edit', 'delete', 'timer']);
type Envelope = Extract<RelayFrame, { type: 'envelope' }>;

export type Messenger = {
  status: RelayStatus;
  e2ee: E2eeState;
  /** username → typing until (ms). Only ever filled when both sides allow typing. */
  typing: Record<string, number>;
  /** usernames whose Close Circle includes me and who are in SKY right now. */
  active: string[];
  openChatWith: (username: string) => string;
  sendBody: (chatId: string, body: WireBody, replyTo?: string, fx?: Effect) => void;
  /** Allow or stop duo stickers with this person (needs both). */
  setDuo: (chatId: string, on: boolean) => void;
  retry: (m: Message) => void;
  sendEdit: (chatId: string, id: string, text: string) => void;
  sendDelete: (chatId: string, id: string) => void;
  sendReaction: (chatId: string, id: string, emoji: string, on: boolean) => void;
  sendFile: (chatId: string, f: { name: string; mime: string; bytes: Uint8Array }, once: boolean) => Promise<void>;
  loadFile: (m: Extract<Message, { kind: 'file' }>) => Promise<Uint8Array>;
  /** Cleaned of metadata already; checked again here before the phone's player sees it. */
  sendVideo: (chatId: string, v: PreparedVideo, once: boolean) => Promise<void>;
  /** Decrypted and re-checked (mp4.ts): null-safe bytes for the player. Uses a view if limited. */
  loadVideo: (m: Extract<Message, { kind: 'video' }>) => Promise<Uint8Array>;
  /** My whole vote on a poll (empty = take it back). */
  sendVote: (chatId: string, id: string, opts: string[]) => void;
  sendTimer: (chatId: string, ttlMs: number) => void;
  sendVoice: (chatId: string, audio: Uint8Array, ms: number, ext: string, once?: boolean) => Promise<void>;
  loadVoice: (m: Extract<Message, { kind: 'voice' }>) => Promise<{ ext: string; audio: Uint8Array }>;
  sendImage: (chatId: string, photo: PreparedPhoto, views?: ViewLimit) => Promise<void>;
  /** Decrypted JPEG bytes, in memory only. Uses up a view when limited. */
  loadImage: (m: Extract<Message, { kind: 'image' | 'gif' }>) => Promise<Uint8Array>;
  sendGif: (chatId: string, g: GifResult) => Promise<void>;
  reportScreenshot: (chatId: string, what: 'chat' | 'media') => void;
  /** Alias, chat style, mute: applied here and synced to my own devices only. */
  savePrefs: (chatId: string, p: Prefs) => void;
  setTyping: (chatId: string, on: boolean) => void;
  /** Mark everything visible in this chat as seen (sends a read receipt if allowed). */
  markSeen: (chatId: string) => void;
  setViewing: (chatId: string | null) => void;
  refreshConnections: () => Promise<Set<string>>;
  /** Safety number with someone, or null before any key of theirs was seen. */
  safety: (username: string) => Promise<SafetyInfo | null>;
  /** Check a scanned safety QR; marks them verified if it matches. */
  verifyScan: (username: string, scanned: string) => Promise<boolean>;
  setVerified: (username: string, on: boolean) => Promise<void>;
  /** Accept their new key after a change (unblocks sending). */
  approveKey: (username: string) => Promise<void>;
  /** Device changes seen this session (newest first), until cleared. */
  securityAlerts: SecurityAlert[];
  clearSecurityAlerts: () => void;
  /** Approve the new device whose link QR was scanned (hands over keys and chats). */
  linkDevice: (qr: string) => Promise<{ history: 'full' | 'trimmed' | 'none' }>;
  /** Key transparency (ADR-024): my own entry in the public key log, and its alerts. */
  kt: { self: SelfKt; selfDevices: SelfDevices | null; alerts: KtAlert[]; acknowledge: (i: number) => void; checkSelf: () => void };
  /** Are these MLS device keys of @username in the public key log? (ADR-030) */
  ktDevices: (username: string, keys: string[]) => Promise<DeviceCheck>;
  /** This phone's MLS device key (from the group engine): checked with my own entry. */
  ktSetMyDeviceKey: (myKey: string) => void;
  /** Check someone's key against the public key log. */
  ktContact: (username: string) => Promise<ContactKt>;
};

const Ctx = createContext<Messenger | null>(null);

const ttlSec = (ms: number) => Math.min(7 * 86_400, Math.max(5, Math.round(ms / 1000)));
const newId = () => b64url(secureRandomBytes(16));

export function MessengerProvider({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const lock = useLock();
  const state = useRawAppState();
  const a = useActions();
  const [status, setStatus] = useState<RelayStatus>('offline');
  const [typing, setTypingMap] = useState<Record<string, number>>({});
  const [active, setActive] = useState<string[]>([]);
  const [e2ee, setE2ee] = useState<E2eeState>(() => (e2eeAvailable() ? 'starting' : 'unavailable'));
  const [securityAlerts, setSecurityAlerts] = useState<SecurityAlert[]>([]);
  const [ktSelf, setKtSelf] = useState<SelfKt>({ state: 'unknown' });
  const [ktSelfDevices, setKtSelfDevices] = useState<SelfDevices | null>(null);
  const myDeviceKey = useRef<string | null>(null);
  const [ktAlerts, setKtAlerts] = useState<KtAlert[]>([]);
  const ktRef = useRef<KeyTransparency | null>(null);
  const ktChecked = useRef(new Map<string, number>());

  // Callbacks below run long after render; they read the latest state through refs.
  // Layout effects run before any screen's passive effects, so screens never see stale state.
  const stateRef = useRef<State>(state);
  useLayoutEffect(() => { stateRef.current = state; }, [state]);
  // Decrypted media leaves memory as soon as its message is gone (expired or deleted).
  useEffect(() => {
    const live = new Set<string>();
    for (const list of Object.values(state.messages)) for (const m of list) if (m.kind === 'image' || m.kind === 'gif') live.add(m.id);
    keepOnly(live);
  }, [state.messages]);
  const sessionRef = useRef(session);
  useLayoutEffect(() => { sessionRef.current = session; }, [session]);

  const signal = useRef<Promise<SignalManager> | null>(null);
  const sentEnvelopes = useRef(new Map<string, { chatId: string; msgId: string }>());
  const receipted = useRef(new Set<string>());
  const viewing = useRef<string | null>(null);
  const lastGrants = useRef(new Map<string, string>());
  const typingSentAt = useRef(new Map<string, number>());
  const ackQueue = useRef<string[]>([]);
  const ackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const relay = useRef<Relay | null>(null);
  const sealedRef = useRef<SealedSender | null>(null);
  const sentLog = useRef(new SentLog());
  const retryAsked = useRef(new Map<string, number[]>());
  const sharing = useRef(new Set<string>());
  const dlvQueue = useRef(new Map<string, string[]>());
  /** Learned "this account has no other device": skip sync copies until that changes. */
  const noOtherDevices = useRef(false);
  const call = useCallback(<T,>(m: string, p: string, b?: unknown) => sessionRef.current.call<T>(m, p, b), []);

  // ---- Signal -------------------------------------------------------------------
  const onIdentity = useCallback((e: IdentityEvent) => {
    ktChecked.current.delete(e.name);
    a.addEvent(peerId(e.name), 'keyChange', e.wasVerified
      ? `@${e.name}’s safety number changed. You had verified them, so sending is paused until you check the new number.`
      : `@${e.name}’s safety number changed (new phone or reinstall). Check it in chat options if you want to be sure.`);
  }, [a]);

  /** This device's Signal manager, registered and topped up. One per sign-in. */
  const getSignal = useCallback((): Promise<SignalManager> => {
    if (!signal.current) {
      const p = (async () => {
        const m = await createAppSignal(sessionRef.current);
        if (!m) throw new Error('e2ee_unavailable');
        m.onIdentityChange = onIdentity;
        await m.maintain();
        const ss = new SealedSender(m.kv, {
          certificate: () => sessionRef.current.call('GET', '/v1/certificate'),
          setAccessKey: async (key) => { await sessionRef.current.call('PUT', '/v1/access-key', { key }); },
        }, pinnedTrustRoot(), __DEV__);
        sealedRef.current = ss;
        await ss.certificate().catch(() => null);
        m.trustRoot = ss.trustRoot();
        ss.myKey().catch(() => {}); // uploaded once; retried on the next start if offline
        const me = sessionRef.current.account?.username;
        const core = nativeMls();
        if (me) {
          const kt = new KeyTransparency({
            keys: () => sessionRef.current.call('GET', '/v1/kt/keys'),
            lookup: (u) => sessionRef.current.call<KtAnswer>('GET', `/v1/kt/lookup/${encodeURIComponent(u)}`),
            history: () => sessionRef.current.call<KtAnswer>('GET', '/v1/kt/history'),
            devices: (u) => sessionRef.current.call<KtAnswer>('GET', `/v1/kt/lookup/${encodeURIComponent(u)}/devices`),
            deviceHistory: () => sessionRef.current.call<KtAnswer>('GET', '/v1/kt/history/devices'),
          }, core ? (op, args) => core(op, args) : null, m.kv, pinnedKtKeys(), __DEV__, me);
          kt.onAlerts = (list) => setKtAlerts([...list]);
          ktRef.current = kt;
          kt.alerts().then((list) => setKtAlerts([...list])).catch(() => {});
        }
        return m;
      })();
      signal.current = p;
      p.then(() => setE2ee('ready'), (e) => {
        if (signal.current === p) signal.current = null; // try again next time
        setE2ee(e instanceof Error && e.message === 'e2ee_unavailable' ? 'unavailable' : 'error');
      });
    }
    return signal.current;
  }, [onIdentity]);

  // ---- connections ------------------------------------------------------------
  const refreshConnections = useCallback(async (): Promise<Set<string>> => {
    const r = await call<{ connections: Profile[] }>('GET', '/v1/connections');
    const names = new Set(r.connections.map((p) => p.username));
    for (const p of r.connections) {
      a.upsertPeer({ username: p.username, displayName: p.display_name ?? p.username, avatar: p.avatar ? sanitizeAvatar(p.avatar) : DEFAULT_AVATAR, bio: p.bio ?? undefined });
    }
    for (const c of Object.values(stateRef.current.chats)) {
      if (c.peer && !names.has(c.peer)) a.dropPeer(c.peer);
    }
    // Someone holding my access key left (removed, blocked): replace the key.
    sealedRef.current?.checkHolders(names).catch(() => {});
    return names;
  }, [a, call]);

  const openChatWith = useCallback((username: string) => {
    a.ensurePeerChat(username);
    return peerId(username);
  }, [a]);

  // ---- outgoing -----------------------------------------------------------------
  const myName = () => sessionRef.current.account?.username ?? null;

  type Posted = { id?: string; expires_at?: number };

  /** Encrypt for every device of `to` and post: sealed when possible, else identified. */
  // `urgent`: wake their phone with a content-free push if SKY isn't open there. Only new
  // messages are; receipts, reactions, key shares and settings never wake anyone.
  const post = useCallback(async (to: string, ttl: number, plaintext: Uint8Array, kind: 'message' | 'receipt', urgent = false) => {
    const m = await getSignal();
    const ss = sealedRef.current;
    let sealing: Sealing<Posted> | null = null;
    if (kind === 'message' && ss) {
      const [cert, key] = await Promise.all([ss.certificate(), ss.peerKey(to)]);
      m.trustRoot = ss.trustRoot();
      if (cert && key) {
        sealing = { certificate: cert, post: (body, devices) => request<Posted>('POST', '/v1/messages/sealed', {
          body: { to, body: b64url(body), ttl, devices, urgent }, headers: { 'Unidentified-Access-Key': key },
        }) };
      }
    }
    return signalSend(m, to, plaintext, (body, devices) =>
      call<Posted>('POST', '/v1/messages', { to, kind, body: b64url(body), ttl, devices, urgent }), sealing);
  }, [call, getSignal]);

  /** Give `to` my current access key, once per key (so they can send to me sealed). */
  const shareKey = useCallback(async (to: string, ttl: number) => {
    const ss = sealedRef.current;
    if (!ss || sharing.current.has(to) || !(await ss.needsMyKey(to))) return;
    sharing.current.add(to);
    try {
      const k = await ss.myKey();
      await post(to, ttl, encodeWire({ v: 1, t: 'ak', k }), 'message');
      await ss.sharedWith(to);
    } finally {
      sharing.current.delete(to);
    }
  }, [post]);

  /**
   * A copy of what I sent to `to`, for my other devices. With none, the server says
   * so once (`no_keys`) and we stop asking until a device is linked (security alert)
   * or a copy arrives from one.
   */
  const syncToSelf = useCallback(async (to: string, ttl: number, w: Wire) => {
    const me = myName();
    if (!me || noOtherDevices.current) return;
    const m = await getSignal();
    try {
      await signalSend(m, me, encodeWire({ v: 1, t: 'sync', to, w }), (body, devices) => {
        if (!devices.length) { noOtherDevices.current = true; return Promise.resolve({}); }
        return call<{ id?: string }>('POST', '/v1/messages', { to: me, kind: 'message', body: b64url(body), ttl, devices, urgent: false });
      });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'no_keys') noOtherDevices.current = true;
      else throw e;
    }
  }, [call, getSignal]);

  const deliver = useCallback(async (chatId: string, wire: Wire, kind: 'message' | 'receipt', trackId?: string) => {
    const chat = stateRef.current.chats[chatId];
    // Real groups go through MLS (features/groups). Receipts only if I share in this group (ADR-035).
    if (chat?.group) {
      if ((kind === 'receipt' && !chat.group.share) || chat.group.left || chat.group.pending) { if (trackId) a.setStatus(chatId, [trackId], 'failed'); return; }
      if (!sendToGroup(chatId, wire, trackId) && trackId) a.setStatus(chatId, [trackId], 'failed');
      return;
    }
    // Settings (duo consent) can go to a connection whose chat was never opened.
    const to = chat?.peer ?? connectionUsername(stateRef.current, chatId);
    if (!to || (!chat && wire.t !== 'duo')) return;
    const ttl = ttlSec(chat?.ttlMs ?? 7 * 86_400_000);
    try {
      if (kind === 'message') await shareKey(to, ttl).catch(() => {});
      const pt = encodeWire(wire);
      const r = await post(to, ttl, pt, kind, kind === 'message' && wire.t === 'msg');
      if (r.id) sentLog.current.record(r.id, { to, chatId, plaintext: pt, kind, at: Date.now(), expiresAt: r.expires_at ?? Date.now() + ttl * 1000 });
      if (trackId && r.id) {
        if (!r.sealed) sentEnvelopes.current.set(r.id, { chatId, msgId: trackId }); // sealed: the E2EE receipt says delivered
        a.setStatus(chatId, [trackId], 'sent');
      }
      if (kind === 'message' && SYNCED.has(wire.t)) syncToSelf(to, ttl, wire).catch(() => {});
    } catch (e) {
      if (trackId) a.setStatus(chatId, [trackId], 'failed');
      if (e instanceof UntrustedIdentityError && trackId) {
        a.addEvent(chatId, 'keyChange', `Not sent: @${to}’s safety number changed. Check and approve it in chat options to send again.`);
      }
    }
  }, [a, post, shareKey, syncToSelf]);

  const sendBody = useCallback((chatId: string, body: WireBody, replyTo?: string, fx?: Effect) => {
    if (body.kind === 'duo') {
      if (!duoCanSend(stateRef.current.contacts[chatId])) return; // both must allow it
    }
    const id = newId();
    a.send(chatId, { ...messageBodyOf(body), replyTo, ...(fx ? { fx } : {}), status: 'sending' } as Parameters<typeof a.send>[1], id);
    deliver(chatId, { v: 1, t: 'msg', id, body, ...(replyTo ? { replyTo } : {}), ...(fx ? { fx } : {}) }, 'message', id);
  }, [a, deliver]);


  /** Where a chat's attachments go: to the person, or to the group (MLS carries the key). */
  const scopeOf = (chatId: string): BlobScope => {
    const g = stateRef.current.chats[chatId]?.group;
    return g ? { group: g.id } : {};
  };
  const canAttach = (chatId: string) => {
    const c = stateRef.current.chats[chatId];
    return !!c && (!!c.peer || (!!c.group && !c.group.left && !c.group.pending));
  };
  const upload = async (chatId: string, sealed: Uint8Array, views?: ViewLimit, token?: string) => {
    const chat = stateRef.current.chats[chatId]!;
    const t = token ?? await sessionRef.current.token();
    return chat.group
      ? uploadGroupBlob(t, chat.group.id, ttlSec(chat.ttlMs), sealed, views)
      : uploadBlob(t, chat.peer!, ttlSec(chat.ttlMs), sealed, views);
  };

  /** Resend a failed message under the same id (receivers de-duplicate by id). */
  const retry = useCallback((m: Message) => {
    if (m.from !== 'me' || m.status !== 'failed') return;
    const body = wireBodyOf(m);
    if (!body) return;
    a.setStatus(m.chatId, [m.id], 'sending');
    deliver(m.chatId, { v: 1, t: 'msg', id: m.id, body, ...(m.replyTo ? { replyTo: m.replyTo } : {}), ...(m.fx ? { fx: m.fx } : {}) }, 'message', m.id);
  }, [a, deliver]);

  const sendEdit = useCallback((chatId: string, id: string, text: string) => {
    a.editMessage(chatId, id, text);
    deliver(chatId, { v: 1, t: 'edit', id, text }, 'message');
  }, [a, deliver]);

  const sendDelete = useCallback((chatId: string, id: string) => {
    const m = stateRef.current.messages[chatId]?.find((x) => x.id === id);
    // Deleting a photo or voice note takes its encrypted file off the server too.
    if (m && m.from === 'me' && (m.kind === 'image' || m.kind === 'voice' || m.kind === 'gif' || m.kind === 'file' || m.kind === 'video')) {
      sessionRef.current.token().then((t) => revokeBlob(t, m.blob, scopeOf(chatId))).catch(() => {});
    }
    forget(id);
    a.deleteMessage(chatId, id);
    deliver(chatId, { v: 1, t: 'delete', id }, 'message');
  }, [a, deliver]);

  const sendReaction = useCallback((chatId: string, id: string, emoji: string, on: boolean) => {
    a.remoteReact(chatId, id, 'me', emoji, on);
    deliver(chatId, { v: 1, t: 'react', id, emoji, on }, 'message');
  }, [a, deliver]);

  const sendVote = useCallback((chatId: string, id: string, opts: string[]) => {
    a.remoteVote(chatId, id, 'me', opts);
    deliver(chatId, { v: 1, t: 'vote', id, opts }, 'message');
  }, [a, deliver]);

  const sendTimer = useCallback((chatId: string, ttlMs: number) => {
    a.setTimer(chatId, ttlMs);
    deliver(chatId, { v: 1, t: 'timer', ttlMs }, 'message');
  }, [a, deliver]);

  const sendVoice = useCallback(async (chatId: string, audio: Uint8Array, ms: number, ext: string, once = false) => {
    if (!canAttach(chatId)) return;
    const { sealed, key } = sealBlob(packVoice(ext, audio));
    const blob = await upload(chatId, sealed, once ? 1 : undefined);
    sendBody(chatId, { kind: 'voice', blob, key: b64url(key), ms: Math.round(ms), ...(once ? { views: 1 as const } : {}) });
  }, [sendBody]);

  /** Photos: already re-encoded and stripped of metadata (photo.ts); encrypted here with a key of their own. */
  const sendImage = useCallback(async (chatId: string, photo: PreparedPhoto, views?: ViewLimit) => {
    if (!canAttach(chatId)) return;
    const { sealed, key } = sealBlob(photo.bytes);
    const blob = await upload(chatId, sealed, views);
    sendBody(chatId, { kind: 'image', blob, key: b64url(key), w: photo.w, h: photo.h, ...(views ? { views } : {}) });
  }, [sendBody]);

  /** A document: encrypted on this phone with its own key, uploaded as an opaque blob. */
  const sendFile = useCallback(async (chatId: string, f: { name: string; mime: string; bytes: Uint8Array }, once: boolean) => {
    if (!canAttach(chatId)) return;
    const { sealed, key } = sealBlob(f.bytes);
    const blob = await upload(chatId, sealed, once ? 1 : undefined);
    sendBody(chatId, { kind: 'file', blob, key: b64url(key), name: f.name, mime: f.mime, size: f.bytes.length, ...(once ? { views: 1 as const } : {}) });
  }, [sendBody]);

  /** A video: its own key, uploaded like a file. */
  const sendVideo = useCallback(async (chatId: string, v: PreparedVideo, once: boolean) => {
    if (!canAttach(chatId)) return;
    const { sealed, key } = sealBlob(v.bytes);
    const blob = await upload(chatId, sealed, once ? 1 : undefined);
    sendBody(chatId, { kind: 'video', blob, key: b64url(key), w: v.w, h: v.h, ms: v.ms, size: v.bytes.length, ...(once ? { views: 1 as const } : {}) });
  }, [sendBody]);

  /** Fetch and decrypt media. Uses up a view when limited; when none are left, the key is forgotten too. */
  const openMedia = useCallback(async (m: Extract<Message, { kind: 'voice' | 'image' | 'gif' | 'file' | 'video' }>): Promise<Uint8Array> => {
    try {
      const { data: sealed, viewsLeft } = await fetchBlob(await sessionRef.current.token(), m.blob, scopeOf(m.chatId));
      if (viewsLeft !== null && m.from !== 'me') a.setViewsLeft(m.chatId, m.id, viewsLeft);
      const data = openBlob(sealed, fromB64url(m.key));
      if (!data) throw new Error('media failed to decrypt');
      return data;
    } catch (e) {
      // Already used up (or expired) on the server: mark it, so it isn't offered again.
      if (e instanceof ApiError && (e.status === 404 || e.status === 409) && m.kind !== 'gif' && m.maxViews && m.from !== 'me') a.setViewsLeft(m.chatId, m.id, 0);
      throw e;
    }
  }, [a]);

  const loadVoice = useCallback(async (m: Extract<Message, { kind: 'voice' }>) => {
    const v = unpackVoice(await openMedia(m));
    if (!v) throw new Error('voice note failed to decrypt');
    return v;
  }, [openMedia]);

  /** A document, checked to really be the type its name says before anything opens it. */
  const loadFile = useCallback(async (m: Extract<Message, { kind: 'file' }>) => {
    const b = await openMedia(m);
    if (b.length !== m.size || checkFile(m.name, b)?.mime !== m.mime) throw new Error('file is not what it claims');
    return b;
  }, [openMedia]);

  /** The same container check the sender ran: anything else never reaches the player. */
  const loadVideo = useCallback(async (m: Extract<Message, { kind: 'video' }>) => {
    const b = await openMedia(m);
    const clean = b.length === m.size ? cleanMp4(b) : null;
    b.fill(0);
    if (!clean) throw new Error('video is not what it claims');
    return clean;
  }, [openMedia]);

  /**
   * Photos, GIFs and WebP are re-encoded by memory-safe Rust decoders first, so the
   * platform decoder sees only SKY's own JPEG or GIF (ADR-026).
   */
  const loadImage = useCallback(async (m: Extract<Message, { kind: 'image' | 'gif' }>) => {
    const b = await openMedia(m);
    if (m.kind === 'image') {
      const clean = await reencodeReceivedAsync(b, nativeMls());
      if (!clean) throw new Error('media is not the type it claims');
      b.fill(0);
      return clean;
    }
    const clean = await reencodeAnimated(b, m.mime, nativeMls());
    if (!clean) throw new Error('media is not the type it claims');
    if (clean.bytes !== b) b.fill(0);
    return clean.bytes;
  }, [openMedia]);

  /** A GIF picked from the provider: fetched through SKY's proxy, then sent encrypted like a photo. */
  const sendGif = useCallback(async (chatId: string, g: GifResult) => {
    if (!canAttach(chatId)) return;
    const token = await sessionRef.current.token();
    const { bytes, mime } = await fetchGif(token, g.full);
    const { sealed, key } = sealBlob(bytes);
    const blob = await upload(chatId, sealed, undefined, token);
    sendBody(chatId, { kind: 'gif', blob, key: b64url(key), w: g.w, h: g.h, mime });
  }, [sendBody]);

  /** Alias Mode: apply here, and copy to my other devices (never to the person). */
  const savePrefs = useCallback((chatId: string, p: Prefs) => {
    a.applyPrefs(chatId, p);
    // Look up the person, not the chat: aliases can be set before a chat is ever opened.
    const to = stateRef.current.chats[chatId]?.peer ?? connectionUsername(stateRef.current, chatId);
    // A cleared colour must travel as null: JSON drops undefined, and the other device wouldn't reset.
    const wire = p.style && 'mineColor' in p.style && p.style.mineColor === undefined ? { ...p, style: { ...p.style, mineColor: null as unknown as string } } : p;
    if (to) syncToSelf(to, 7 * 86_400, { v: 1, t: 'prefs', ...wire }).catch(() => {});
  }, [a, syncToSelf]);

  /** Duo stickers: my side of the consent, synced to my devices and told to them. */
  const setDuo = useCallback((chatId: string, on: boolean) => {
    savePrefs(chatId, { duo: on });
    deliver(chatId, { v: 1, t: 'duo', on }, 'message');
  }, [deliver, savePrefs]);

  /** I took a screenshot in this chat: tell them (where my phone can tell), and note it here too. */
  const reportScreenshot = useCallback((chatId: string, what: 'chat' | 'media') => {
    const chat = stateRef.current.chats[chatId];
    if (!chat?.peer) return;
    a.addEvent(chatId, 'screenshot', what === 'media' ? 'You took a screenshot of a photo' : 'You took a screenshot');
    deliver(chatId, { v: 1, t: 'shot', what }, 'message');
  }, [a, deliver]);

  const setTyping = useCallback((chatId: string, on: boolean) => {
    const s = stateRef.current;
    const chat = s.chats[chatId];
    if (chat?.group) {
      // Inside MLS, only "on", at most every 4 s; it fades on its own at the other end.
      if (!on || !chat.group.share || chat.group.left || chat.group.pending) return;
      if (Date.now() - (typingSentAt.current.get(chatId) ?? 0) < 4000) return;
      typingSentAt.current.set(chatId, Date.now());
      sendToGroup(chatId, { v: 1, t: 'typing' });
      return;
    }
    if (!chat?.peer || !enabledFor(s.ghost.typing, chatId)) return;
    const last = typingSentAt.current.get(chatId) ?? 0;
    if (on && Date.now() - last < 3000) return;
    typingSentAt.current.set(chatId, on ? Date.now() : 0);
    relay.current?.send({ type: 'typing', to: chat.peer, on });
  }, []);

  const markSeen = useCallback((chatId: string) => {
    const s = stateRef.current;
    const chat = s.chats[chatId];
    if (!chat?.peer && !chat?.group) return;
    const ids = (s.messages[chatId] ?? []).filter((m) => m.from !== 'me' && m.kind !== 'event' && !receipted.current.has(m.id)).map((m) => m.id);
    if (!ids.length) return;
    // Seen while invisible stays unreceipted forever: turning receipts on later never reveals past reads.
    ids.forEach((id) => receipted.current.add(id));
    if (chat.group ? !chat.group.share : !enabledFor(s.ghost.readReceipts, chatId)) return;
    deliver(chatId, { v: 1, t: 'read', ids: ids.slice(-200) }, 'receipt');
  }, [deliver]);

  const setViewing = useCallback((chatId: string | null) => { viewing.current = chatId; setViewingChat(chatId); }, []);

  // ---- incoming -----------------------------------------------------------------
  const flushAcks = useCallback(() => {
    ackTimer.current = null;
    const ids = ackQueue.current.splice(0, 500);
    if (!ids.length) return;
    if (!relay.current?.send({ type: 'ack', ids })) call('POST', '/v1/messages/ack', { ids }).catch(() => {});
  }, [call]);

  const ack = useCallback((id: string) => {
    ackQueue.current.push(id);
    if (!ackTimer.current) ackTimer.current = setTimeout(flushAcks, 250);
  }, [flushAcks]);

  const apply = useCallback((from: string, sentAt: number, expiresAt: number, w: Wire) => {
    const chatId = peerId(from);
    const who = peerId(from);
    switch (w.t) {
      case 'msg': {
        a.ensurePeerChat(from);
        // Duo stickers render only if I allowed them with this person (checked here, on my phone).
        if (w.body.kind === 'duo' && !duoCanReceive(stateRef.current.contacts[chatId])) return;
        const m = { ...messageBodyOf(w.body), id: w.id, chatId, from: who, sentAt, ttlMs: Math.max(1000, expiresAt - sentAt), ...(w.replyTo ? { replyTo: w.replyTo } : {}), ...(w.fx ? { fx: w.fx } : {}) } as Message;
        a.addMessage(chatId, m, viewing.current !== chatId); // the open chat screen calls markSeen
        return;
      }
      case 'react': return a.remoteReact(chatId, w.id, who, w.emoji, w.on);
      case 'vote': return a.remoteVote(chatId, w.id, who, w.opts);
      case 'edit': return a.remoteEdit(chatId, w.id, who, w.text);
      case 'delete': return a.remoteDelete(chatId, w.id, who);
      case 'timer': return a.remoteTimer(chatId, w.ttlMs, who, `@${from}`);
      case 'duo': return a.setTheirDuo(chatId, w.on);
      case 'shot':
        a.ensurePeerChat(from);
        return a.addEvent(chatId, 'screenshot', w.what === 'media' ? `@${from} took a screenshot of a photo` : `@${from} took a screenshot`);
      case 'read':
        // Shown only if I also share receipts with them (reciprocal, like the server).
        if (enabledFor(stateRef.current.ghost.readReceipts, chatId)) a.setStatus(chatId, w.ids, 'read');
        return;
    }
  }, [a]);

  /** Sealed messages get no relay receipt, so their recipient confirms delivery itself. */
  const queueDelivered = useCallback((from: string, id: string) => {
    const q = dlvQueue.current;
    const first = !q.has(from);
    q.set(from, [...(q.get(from) ?? []), id]);
    if (!first) return;
    setTimeout(() => {
      const ids = q.get(from) ?? [];
      q.delete(from);
      const chat = stateRef.current.chats[peerId(from)];
      for (let i = 0; i < ids.length; i += 200) {
        post(from, ttlSec(chat?.ttlMs ?? 86_400_000), encodeWire({ v: 1, t: 'dlv', ids: ids.slice(i, i + 200) }), 'message').catch(() => {});
      }
    }, 500);
  }, [post]);

  /** A broken session with `from`: start over and ask them to resend (at most 5 an hour). */
  const askRetry = useCallback(async (from: string, envelopeId: string) => {
    const now = Date.now();
    const recent = (retryAsked.current.get(from) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= 5) return;
    retryAsked.current.set(from, [...recent, now]);
    const m = await getSignal();
    await m.resetSession(from);
    await post(from, 86_400, encodeWire({ v: 1, t: 'retry', ids: [envelopeId] }), 'message');
  }, [getSignal, post]);

  const resendFor = useCallback(async (from: string, ids: string[]) => {
    const again = sentLog.current.takeForRetry(from, ids);
    if (!again.length) return;
    await (await getSignal()).resetSession(from); // they started over; so do we
    for (const s of again) {
      // Same kind (receipts stay identified, for Ghost Mode), and only the time it had left.
      const r = await post(s.to, remainingTtl(s), s.plaintext, s.kind).catch(() => null);
      if (r?.id) sentLog.current.record(r.id, { ...s, at: Date.now() });
    }
  }, [getSignal, post]);

  /** A copy of something my other device sent. */
  const applySync = useCallback((w: Extract<Wire, { t: 'sync' }>, sentAt: number, expiresAt: number) => {
    const chatId = peerId(w.to);
    const x = w.w;
    switch (x.t) {
      case 'msg': {
        a.ensurePeerChat(w.to);
        const m = { ...messageBodyOf(x.body), ...(x.fx ? { fx: x.fx } : {}), id: x.id, chatId, from: 'me', sentAt, ttlMs: Math.max(1000, expiresAt - sentAt), status: 'sent', ...(x.replyTo ? { replyTo: x.replyTo } : {}) } as Message;
        return a.addMessage(chatId, m, false);
      }
      case 'react': return a.remoteReact(chatId, x.id, 'me', x.emoji, x.on);
      case 'vote': return a.remoteVote(chatId, x.id, 'me', x.opts);
      case 'edit': return a.editMessage(chatId, x.id, x.text);
      case 'delete': return a.deleteMessage(chatId, x.id);
      case 'timer': return a.setTimer(chatId, x.ttlMs);
      case 'prefs': {
        const { v: _v, t: _t, ...p } = x;
        // A chat style needs the chat; this device may not have opened it yet.
        if (p.style || p.muted !== undefined) a.ensurePeerChat(w.to);
        return a.applyPrefs(chatId, p);
      }
    }
  }, [a]);

  const onEnvelope = useCallback(async (e: Envelope) => {
    let keep = false;
    try {
      if (e.expires_at <= Date.now()) return;
      const me = myName();
      // Store updates land on the next render, so use the fresh list, not stateRef.
      const isConnection = async (n: string) => n === me || !!stateRef.current.contacts[peerId(n)] || (await refreshConnections()).has(n);
      if (e.from !== null && !(await isConnection(e.from))) return; // not (or no longer) a connection
      let m: SignalManager;
      try {
        m = await getSignal();
      } catch {
        keep = true; // our own setup failed, not their message: leave it queued
        return;
      }
      // null: not for this device, or sealed by someone who isn't a connection (checked
      // before anything inside is decrypted or stored).
      const r = await m.receive(e.from, fromB64url(e.body), { acceptSealedFrom: isConnection });
      if (!r) return;
      const w = decodeWire(r.plaintext);
      if (!w) return;
      // Kinds must agree both ways: read receipts travel only as receipts, so the server's
      // Ghost Mode check can't be skipped by sending one as an ordinary (or sealed) message.
      if ((e.kind === 'receipt') !== (w.t === 'read')) return;
      // A locked chat that's sealed away: seal this too, and replay it when the chat is opened.
      const target = r.from === me ? (w.t === 'sync' ? peerId(w.to) : null) : w.t === 'ak' || w.t === 'retry' || w.t === 'kth' ? null : peerId(r.from);
      if (target && lock.isSealed(target) && (r.from === me ? await isConnection((w as { to: string }).to) : true)) {
        await lock.stash({ chatId: target, from: r.from, sentAt: e.sent_at, expiresAt: e.expires_at, w, mine: r.from === me });
        if (r.from !== me && r.sealed && w.t === 'msg') queueDelivered(r.from, w.id);
        return;
      }
      if (r.from === me) {
        noOtherDevices.current = false; // evidently I have another device
        if (w.t === 'sync' && (await isConnection(w.to))) applySync(w, e.sent_at, e.expires_at);
        return;
      }
      const chat = stateRef.current.chats[peerId(r.from)];
      shareKey(r.from, ttlSec(chat?.ttlMs ?? 86_400_000)).catch(() => {});
      switch (w.t) {
        case 'sync': return; // only from myself
        case 'ak': await sealedRef.current?.setPeerKey(r.from, w.k); return;
        case 'dlv': a.setStatus(peerId(r.from), w.ids, 'delivered'); return;
        case 'retry': resendFor(r.from, w.ids).catch(() => {}); return;
        case 'kth': ktRef.current?.gossip(r.from, w.h).catch(() => {}); return;
        case 'gmeta': case 'gstate': return; // groups only (inside MLS)
        default:
          apply(r.from, e.sent_at, e.expires_at, w);
          if (r.sealed && w.t === 'msg') queueDelivered(r.from, w.id);
      }
    } catch (err) {
      if (err instanceof ApiError && err.offline) keep = true; // retry on reconnect
      // A broken session (not a replay): start over and ask for it again.
      else if (err instanceof DecryptError && !err.duplicate && err.from !== myName()) askRetry(err.from, e.id).catch(() => {});
      // Anything else (replay, tampering, garbage, an invalid certificate) is dropped.
    } finally {
      // Undeliverable junk shouldn't sit in the queue; what we couldn't try yet stays.
      if (!keep) ack(e.id);
    }
  }, [a, ack, apply, applySync, askRetry, getSignal, lock, queueDelivered, refreshConnections, resendFor, shareKey]);

  // Replay what arrived for a locked chat while it was sealed, once it's opened.
  useEffect(() => {
    lock.setReplayer((list: Stashed[]) => {
      for (const s of list) {
        if (s.mine) { if (s.w.t === 'sync') applySync(s.w, s.sentAt, s.expiresAt); continue; }
        if (s.w.t === 'dlv') a.setStatus(s.chatId, s.w.ids, 'delivered');
        else apply(s.from, s.sentAt, s.expiresAt, s.w);
      }
    });
    return () => lock.setReplayer(null);
  }, [a, apply, applySync, lock]);

  const drain = useCallback(async () => {
    const r = await call<{ envelopes: Envelope[] }>('GET', '/v1/messages');
    for (const e of r.envelopes) await onEnvelope(e);
  }, [call, onEnvelope]);

  const onFrame = useCallback((f: RelayFrame) => {
    switch (f.type) {
      case 'envelope': onEnvelope(f); break;
      case 'delivered': {
        const t = sentEnvelopes.current.get(f.id);
        if (t) { a.setStatus(t.chatId, [t.msgId], 'delivered'); sentEnvelopes.current.delete(f.id); }
        break;
      }
      case 'typing':
        setTypingMap((m) => ({ ...m, [f.from]: f.on ? Date.now() + 6000 : 0 }));
        break;
      case 'security':
        noOtherDevices.current = false; // a device was linked or removed: ask again
        setSecurityAlerts((l) => [{ id: f.id, kind: f.kind, deviceName: f.device_name, at: f.at }, ...l.filter((x) => x.id !== f.id)].slice(0, 20));
        break;
      case 'vibe':
        if (typeof f.id === 'string' && typeof f.from === 'string' && isVibePattern(f.pattern) && typeof f.at === 'number') {
          emitVibe({ id: f.id, from: f.from, pattern: f.pattern, at: f.at });
        }
        break;
      case 'revoked':
        // Let the session notice (it will wipe and return to onboarding).
        call('GET', '/v1/me').catch(() => {});
        break;
      case 'group':
      case 'group_event':
      case 'group_invite':
        emitGroupFrame(f);
        break;
    }
  }, [a, call, onEnvelope]);

  // ---- lifecycle: connect only while signed in AND in the foreground -------------
  const signedIn = session.status === 'signedIn';
  useEffect(() => {
    if (!signedIn) {
      // Signed out / restored elsewhere: forget every key and id held in memory.
      signal.current = null;
      sealedRef.current = null;
      sentLog.current.clear();
      forgetAll(); // decrypted photos held in memory
      noOtherDevices.current = false;
      retryAsked.current.clear();
      dlvQueue.current.clear();
      sentEnvelopes.current.clear();
      receipted.current.clear();
      lastGrants.current.clear();
      typingSentAt.current.clear();
      ackQueue.current = [];
      return;
    }
    const r = new Relay(() => sessionRef.current.token(), onFrame, (st) => {
      setStatus(st);
      if (st === 'online') { drain().catch(() => {}); emitGroupFrame({ type: 'online' }); }
    });
    relay.current = r;
    const boot = () => {
      refreshConnections().catch(() => {});
      if (!e2eeAvailable()) return; // web preview: no real chats, so no relay either
      getSignal().then((m) => m.maintain()).catch(() => {});
      r.start();
    };
    if (AppState.currentState !== 'background') boot();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') boot();
      else if (s === 'background') { r.stop(); setActive([]); setTypingMap({}); }
    });
    return () => { sub.remove(); r.stop(); relay.current = null; setActive([]); setTypingMap({}); };
  }, [signedIn, onFrame, drain, getSignal, refreshConnections]);

  // Close Circle presence: poll while online. Nothing is stored anywhere.
  useEffect(() => {
    if (status !== 'online') return;
    const tick = () => call<{ active: string[] }>('GET', '/v1/active').then((r) => setActive(r.active)).catch(() => {});
    tick();
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, [status, call]);

  // Push my Ghost Mode choices to the server whenever they (or my connections) change.
  useEffect(() => {
    if (status !== 'online') return;
    for (const c of Object.values(state.contacts)) {
      const username = c.id.startsWith('u_') ? c.username : null;
      if (!username) continue;
      const g: Grants = {
        receipts: enabledFor(state.ghost.readReceipts, c.id),
        typing: enabledFor(state.ghost.typing, c.id),
        active: state.ghost.closeCircle.includes(c.id),
      };
      const key = JSON.stringify(g);
      if (lastGrants.current.get(username) === key) continue;
      lastGrants.current.set(username, key);
      call('PUT', `/v1/ghost/${encodeURIComponent(username)}`, g).catch(() => lastGrants.current.delete(username));
    }
  }, [status, state.ghost, state.contacts, call]);

  // ---- safety numbers -----------------------------------------------------------
  // ---- key transparency (ADR-024) ----------------------------------------------
  const ktWarned = useRef(new Set<string>());
  const ktGossiped = useRef(new Map<string, number>());
  const ktContact = useCallback(async (username: string): Promise<ContactKt> => {
    const m = await getSignal();
    const kt = ktRef.current;
    if (!kt) return { state: 'unavailable', why: 'no_core' };
    const p = await m.peerIdentity(username);
    const r = await kt.checkContact(username, p ? b64url(p.identityKey) : null);
    ktChecked.current.set(username, Date.now());
    // Gossip (Phase 12): once a day, send them my newest signed head to compare logs.
    if (r.state === 'verified' && Date.now() - (ktGossiped.current.get(username) ?? 0) > 86_400_000) {
      const h = await kt.latestHead();
      if (h) {
        ktGossiped.current.set(username, Date.now());
        post(username, 86_400, encodeWire({ v: 1, t: 'kth', h }), 'message').catch(() => ktGossiped.current.delete(username));
      }
    }
    if (r.state === 'changed' && !ktWarned.current.has(`${username}:${r.version}`)) {
      ktWarned.current.add(`${username}:${r.version}`);
      a.addEvent(peerId(username), 'keyChange',
        `@${username}’s key in SKY’s public key log isn’t the one this phone uses for them. If they got a new phone, their next message brings the new key; otherwise check the safety number in chat options.`);
    }
    return r;
  }, [getSignal, a, post]);

  const ktCheckSelf = useCallback(async () => {
    const m = await getSignal();
    const kt = ktRef.current;
    const mine = m.localIdentityKey();
    if (!kt || !mine) return;
    setKtSelf(await kt.checkSelf(b64url(mine)));
    if (myDeviceKey.current) setKtSelfDevices(await kt.checkSelfDevices(myDeviceKey.current));
  }, [getSignal]);

  // My own entry now and every 6 hours; contacts not checked in the last day, a few at a time.
  const contactsRef = useRef(state.contacts);
  useLayoutEffect(() => { contactsRef.current = state.contacts; }, [state.contacts]);
  useEffect(() => {
    if (!signedIn || e2ee !== 'ready') return;
    const tick = () => {
      ktCheckSelf().catch(() => {});
      const day = Date.now() - 86_400_000;
      const due = Object.values(contactsRef.current)
        .filter((c) => c.id.startsWith('u_') && (ktChecked.current.get(c.username) ?? 0) < day)
        .slice(0, 20);
      (async () => { for (const c of due) await ktContact(c.username).catch(() => null); })();
    };
    tick();
    const t = setInterval(tick, 6 * 3_600_000);
    return () => clearInterval(t);
  }, [signedIn, e2ee, ktCheckSelf, ktContact]);

  const ktAcknowledge = useCallback((i: number) => { ktRef.current?.acknowledge(i).catch(() => {}); }, []);
  const kt = useMemo(() => ({
    self: ktSelf, selfDevices: ktSelfDevices, alerts: ktAlerts, acknowledge: ktAcknowledge, checkSelf: () => { ktCheckSelf().catch(() => {}); },
  }), [ktSelf, ktSelfDevices, ktAlerts, ktAcknowledge, ktCheckSelf]);
  const ktDevices = useCallback(async (username: string, keys: string[]): Promise<DeviceCheck> => {
    await getSignal().catch(() => null); // the KT instance is made with the Signal store
    return ktRef.current ? ktRef.current.checkDevices(username, keys) : 'unknown';
  }, [getSignal]);
  const ktSetMyDeviceKey = useCallback((myKey: string) => {
    if (myDeviceKey.current === myKey) return;
    myDeviceKey.current = myKey;
    ktCheckSelf().catch(() => {});
  }, [ktCheckSelf]);

  const safety = useCallback(async (username: string): Promise<SafetyInfo | null> => {
    const m = await getSignal();
    const [n, p] = await Promise.all([m.safetyNumber(username), m.peerIdentity(username)]);
    if (!n || !p) return null;
    return { digits: n.digits, qr: SAFETY_QR_PREFIX + std.enc(n.scannable), verified: p.verified, needsApproval: p.needsApproval };
  }, [getSignal]);

  const verifyScan = useCallback(async (username: string, scanned: string) => {
    if (!scanned.startsWith(SAFETY_QR_PREFIX)) return false;
    let bytes: Uint8Array;
    try { bytes = std.dec(scanned.slice(SAFETY_QR_PREFIX.length)); } catch { return false; }
    const m = await getSignal();
    const ok = await m.verifyScanned(username, bytes);
    if (ok) await m.approveIdentity(username);
    return ok;
  }, [getSignal]);

  const setVerified = useCallback(async (username: string, on: boolean) => {
    const m = await getSignal();
    await m.setVerified(username, on);
    if (on) await m.approveIdentity(username);
  }, [getSignal]);

  const approveKey = useCallback(async (username: string) => {
    await (await getSignal()).approveIdentity(username);
  }, [getSignal]);

  const clearSecurityAlerts = useCallback(() => setSecurityAlerts([]), []);

  const linkDevice = useCallback(async (qr: string) => {
    const m = await getSignal();
    const core = nativeSignalCore();
    const acct = sessionRef.current.account;
    const saved = await getSecure(KEYS.signalIdentity);
    if (!core || !acct || !saved) throw new ApiError(0, 'e2ee_unavailable');
    const j = JSON.parse(saved) as { ikp: string; ik: string };
    return approveLink(qr, {
      core, signal: m, identity: { ikp: j.ikp, ik: j.ik }, account: { username: acct.username, skyId: acct.skyId },
      state: stateRef.current, call, token: () => sessionRef.current.token(), sign: (parts) => sessionRef.current.sign(parts),
    });
  }, [call, getSignal]);

  const value = useMemo<Messenger>(() => ({
    status, e2ee, typing, active, openChatWith, sendBody, retry, sendEdit, sendDelete, sendReaction, sendVote, sendTimer, sendVoice, loadVoice, sendImage, loadImage, sendGif, sendFile, loadFile, sendVideo, loadVideo, reportScreenshot, savePrefs, setDuo,
    setTyping, markSeen, setViewing, refreshConnections, safety, verifyScan, setVerified, approveKey, securityAlerts: signedIn ? securityAlerts : [], clearSecurityAlerts, linkDevice, kt, ktContact, ktDevices, ktSetMyDeviceKey,
  }), [status, e2ee, typing, active, openChatWith, sendBody, retry, sendEdit, sendDelete, sendReaction, sendVote, sendTimer, sendVoice, loadVoice, sendImage, loadImage, sendGif, sendFile, loadFile, sendVideo, loadVideo, reportScreenshot, savePrefs, setDuo, setTyping, markSeen, setViewing, refreshConnections, safety, verifyScan, setVerified, approveKey, signedIn, securityAlerts, clearSecurityAlerts, linkDevice, kt, ktContact, ktDevices, ktSetMyDeviceKey]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMessenger(): Messenger {
  const m = useContext(Ctx);
  if (!m) throw new Error('useMessenger outside MessengerProvider');
  return m;
}

export function wireBodyOf(m: Message): WireBody | null {
  switch (m.kind) {
    case 'text': return { kind: 'text', text: m.text };
    case 'sticker': return { kind: 'sticker', stickerId: m.stickerId };
    case 'avatarSticker': return { kind: 'avatarSticker', expression: m.expression, caption: m.caption };
    case 'duo': return { kind: 'duo', mine: m.mine, yours: m.yours, caption: m.caption };
    case 'voice': return { kind: 'voice', blob: m.blob, key: m.key, ms: m.ms, ...(m.maxViews === 1 ? { views: 1 as const } : {}) };
    case 'image': return { kind: 'image', blob: m.blob, key: m.key, w: m.w, h: m.h, ...(m.maxViews ? { views: m.maxViews as ViewLimit } : {}) };
    case 'gif': return { kind: 'gif', blob: m.blob, key: m.key, w: m.w, h: m.h, mime: m.mime };
    case 'video': return { kind: 'video', blob: m.blob, key: m.key, w: m.w, h: m.h, ms: m.ms, size: m.size, ...(m.maxViews === 1 ? { views: 1 as const } : {}) };
    case 'file': return { kind: 'file', blob: m.blob, key: m.key, name: m.name, mime: m.mime, size: m.size, ...(m.maxViews === 1 ? { views: 1 as const } : {}) };
    case 'poll': return { kind: 'poll', question: m.question, options: m.options.map(({ id, label }) => ({ id, label })), ...(m.multi ? { multi: true as const } : {}) };
    default: return null;
  }
}

/** The username of a real connection (contact id `u_<username>`), chat or not. */
function connectionUsername(s: { contacts: Record<string, { id: string; username: string }> }, contactId: string): string | undefined {
  const c = s.contacts[contactId];
  return c && c.id === peerId(c.username) ? c.username : undefined;
}

/** The wire's `views` is stored as `maxViews` (the received count lives next to it). */
export function messageBodyOf(b: WireBody) {
  if (b.kind === 'poll') return { ...b, options: b.options.map((o) => ({ ...o, votes: [] as string[] })) };
  if ((b.kind === 'voice' || b.kind === 'image' || b.kind === 'file' || b.kind === 'video') && b.views) {
    const { views, ...rest } = b;
    return { ...rest, maxViews: views };
  }
  return b;
}
