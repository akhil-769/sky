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
 */
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { b64url, fromB64url } from '@/lib/b64';
import { secureRandomBytes } from '@/lib/random';
import { ApiError, requestBytes } from '@/net/api';
import { Relay, type RelayFrame, type RelayStatus } from '@/net/relay';
import { DEFAULT_AVATAR, sanitizeAvatar } from '@/features/avatar/config';
import { enabledFor } from '@/features/ghost/policy';
import { useSession } from '@/features/identity/session';
import type { Profile } from '@/features/identity/types';
import { openBlob, sealBlob } from '@/features/media/blobCrypto';
import { createAppSignal, e2eeAvailable } from '@/features/security/signal/appSignal';
import { UntrustedIdentityError, type IdentityEvent, type SignalManager } from '@/features/security/signal/manager';
import { std } from '@/features/security/signal/bridge';
import { peerId, useActions, useAppState } from '@/state/store';
import type { State } from '@/state/types';
import { packVoice, unpackVoice } from '@/features/media/packing';
import { strFromU8 } from './utf8';
import { decodeWire, encodeWire, type Wire, type WireBody } from './protocol';
import { signalSend } from './signalSend';
import type { Message } from './types';

type Grants = { receipts: boolean; typing: boolean; active: boolean };

/** 'unavailable': no libsignal here (web preview, Expo Go). Real chats need the app. */
export type E2eeState = 'starting' | 'ready' | 'unavailable' | 'error';
export type SafetyInfo = { digits: string; qr: string; verified: boolean; needsApproval: boolean };

/** QR payload for safety numbers: versioned prefix + libsignal's scannable bytes. */
export const SAFETY_QR_PREFIX = 'SKYSN1:';

export type Messenger = {
  status: RelayStatus;
  e2ee: E2eeState;
  /** username → typing until (ms). Only ever filled when both sides allow typing. */
  typing: Record<string, number>;
  /** usernames whose Close Circle includes me and who are in SKY right now. */
  active: string[];
  openChatWith: (username: string) => string;
  sendBody: (chatId: string, body: WireBody, replyTo?: string) => void;
  retry: (m: Message) => void;
  sendEdit: (chatId: string, id: string, text: string) => void;
  sendDelete: (chatId: string, id: string) => void;
  sendReaction: (chatId: string, id: string, emoji: string, on: boolean) => void;
  sendTimer: (chatId: string, ttlMs: number) => void;
  sendVoice: (chatId: string, audio: Uint8Array, ms: number, ext: string) => Promise<void>;
  loadVoice: (m: Extract<Message, { kind: 'voice' }>) => Promise<{ ext: string; audio: Uint8Array }>;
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
};

const Ctx = createContext<Messenger | null>(null);

const ttlSec = (ms: number) => Math.min(7 * 86_400, Math.max(5, Math.round(ms / 1000)));
const newId = () => b64url(secureRandomBytes(16));

