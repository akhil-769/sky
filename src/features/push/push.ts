/**
 * Push notifications on the phone (Phase 8): permission, token, channels, and the
 * handler that opens each push and decides what to show.
 *
 * - Nothing is asked at install: notifications are requested only from the
 *   Notifications screen, after SKY's own explanation.
 * - Android: every push is data-only and encrypted. This handler (a background task
 *   that also runs when SKY is closed, but not after a force-stop) opens it and shows
 *   the notification on the right channel, so the system applies that channel's
 *   vibration, Do Not Disturb and silent mode. One channel per VIBE pattern.
 * - iOS: Apple shows a generic "New VIBE" / "New message" alert with the default
 *   sound; iOS decides whether it vibrates. No custom patterns, no sender name there.
 *   Opening SKY fetches who sent it.
 * - Never shown: message text, or anything about a locked chat (its sender appears as
 *   "Someone").
 */
import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { b64url, fromB64url } from '@/lib/b64';
import { secureRandomBytes } from '@/lib/random';
import { API_BASE } from '@/net/api';
import { KEYS, getSecure, setSecure } from '@/storage/secure';
import { applySetting, loadSetting } from '@/features/network/networkProtection';
import { autoDeleteNotice, openPayload, vibeNotice, VIBE_LABELS, VIBE_PATTERNS, VIBE_TIMINGS, type PushPayload, type VibePattern } from './pushPayload';
import { emitVibe } from './vibeBus';

export const PUSH_TASK = 'sky-push';
const native = Platform.OS === 'android' || Platform.OS === 'ios';

// ---------------------------------------------------------------- key and names

/** This device's push-payload key, made once on the phone. */
export async function pushKey(): Promise<Uint8Array> {
  const have = await getSecure(KEYS.pushKey);
  if (have) {
    try { const k = fromB64url(have); if (k.length === 32) return k; } catch { /* remake */ }
  }
  const k = secureRandomBytes(32);
  await setSecure(KEYS.pushKey, b64url(k));
  return k;
}

/** Names for VIBE notifications (as saved in SKY) and muted senders. */
export type PushNames = { n: Record<string, string>; m: string[] };
const NAMES_MAX = 1800; // keystore items stay small

export async function savePushNames(names: PushNames) {
  const n: Record<string, string> = {};
  let size = 20 + JSON.stringify(names.m).length;
  for (const [u, name] of Object.entries(names.n)) {
    const add = u.length + Math.min(name.length, 32) + 8;
    if (size + add > NAMES_MAX) break;
    n[u] = name.slice(0, 32);
    size += add;
  }
  await setSecure(KEYS.pushNames, JSON.stringify({ n, m: names.m.slice(0, 100) }));
}

async function readNames(): Promise<PushNames> {
  try {
    const v = JSON.parse((await getSecure(KEYS.pushNames)) ?? 'null') as PushNames | null;
    if (v && typeof v.n === 'object' && Array.isArray(v.m)) return v;
  } catch { /* none */ }
  return { n: {}, m: [] };
}

// ---------------------------------------------------------------- permission and token

export type Permission = 'granted' | 'undetermined' | 'denied' | 'blocked';

export async function notificationPermission(): Promise<Permission> {
  if (!native) return 'blocked';
  const p = await Notifications.getPermissionsAsync();
  if (p.granted) return 'granted';
  if (p.status === 'undetermined') return 'undetermined';
  return p.canAskAgain ? 'denied' : 'blocked';
}

/** The system prompt. Call only from SKY's explanation, after the person tapped. */
export async function askNotificationPermission(): Promise<boolean> {
  if (!native) return false;
  await ensureChannels(); // Android 13+ asks only once a channel exists
  const p = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } });
  return p.granted;
}

/** FCM or APNs token. Throws `push_unavailable` if this build has no push set up. */
export async function deviceToken(): Promise<{ platform: 'fcm' | 'apns'; token: string }> {
  if (!native) throw new Error('push_unavailable');
  try {
    const t = await Notifications.getDevicePushTokenAsync();
    if (typeof t.data !== 'string' || !t.data) throw new Error('push_unavailable');
    return { platform: Platform.OS === 'ios' ? 'apns' : 'fcm', token: t.data };
  } catch {
    throw new Error('push_unavailable');
  }
}

// ---------------------------------------------------------------- channels

/** Made once; afterwards the person controls them in the system settings. */
export async function ensureChannels() {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('messages', {
    name: 'Messages',
    description: 'A new message is waiting. Never shows who or what.',
    importance: AndroidImportance.DEFAULT,
    lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
    showBadge: false,
  });
  for (const p of VIBE_PATTERNS) {
    await Notifications.setNotificationChannelAsync(`vibe-${p}`, {
      name: `VIBE · ${VIBE_LABELS[p]}`,
      description: `Remote VIBEs with the ${VIBE_LABELS[p].toLowerCase()} pattern`,
      importance: AndroidImportance.HIGH,
      enableVibrate: true,
      vibrationPattern: VIBE_TIMINGS[p],
      sound: null, // a VIBE is felt, not heard
      bypassDnd: false,
      lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
      showBadge: false,
    });
  }
  await Notifications.setNotificationChannelAsync('vibe-missed', {
    name: 'Missed VIBEs',
    description: 'VIBEs that arrived late. Silent.',
    importance: AndroidImportance.LOW,
    enableVibrate: false,
    sound: null,
    showBadge: false,
  });
}

