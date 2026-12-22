/**
 * What SKY keeps on the phone between launches, and only in the SQLCipher
 * database: real (end-to-end) chats, their unexpired messages, real contacts,
 * settings and Ghost Mode choices. Demo chats, the prototype vault and lock-screen
 * flags are never saved. Expired messages are dropped on save and on load.
 */
import { pruneExpired } from '@/features/messaging/expiry';
import { AVATAR_OPTIONS } from '@/features/avatar/config';
import { isStickerId } from '@/features/stickers/stickerIds';
import type { Chat, Message } from '@/features/messaging/types';
import type { AvatarConfig } from '@/features/avatar/config';
import type { GhostPrefs } from '@/features/ghost/policy';
import type { Contact, Settings, State, StickerRef } from './types';

export const SNAPSHOT_VERSION = 1;

export type Snapshot = {
  v: typeof SNAPSHOT_VERSION;
  settings: Settings;
  ghost: GhostPrefs;
  contacts: Contact[];
  chats: Chat[];
  messages: Record<string, Message[]>;
  savedLooks: AvatarConfig[];
  stickerLib?: State['stickerLib'];
  /** Which chats are locked, and in which space. Their content is sealed elsewhere (features/lock). */
  lockedIds?: Record<string, 'real' | 'decoy'>;
};

const isReal = (c: Chat) => !!c.peer || !!c.group;
const realContact = (c: Contact) => c.id.startsWith('u_');

export function takeSnapshot(s: State, now: number): Snapshot {
  // Locked chats never go into the database in the clear: they're sealed in their space.
  const chats = Object.values(s.chats).filter((c) => isReal(c) && !s.lock.lockedIds[c.id]);
  const messages: Record<string, Message[]> = {};
  for (const c of chats) {
    // A send still in flight is saved as failed, so after a restart it can be retried.
    const kept = pruneExpired(s.messages[c.id] ?? [], now).map((m) => (m.from === 'me' && m.status === 'sending' ? { ...m, status: 'failed' as const } : m));
    if (kept.length) messages[c.id] = kept;
  }
  return {
    v: SNAPSHOT_VERSION, settings: s.settings, ghost: s.ghost,
    contacts: Object.values(s.contacts).filter(realContact), chats, messages, savedLooks: s.savedLooks, stickerLib: s.stickerLib,
    lockedIds: s.lock.lockedIds,
  };
}

/**
 * The history sent to a newly linked device of mine. Private contact pictures stay
 * on this phone (they are never synced). If it's still too big, the oldest messages
 * are left out until it fits, rather than sending nothing.
 */
export function transferSnapshot(s: State, now: number, maxBytes: number): { json: string; trimmed: boolean } | null {
  const full = takeSnapshot(s, now);
  const base: Snapshot = { ...full, contacts: full.contacts.map(({ picture: _p, ...c }) => c) };
  const size = (x: Snapshot) => utf8Length(JSON.stringify(x));
  if (size(base) <= maxBytes) return { json: JSON.stringify(base), trimmed: false };
  const times = Object.values(base.messages).flat().map((m) => m.sentAt).sort((a, b) => a - b);
  const keepFrom = (t: number): Snapshot => {
    const messages: Record<string, Message[]> = {};
    for (const [id, list] of Object.entries(base.messages)) {
      const kept = list.filter((m) => m.sentAt >= t);
      if (kept.length) messages[id] = kept;
    }
    return { ...base, messages };
  };
  // Binary search for the earliest cut-off that fits.
  let lo = 0, hi = times.length; // keep times[i..]; hi = keep nothing
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (size(keepFrom(times[mid]!)) <= maxBytes) hi = mid; else lo = mid + 1;
  }
  const out = lo < times.length ? keepFrom(times[lo]!) : { ...base, messages: {} };
  return size(out) <= maxBytes ? { json: JSON.stringify(out), trimmed: true } : null;
}

function utf8Length(str: string): number {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/** Parse what the database held; anything unexpected is ignored rather than trusted. */
export function parseSnapshot(json: string): Snapshot | null {
  try {
    const o = JSON.parse(json) as Partial<Snapshot>;
    if (o?.v !== SNAPSHOT_VERSION || !Array.isArray(o.chats) || !Array.isArray(o.contacts) || typeof o.messages !== 'object' || !o.messages) return null;
    return o as Snapshot;
  } catch {
    return null;
  }
}

/**
 * Bring a snapshot into the running state. What arrived since launch wins over
 * the saved copy (same message id), and nothing expired comes back.
 */
export function mergeSnapshot(s: State, snap: Snapshot, now: number): State {
  const contacts = { ...s.contacts };
  for (const c of snap.contacts) if (realContact(c) && !contacts[c.id]) contacts[c.id] = c;
  const chats = { ...s.chats };
  for (const c of snap.chats) if (isReal(c)) chats[c.id] = { ...c, ...(s.chats[c.id] ?? {}) };
  const messages = { ...s.messages };
  for (const [chatId, saved] of Object.entries(snap.messages)) {
    if (!(chats[chatId] && isReal(chats[chatId])) || !Array.isArray(saved)) continue;
    const live = messages[chatId] ?? [];
    const ids = new Set(live.map((m) => m.id));
    const merged = [...saved.filter((m) => !ids.has(m.id)), ...live].sort((a, b) => a.sentAt - b.sentAt);
    messages[chatId] = pruneExpired(merged, now);
  }
  const lockedIds: Record<string, 'real' | 'decoy'> = { ...s.lock.lockedIds };
  for (const [id, sp] of Object.entries(snap.lockedIds ?? {})) if (sp === 'real' || sp === 'decoy') { lockedIds[id] = sp; if (!s.lock.open) { delete chats[id]; delete messages[id]; } }
  return { ...s, settings: { ...s.settings, ...snap.settings }, ghost: snap.ghost ?? s.ghost, contacts, chats, messages, savedLooks: snap.savedLooks ?? s.savedLooks, stickerLib: cleanLib(snap.stickerLib) ?? s.stickerLib, lock: { ...s.lock, lockedIds } };
}

const MAX_LIB = 12;
function cleanLib(l: unknown): State['stickerLib'] | null {
  if (!l || typeof l !== 'object') return null;
  const o = l as Record<string, unknown>;
  const refs = (x: unknown): StickerRef[] => (Array.isArray(x) ? x : []).filter((r): r is StickerRef =>
    !!r && typeof r === 'object' && ((r.kind === 'sticker' && isStickerId(r.id))
      || (r.kind === 'self' && (AVATAR_OPTIONS.expression as readonly string[]).includes(r.expression)))).slice(0, MAX_LIB);
  return { recent: refs(o.recent), favs: refs(o.favs) };
}
