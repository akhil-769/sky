/**
 * What a SKY push carries, once opened on the phone (pure; no native code).
 *
 * The server encrypts every payload with a key this device made (`nonce || secretbox`,
 * base64url), so Google and Apple only see ciphertext. Anything that doesn't open, or
 * doesn't match exactly, is ignored.
 */
import nacl from 'tweetnacl';
import { fromB64url } from '@/lib/b64';
import { strFromU8 } from '@/features/messaging/utf8';

export const VIBE_PATTERNS = ['single', 'double', 'triple', 'heartbeat', 'long'] as const;
export type VibePattern = (typeof VIBE_PATTERNS)[number];

/**
 * Android vibration timings, milliseconds: [wait, buzz, wait, buzz, …]. Each pattern
 * gets its own notification channel, made once, so the person can change or mute any
 * of them in the system settings, and Do Not Disturb applies as for any app.
 */
export const VIBE_TIMINGS: Record<VibePattern, number[]> = {
  single: [0, 220],
  double: [0, 160, 120, 160],
  triple: [0, 130, 100, 130, 100, 130],
  heartbeat: [0, 110, 90, 230, 650, 110, 90, 230],
  long: [0, 900],
};

export const VIBE_LABELS: Record<VibePattern, string> = {
  single: 'Single', double: 'Double', triple: 'Triple', heartbeat: 'Heartbeat', long: 'Long',
};

export const isVibePattern = (x: unknown): x is VibePattern => typeof x === 'string' && (VIBE_PATTERNS as readonly string[]).includes(x);

export type PushPayload =
  | { t: 'msg' }
  | { t: 'vibe'; id: string; from: string; p: VibePattern; ack: string; at: number }
  | { t: 'autodel'; on: string };

/** Same shape the wire protocol accepts for a username (the server is stricter). */
const USERNAME = /^[a-z0-9._]{3,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACK = /^[A-Za-z0-9_-]{43}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parsePayload(x: unknown): PushPayload | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(',');
  if (o.t === 'msg') return keys === 't' ? { t: 'msg' } : null;
  if (o.t === 'autodel') {
    return keys === 'on,t' && typeof o.on === 'string' && DATE.test(o.on) && !Number.isNaN(Date.parse(`${o.on}T00:00:00Z`))
      ? { t: 'autodel', on: o.on } : null;
  }
  if (o.t === 'vibe' && keys === 'ack,at,from,id,p,t'
    && typeof o.id === 'string' && UUID.test(o.id)
    && typeof o.from === 'string' && USERNAME.test(o.from)
    && isVibePattern(o.p)
    && typeof o.ack === 'string' && ACK.test(o.ack)
    && typeof o.at === 'number' && Number.isSafeInteger(o.at) && o.at > 0) {
    return { t: 'vibe', id: o.id, from: o.from, p: o.p, ack: o.ack, at: o.at };
  }
  return null;
}

/** Open `c` (from the push) with this device's push key. */
export function openPayload(key: Uint8Array, c: unknown): PushPayload | null {
  if (typeof c !== 'string' || c.length > 4096 || key.length !== 32) return null;
  let raw: Uint8Array;
  try { raw = fromB64url(c); } catch { return null; }
  if (raw.length < 24 + 16) return null;
  const pt = nacl.secretbox.open(raw.subarray(24), raw.subarray(0, 24), key);
  if (!pt) return null;
  try { return parsePayload(JSON.parse(strFromU8(pt))); } catch { return null; }
}

/** A VIBE older than this is shown as missed, without vibrating. */
export const VIBE_FRESH_MS = 2 * 60_000;

/** What the phone shows. Never more than the sender's name (as you saved it) and the pattern. */
export function vibeNotice(p: Extract<PushPayload, { t: 'vibe' }>, name: string | null, now: number) {
  const who = name ?? `@${p.from}`;
  const fresh = now - p.at < VIBE_FRESH_MS;
  return {
    fresh,
    title: fresh ? 'VIBE' : 'Missed VIBE',
    body: `${who} · ${VIBE_LABELS[p.p]}`,
    channel: fresh ? `vibe-${p.p}` : 'vibe-missed',
  };
}

/**
 * What the auto-delete reminder says (Phase 12). `on` is the server's YYYY-MM-DD: the
 * last day that still counts. The account is deleted once that day has passed (UTC).
 */
export function autoDeleteNotice(on: string, now = Date.now()): { title: string; body: string } {
  const d = new Date(now);
  const days = Math.max(0, Math.round((Date.parse(`${on}T00:00:00Z`) - Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())) / 86_400_000));
  const left = days === 0 ? 'today is the last day' : days === 1 ? '1 day left' : `${days} days left`;
  return {
    title: 'Open SKY to keep your account',
    body: `You turned on auto-delete and haven’t used SKY for a while. Open it by ${on} (${left}) or your account and everything in it will be deleted.`,
  };
}