// ---------------------------------------------------------------- handling a push

const foreground = () => AppState.currentState === 'active';

/** Confirm delivery, through Network Protection if it's on. Best effort. */
async function ack(token: string) {
  try {
    const net = await loadSetting();
    if (net.mode !== 'off' && !applySetting(net)) return; // never go around the proxy
    await fetch(`${API_BASE}/v1/vibes/ack`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ack: token }),
    });
  } catch { /* the sender just keeps seeing "Sent" */ }
}

export async function handlePayload(p: PushPayload, now = Date.now()) {
  if (p.t === 'msg') {
    if (foreground()) return; // the open app already has it over its socket
    await Notifications.scheduleNotificationAsync({
      identifier: 'sky-msg', // one at a time: replaces the last
      content: { title: 'SKY', body: 'New message', data: { kind: 'msg' } },
      trigger: Platform.OS === 'android' ? { channelId: 'messages' } : null,
    });
    return;
  }
  if (p.t === 'autodel') {
    if (foreground()) return; // opening SKY already counted as use
    const n = autoDeleteNotice(p.on, now);
    await Notifications.scheduleNotificationAsync({
      identifier: 'sky-autodel',
      content: { title: n.title, body: n.body, data: { kind: 'autodel' } },
      trigger: Platform.OS === 'android' ? { channelId: 'messages' } : null,
    });
    return;
  }
  emitVibe({ id: p.id, from: p.from, pattern: p.p, at: p.at }); // the chat bubble, if SKY is open
  void ack(p.ack);
  await notifyVibe(p, now);
}

const notified = new Set<string>();

/**
 * Show (and so, on Android, vibrate) a VIBE once, however it arrived: push or socket.
 * Muted senders are delivered silently; the sender can't tell.
 */
export async function notifyVibe(v: { id: string; from: string; p: VibePattern; at: number }, now = Date.now()) {
  if (!native || notified.has(v.id)) return;
  notified.add(v.id);
  const names = await readNames();
  if (names.m.includes(v.from)) return;
  const notice = vibeNotice({ t: 'vibe', ack: '', ...v }, names.n[v.from] ?? null, now);
  await Notifications.scheduleNotificationAsync({
    identifier: `vibe-${v.id}`,
    content: { title: notice.title, body: notice.body, data: { kind: 'vibe', from: v.from, id: v.id } },
    trigger: Platform.OS === 'android' ? { channelId: notice.channel } : null,
  }).catch(() => {});
}

/** The raw push as the notification library hands it over. */
export async function handleRaw(data: unknown) {
  if (!data || typeof data !== 'object') return;
  const d = data as Record<string, unknown>;
  const c = typeof d.c === 'string' ? d.c : typeof (d.data as Record<string, unknown> | undefined)?.c === 'string' ? (d.data as Record<string, string>).c : null;
  if (!c) return;
  const p = openPayload(await pushKey(), c);
  if (p) await handlePayload(p);
}

if (native) {
  try {
    TaskManager.defineTask<Notifications.NotificationTaskPayload>(PUSH_TASK, async ({ data }) => {
      if (data && !('actionIdentifier' in data)) await handleRaw(data.data).catch(() => {});
      return Notifications.BackgroundNotificationTaskResult.NoData;
    });
  } catch { /* not available in this runtime */ }
}

/**
 * Start handling (call once at launch). Pushes the library would show itself (raw
 * remote ones) are hidden: SKY shows its own, decrypted ones.
 */
export function startPush(onOpen: (to: { kind: 'vibe'; from: string } | { kind: 'msg' }) => void) {
  if (!native) return () => {};
  Notifications.setNotificationHandler({
    handleNotification: async (n) => {
      const kind = (n.request.content.data as { kind?: string } | undefined)?.kind;
      const show = kind === 'vibe';
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
    },
  });
  Notifications.registerTaskAsync(PUSH_TASK).catch(() => {});
  const route = (r: Notifications.NotificationResponse | null | undefined) => {
    const d = r?.notification.request.content.data as { kind?: string; from?: string } | undefined;
    if (d?.kind === 'vibe' && typeof d.from === 'string') onOpen({ kind: 'vibe', from: d.from });
    else if (r) onOpen({ kind: 'msg' }); // ours or iOS's generic alert
  };
  route(Notifications.getLastNotificationResponse());
  const sub = Notifications.addNotificationResponseReceivedListener(route);
  return () => sub.remove();
}
