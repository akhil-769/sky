/**
 * Remote Vibe and notifications for a real account (Phase 8).
 *
 * The server decides who may send a VIBE (mutual opt-in, cooldowns, limits, blocks);
 * this keeps the app's view of those settings, sends, shows honest status, and turns
 * push on or off for this device. A VIBE's status is only ever what SKY knows:
 * "Sent", then "Delivered to device" when their phone confirmed. Never "vibrated".
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { router } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useSession } from '@/features/identity/session';
import { localId, peerId, useActions, useRawAppState } from '@/state/store';
import { ApiError } from '@/net/api';
import { b64url } from '@/lib/b64';
import { KEYS, deleteSecure, getSecure, setSecure } from '@/storage/secure';
import {
  askNotificationPermission, deviceToken, ensureChannels, notificationPermission, notifyVibe, pushKey, savePushNames, startPush,
  type Permission,
} from '@/features/push/push';
import { onVibe } from '@/features/push/vibeBus';
import { isVibePattern, VIBE_TIMINGS, type VibePattern } from '@/features/push/pushPayload';
import { previewPattern } from './preview';
import type { VibeAudience } from './patterns';

export type VibePerson = { picked: boolean; theyAllow: boolean };
export type EnableResult = { ok: true; delivering: boolean } | { ok: false; reason: 'denied' | 'blocked' | 'unavailable' | 'offline' };
export const COOLDOWN_CHOICES = [10, 30, 60, 300, 900] as const;

type Ctx = {
  /** Server settings loaded (real account, online at least once). */
  ready: boolean;
  policy: VibeAudience;
  cooldownS: number;
  people: Record<string, VibePerson>;
  muted: string[];
  push: { permission: Permission; on: boolean; delivering: boolean | null };
  setPolicy: (p: VibeAudience) => Promise<void>;
  setCooldown: (s: number) => Promise<void>;
  setPicked: (username: string, allow: boolean) => Promise<void>;
  setMuted: (username: string, muted: boolean) => void;
  enablePush: () => Promise<EnableResult>;
  disablePush: () => Promise<void>;
  /** Send a VIBE in a real chat: adds the bubble and keeps its status honest. */
  send: (chatId: string, username: string, pattern: VibePattern) => Promise<void>;
  refresh: () => Promise<void>;
};

const VibeCtx = createContext<Ctx | null>(null);
export const useVibes = () => useContext(VibeCtx);

type ListAnswer = {
  incoming: { id: string; from: string; pattern: string; at: number }[];
  outgoing: { id: string; to: string; pattern: string; at: number; status: 'sent' | 'delivered' }[];
};
type SettingsAnswer = { policy: VibeAudience; cooldown_s: number; people: { username: string; picked: boolean; they_allow: boolean }[] };