export function MessengerProvider({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const state = useAppState();
  const a = useActions();
  const [status, setStatus] = useState<RelayStatus>('offline');
  const [typing, setTypingMap] = useState<Record<string, number>>({});
  const [active, setActive] = useState<string[]>([]);
  const [e2ee, setE2ee] = useState<E2eeState>(() => (e2eeAvailable() ? 'starting' : 'unavailable'));

  // Callbacks below run long after render; they read the latest state through refs.
  // Layout effects run before any screen's passive effects, so screens never see stale state.
  const stateRef = useRef<State>(state);
  useLayoutEffect(() => { stateRef.current = state; }, [state]);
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
  const call = useCallback(<T,>(m: string, p: string, b?: unknown) => sessionRef.current.call<T>(m, p, b), []);

  // ---- Signal -------------------------------------------------------------------
  const onIdentity = useCallback((e: IdentityEvent) => {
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
    return names;
  }, [a, call]);

  const openChatWith = useCallback((username: string) => {
    a.ensurePeerChat(username);
    return peerId(username);
  }, [a]);

  // ---- outgoing -----------------------------------------------------------------
  const deliver = useCallback(async (chatId: string, wire: Wire, kind: 'message' | 'receipt', trackId?: string) => {
    const chat = stateRef.current.chats[chatId];
    const to = chat?.peer;
    if (!chat || !to) return;
    try {
      const m = await getSignal();
      const r = await signalSend(m, to, encodeWire(wire), (body, devices) =>
        call<{ id?: string }>('POST', '/v1/messages', { to, kind, body: b64url(body), ttl: ttlSec(chat.ttlMs), devices }));
      if (trackId && r.id) {
        sentEnvelopes.current.set(r.id, { chatId, msgId: trackId });
        a.setStatus(chatId, [trackId], 'sent');
      }
    } catch (e) {
      if (trackId) a.setStatus(chatId, [trackId], 'failed');
      if (e instanceof UntrustedIdentityError && trackId) {
        a.addEvent(chatId, 'keyChange', `Not sent: @${to}’s safety number changed. Check and approve it in chat options to send again.`);
      }
    }
  }, [a, call, getSignal]);

  const sendBody = useCallback((chatId: string, body: WireBody, replyTo?: string) => {
    const id = newId();
    a.send(chatId, { ...body, replyTo, status: 'sending' } as Parameters<typeof a.send>[1], id);
    deliver(chatId, { v: 1, t: 'msg', id, body, ...(replyTo ? { replyTo } : {}) }, 'message', id);
  }, [a, deliver]);

  /** Resend a failed message under the same id (receivers de-duplicate by id). */
  const retry = useCallback((m: Message) => {
    if (m.from !== 'me' || m.status !== 'failed') return;
    const body = wireBodyOf(m);
    if (!body) return;
    a.setStatus(m.chatId, [m.id], 'sending');
    deliver(m.chatId, { v: 1, t: 'msg', id: m.id, body, ...(m.replyTo ? { replyTo: m.replyTo } : {}) }, 'message', m.id);
  }, [a, deliver]);

  const sendEdit = useCallback((chatId: string, id: string, text: string) => {
    a.editMessage(chatId, id, text);
    deliver(chatId, { v: 1, t: 'edit', id, text }, 'message');
  }, [a, deliver]);

  const sendDelete = useCallback((chatId: string, id: string) => {
    a.deleteMessage(chatId, id);
    deliver(chatId, { v: 1, t: 'delete', id }, 'message');
  }, [a, deliver]);

  const sendReaction = useCallback((chatId: string, id: string, emoji: string, on: boolean) => {
    a.remoteReact(chatId, id, 'me', emoji, on);
    deliver(chatId, { v: 1, t: 'react', id, emoji, on }, 'message');
  }, [a, deliver]);

  const sendTimer = useCallback((chatId: string, ttlMs: number) => {
    a.setTimer(chatId, ttlMs);
    deliver(chatId, { v: 1, t: 'timer', ttlMs }, 'message');
  }, [a, deliver]);

  const sendVoice = useCallback(async (chatId: string, audio: Uint8Array, ms: number, ext: string) => {
    const chat = stateRef.current.chats[chatId];
    if (!chat?.peer) return;
    const { sealed, key } = sealBlob(packVoice(ext, audio));
    const token = await sessionRef.current.token();
    const res = await requestBytes('POST', `/v1/blobs?to=${encodeURIComponent(chat.peer)}&ttl=${ttlSec(chat.ttlMs)}`, token, sealed);
    const { id: blob } = JSON.parse(strFromU8(res)) as { id: string };
    sendBody(chatId, { kind: 'voice', blob, key: b64url(key), ms: Math.round(ms) });
  }, [sendBody]);

  const loadVoice = useCallback(async (m: Extract<Message, { kind: 'voice' }>) => {
    const token = await sessionRef.current.token();
    const sealed = await requestBytes('GET', `/v1/blobs/${encodeURIComponent(m.blob)}`, token);
    const data = openBlob(sealed, fromB64url(m.key));
    const v = data ? unpackVoice(data) : null;
    if (!v) throw new Error('voice note failed to decrypt');
    return v;
  }, []);

  const setTyping = useCallback((chatId: string, on: boolean) => {
    const s = stateRef.current;
    const chat = s.chats[chatId];
    if (!chat?.peer || !enabledFor(s.ghost.typing, chatId)) return;
    const last = typingSentAt.current.get(chatId) ?? 0;
    if (on && Date.now() - last < 3000) return;
    typingSentAt.current.set(chatId, on ? Date.now() : 0);
    relay.current?.send({ type: 'typing', to: chat.peer, on });
  }, []);

  const markSeen = useCallback((chatId: string) => {
    const s = stateRef.current;
    const chat = s.chats[chatId];
    if (!chat?.peer) return;
    const ids = (s.messages[chatId] ?? []).filter((m) => m.from !== 'me' && m.kind !== 'event' && !receipted.current.has(m.id)).map((m) => m.id);
    if (!ids.length) return;
    // Seen while invisible stays unreceipted forever: turning receipts on later never reveals past reads.
    ids.forEach((id) => receipted.current.add(id));
    if (!enabledFor(s.ghost.readReceipts, chatId)) return;
    deliver(chatId, { v: 1, t: 'read', ids: ids.slice(-200) }, 'receipt');
  }, [deliver]);

  const setViewing = useCallback((chatId: string | null) => { viewing.current = chatId; }, []);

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
        const m = { ...w.body, id: w.id, chatId, from: who, sentAt, ttlMs: Math.max(1000, expiresAt - sentAt), ...(w.replyTo ? { replyTo: w.replyTo } : {}) } as Message;
        a.addMessage(chatId, m, viewing.current !== chatId); // the open chat screen calls markSeen
        return;
      }
      case 'react': return a.remoteReact(chatId, w.id, who, w.emoji, w.on);
      case 'edit': return a.remoteEdit(chatId, w.id, who, w.text);
      case 'delete': return a.remoteDelete(chatId, w.id, who);
      case 'timer': return a.remoteTimer(chatId, w.ttlMs, who, `@${from}`);
      case 'read':
        // Shown only if I also share receipts with them (reciprocal, like the server).
        if (enabledFor(stateRef.current.ghost.readReceipts, chatId)) a.setStatus(chatId, w.ids, 'read');
        return;
    }
  }, [a]);

  const onEnvelope = useCallback(async (e: Extract<RelayFrame, { type: 'envelope' }>) => {
    let keep = false;
    try {
      if (e.expires_at <= Date.now()) return;
      // Store updates land on the next render, so use the fresh list, not stateRef.
      const known = !!stateRef.current.contacts[peerId(e.from)] || (await refreshConnections()).has(e.from);
      if (!known) return; // not (or no longer) a connection
      let m: SignalManager;
      try {
        m = await getSignal();
      } catch {
        keep = true; // our own setup failed, not their message: leave it queued
        return;
      }
      const pt = await m.decrypt(e.from, fromB64url(e.body)); // null: not for this device
      const w = pt ? decodeWire(pt) : null;
      if (!w) return;
      if (e.kind === 'receipt' && w.t !== 'read') return; // kinds must agree
      apply(e.from, e.sent_at, e.expires_at, w);
    } catch (err) {
      if (err instanceof ApiError && err.offline) keep = true; // retry on reconnect
      // Anything else (no session, replay, tampering, garbage) can never be decrypted: drop it.
    } finally {
      // Undeliverable junk shouldn't sit in the queue; what we couldn't try yet stays.
      if (!keep) ack(e.id);
    }
  }, [ack, apply, getSignal, refreshConnections]);

  const drain = useCallback(async () => {
    const r = await call<{ envelopes: Extract<RelayFrame, { type: 'envelope' }>[] }>('GET', '/v1/messages');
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
      case 'revoked':
        // Let the session notice (it will wipe and return to onboarding).
        call('GET', '/v1/me').catch(() => {});
        break;
    }
  }, [a, call, onEnvelope]);

  // ---- lifecycle: connect only while signed in AND in the foreground -------------
  const signedIn = session.status === 'signedIn';
  useEffect(() => {
    if (!signedIn) {
      // Signed out / restored elsewhere: forget every key and id held in memory.
      signal.current = null;
      sentEnvelopes.current.clear();
      receipted.current.clear();
      lastGrants.current.clear();
      typingSentAt.current.clear();
      ackQueue.current = [];
      return;
    }
    const r = new Relay(() => sessionRef.current.token(), onFrame, (st) => {
      setStatus(st);
      if (st === 'online') drain().catch(() => {});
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

  const value = useMemo<Messenger>(() => ({
    status, e2ee, typing, active, openChatWith, sendBody, retry, sendEdit, sendDelete, sendReaction, sendTimer, sendVoice, loadVoice,
    setTyping, markSeen, setViewing, refreshConnections, safety, verifyScan, setVerified, approveKey,
  }), [status, e2ee, typing, active, openChatWith, sendBody, retry, sendEdit, sendDelete, sendReaction, sendTimer, sendVoice, loadVoice, setTyping, markSeen, setViewing, refreshConnections, safety, verifyScan, setVerified, approveKey]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMessenger(): Messenger {
  const m = useContext(Ctx);
  if (!m) throw new Error('useMessenger outside MessengerProvider');
  return m;
}

function wireBodyOf(m: Message): WireBody | null {
  switch (m.kind) {
    case 'text': return { kind: 'text', text: m.text };
    case 'sticker': return { kind: 'sticker', stickerId: m.stickerId };
    case 'avatarSticker': return { kind: 'avatarSticker', expression: m.expression, caption: m.caption };
    case 'voice': return { kind: 'voice', blob: m.blob, key: m.key, ms: m.ms };
    default: return null;
  }
}