export function VibeProvider({ children }: { children: React.ReactNode }) {
  const { status, call } = useSession();
  const state = useRawAppState();
  const a = useActions();
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; });
  const signedIn = status === 'signedIn';

  const [ready, setReady] = useState(false);
  const [policy, setPolicyState] = useState<VibeAudience>('friends');
  const [cooldownS, setCooldownState] = useState(60);
  const [people, setPeople] = useState<Record<string, VibePerson>>({});
  const [muted, setMutedState] = useState<string[]>([]);
  const [permission, setPermission] = useState<Permission>('undetermined');
  const [pushOn, setPushOn] = useState(false);
  const [delivering, setDelivering] = useState<boolean | null>(null);

  const applySettings = useCallback((s: SettingsAnswer) => {
    setPolicyState(s.policy);
    setCooldownState(s.cooldown_s);
    setPeople(Object.fromEntries(s.people.map((p) => [p.username, { picked: p.picked, theyAllow: p.they_allow }])));
    setReady(true);
  }, []);

  /** Add a VIBE someone sent me to their chat (once), unless that chat is locked away. */
  const showIncoming = useCallback((v: { id: string; from: string; pattern: VibePattern; at: number }) => {
    const chatId = peerId(v.from);
    const s = stateRef.current;
    if (s.lock.lockedIds[chatId] && !s.chats[chatId]) return;
    if (!s.contacts[chatId]) return; // only connections can send VIBEs
    a.ensurePeerChat(v.from);
    a.addMessage(chatId, {
      id: `vibe_${v.id}`, chatId, from: chatId, sentAt: v.at, ttlMs: s.chats[chatId]?.ttlMs ?? 86_400_000,
      kind: 'vibe', pattern: v.pattern, vibeStatus: 'received', vibeId: v.id,
    }, true);
  }, [a]);

  const refresh = useCallback(async () => {
    if (!signedIn) return;
    const [s, l] = await Promise.all([
      call<SettingsAnswer>('GET', '/v1/vibes/settings'),
      call<ListAnswer>('GET', '/v1/vibes'),
    ]);
    applySettings(s);
    for (const v of l.incoming) if (isVibePattern(v.pattern)) showIncoming({ ...v, pattern: v.pattern });
    a.vibesDelivered(l.outgoing.filter((o) => o.status === 'delivered').map((o) => o.id));
  }, [signedIn, call, applySettings, showIncoming, a]);

  // Load on sign-in and whenever SKY comes back to the front.
  useEffect(() => {
    if (!signedIn) return;
    const load = () => { refresh().catch(() => {}); };
    const first = setTimeout(load, 0);
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') load(); });
    return () => { clearTimeout(first); sub.remove(); };
  }, [signedIn, refresh]);

  // While one of my VIBEs is waiting for "delivered", check now and then (in front only).
  const waiting = useMemo(() => Object.values(state.messages).some((l) => l.some((m) => m.kind === 'vibe' && m.vibeStatus === 'sent' && Date.now() - m.sentAt < 10 * 60_000)), [state.messages]);
  useEffect(() => {
    if (!signedIn || !waiting) return;
    const t = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      call<ListAnswer>('GET', '/v1/vibes')
        .then((l) => a.vibesDelivered(l.outgoing.filter((o) => o.status === 'delivered').map((o) => o.id)))
        .catch(() => {});
    }, 10_000);
    return () => clearInterval(t);
  }, [signedIn, waiting, call, a]);

  // VIBEs arriving while SKY is open (socket or push): bubble, and the buzz.
  useEffect(() => onVibe((v) => {
    showIncoming(v);
    if (!signedIn) return;
    // Opening the list tells the server it reached this phone ("delivered").
    call<ListAnswer>('GET', '/v1/vibes').catch(() => {});
    if (muted.includes(v.from)) return;
    void notifyVibe({ id: v.id, from: v.from, p: v.pattern, at: v.at });
    // iPhone, SKY open: a richer haptic than the notification's (Android's channel plays the pattern).
    if (Platform.OS === 'ios' && AppState.currentState === 'active') previewPattern(VIBE_TIMINGS[v.pattern]);
  }), [showIncoming, signedIn, call, muted]);

  // Push: what's on for this device, and the notification-tap routing.
  useEffect(() => {
    getSecure(KEYS.pushOn).then((v) => setPushOn(v === '1')).catch(() => {});
    notificationPermission().then(setPermission).catch(() => {});
    getSecure(KEYS.pushNames).then((v) => {
      try { const m = (JSON.parse(v ?? 'null') as { m?: unknown } | null)?.m; if (Array.isArray(m)) setMutedState(m.filter((x): x is string => typeof x === 'string')); } catch { /* none */ }
    }).catch(() => {});
    return startPush((to) => {
      if (to.kind === 'vibe' && stateRef.current.chats[peerId(to.from)]) router.push(`/chat/${peerId(to.from)}`);
      else router.push('/');
    });
  }, []);

  const register = useCallback(async () => {
    const t = await deviceToken();
    const r = await call<{ ok: boolean; delivering: boolean }>('PUT', '/v1/devices/me/push', {
      platform: t.platform, token: t.token, key: b64url(await pushKey()),
    });
    setDelivering(r.delivering);
    return r.delivering;
  }, [call]);

  // Tokens can change (reinstall, restore): register again when they do, and at sign-in.
  useEffect(() => {
    if (!signedIn || !pushOn) return;
    const again = () => { register().catch(() => {}); };
    const first = setTimeout(again, 0);
    const sub = Platform.OS === 'web' ? null : Notifications.addPushTokenListener(again);
    return () => { clearTimeout(first); sub?.remove(); };
  }, [signedIn, pushOn, register]);

  const enablePush = useCallback(async (): Promise<EnableResult> => {
    let p = await notificationPermission();
    if (p === 'blocked') { setPermission(p); return { ok: false, reason: 'blocked' }; }
    if (p !== 'granted') {
      const ok = await askNotificationPermission();
      p = ok ? 'granted' : await notificationPermission();
      setPermission(p);
      if (!ok) return { ok: false, reason: p === 'blocked' ? 'blocked' : 'denied' };
    }
    await ensureChannels();
    try {
      const d = await register();
      await setSecure(KEYS.pushOn, '1');
      setPushOn(true);
      return { ok: true, delivering: d };
    } catch (e) {
      return { ok: false, reason: e instanceof ApiError ? 'offline' : 'unavailable' };
    }
  }, [register]);

  const disablePush = useCallback(async () => {
    await call('DELETE', '/v1/devices/me/push').catch(() => {});
    await deleteSecure(KEYS.pushOn);
    setPushOn(false);
    setDelivering(null);
  }, [call]);

  const setPolicy = useCallback(async (p: VibeAudience) => {
    const before = policy;
    setPolicyState(p);
    try { applySettings(await call<SettingsAnswer>('PUT', '/v1/vibes/settings', { policy: p })); } catch (e) { setPolicyState(before); throw e; }
  }, [policy, call, applySettings]);

  const setCooldown = useCallback(async (s: number) => {
    const before = cooldownS;
    setCooldownState(s);
    try { applySettings(await call<SettingsAnswer>('PUT', '/v1/vibes/settings', { cooldown_s: s })); } catch (e) { setCooldownState(before); throw e; }
  }, [cooldownS, call, applySettings]);

  const setPicked = useCallback(async (username: string, allow: boolean) => {
    setPeople((m) => ({ ...m, [username]: { theyAllow: m[username]?.theyAllow ?? false, picked: allow } }));
    try {
      await call('PUT', `/v1/vibes/grants/${encodeURIComponent(username)}`, { allow });
    } catch (e) {
      setPeople((m) => ({ ...m, [username]: { theyAllow: m[username]?.theyAllow ?? false, picked: !allow } }));
      throw e;
    }
  }, [call]);

  const setMuted = useCallback((username: string, on: boolean) => {
    setMutedState((m) => (on ? [...new Set([...m, username])] : m.filter((x) => x !== username)));
  }, []);

  // What the push handler may show: names as saved in SKY, never for locked chats.
  useEffect(() => {
    const n: Record<string, string> = {};
    for (const u of Object.keys(people)) {
      const id = peerId(u);
      const c = state.contacts[id];
      n[u] = state.lock.lockedIds[id] ? 'Someone' : (c?.alias ?? c?.displayName ?? `@${u}`);
    }
    const t = setTimeout(() => { savePushNames({ n, m: muted }).catch(() => {}); }, 300);
    return () => clearTimeout(t);
  }, [people, muted, state.contacts, state.lock.lockedIds]);

  const send = useCallback(async (chatId: string, username: string, pattern: VibePattern) => {
    const id = localId('v');
    const chat = stateRef.current.chats[chatId];
    a.addMessage(chatId, { id, chatId, from: 'me', sentAt: Date.now(), ttlMs: chat?.ttlMs ?? 86_400_000, kind: 'vibe', pattern, vibeStatus: 'sending' }, false);
    try {
      const r = await call<{ id: string; status: 'sent' }>('POST', '/v1/vibes', { to: username, pattern });
      a.patchVibe(chatId, id, { vibeStatus: 'sent', vibeId: r.id });
    } catch (e) {
      const note = !(e instanceof ApiError) || e.offline ? 'Not sent: you’re offline.'
        : e.status === 429 ? `Not sent: cooldown. Try again in ${e.retryAfter ?? 60} s.`
        : e.status === 403 ? 'Not sent: VIBEs aren’t on between you two.'
        : 'Not sent.';
      a.patchVibe(chatId, id, { vibeStatus: 'failed', note });
      throw e;
    }
  }, [a, call]);

  const value = useMemo<Ctx>(() => ({
    ready: ready && signedIn, policy, cooldownS, people, muted, push: { permission, on: pushOn, delivering },
    setPolicy, setCooldown, setPicked, setMuted, enablePush, disablePush, send, refresh,
  }), [ready, signedIn, policy, cooldownS, people, muted, permission, pushOn, delivering, setPolicy, setCooldown, setPicked, setMuted, enablePush, disablePush, send, refresh]);

  return <VibeCtx.Provider value={value}>{children}</VibeCtx.Provider>;
}
