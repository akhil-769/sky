/**
 * What travels inside an encrypted envelope. The server never sees any of this.
 * Everything decoded here came from another person's device, so it is validated
 * field by field, and anything unexpected is dropped rather than half-applied.
 */
import { parsePrefs, type Prefs } from './prefs';
import { parseHead, type KtHead } from '@/features/kt/transparency';
import { AVATAR_OPTIONS } from '@/features/avatar/config';
import { strFromU8, strToU8 } from './utf8';
import { FILE_MIMES, MAX_FILE_BYTES, cleanFileName } from '@/features/media/fileTypes';
import { POLL_MAX, POLL_MIN, POLL_OPTION_ID, POLL_OPTION_MAX, POLL_QUESTION_MAX, isEmoji } from './reactions';
import { MAX_VIDEO_BYTES } from '@/features/media/mp4';

/** Longest video SKY sends (10 minutes). */
export const MAX_VIDEO_MS = 10 * 60_000;

export const MAX_TEXT = 4000;
const ID = /^[A-Za-z0-9_-]{16,32}$/;
const ENVELOPE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACCESS_KEY = /^[A-Za-z0-9_-]{22}$/; // 16 bytes, base64url
const USERNAME = /^[a-z0-9._]{3,32}$/;

export type WireBody =
  | { kind: 'text'; text: string }
  | { kind: 'sticker'; stickerId: string }
  | { kind: 'avatarSticker'; expression: string; caption: string }
  /** Both our SKY Selves. Only between two people who both allowed duo stickers. */
  | { kind: 'duo'; mine: string; yours: string; caption: string }
  /** `views`: 1 = listen once (counted by the server). */
  | { kind: 'voice'; blob: string; key: string; ms: number; views?: 1 }
  /** `views`: how many times it can be opened (counted by the server); none = until it expires. */
  | { kind: 'image'; blob: string; key: string; w: number; h: number; views?: ViewLimit }
  /** A GIF from the provider, re-sent as an encrypted attachment (the relay can't tell). */
  | { kind: 'gif'; blob: string; key: string; w: number; h: number; mime: 'image/gif' | 'image/webp' }
  /** A document (PDF, text, Office/OpenDocument). `views`: 1 = open once (counted by the server). */
  | { kind: 'file'; blob: string; key: string; name: string; mime: string; size: number; views?: 1 }
  /** An MP4 cleaned of metadata (ADR-034). ms: length; size: bytes. */
  | { kind: 'video'; blob: string; key: string; w: number; h: number; ms: number; size: number; views?: 1 }
  /** A poll. Votes travel separately (`vote`), so nobody can change the question later. */
  | { kind: 'poll'; question: string; options: { id: string; label: string }[]; multi?: true };

export type ViewLimit = 1 | 2 | 3 | 5;
/** A one-off animation played when the message arrives. */
export type Effect = 'confetti' | 'hearts';
export const EFFECTS: Effect[] = ['confetti', 'hearts'];
const isExpression = (x: unknown): x is string => typeof x === 'string' && (AVATAR_OPTIONS.expression as readonly string[]).includes(x);
export const VIEW_LIMITS: ViewLimit[] = [1, 2, 3, 5];

export type Wire =
  | { v: 1; t: 'msg'; id: string; body: WireBody; replyTo?: string; fx?: Effect }
  /** "I allow / no longer allow duo stickers with you." */
  | { v: 1; t: 'duo'; on: boolean }
  /** One reaction per person: `on` replaces my earlier reaction to that message. */
  | { v: 1; t: 'react'; id: string; emoji: string; on: boolean }
  /** My whole vote on a poll (empty = I took it back). Replaces my previous vote. */
  | { v: 1; t: 'vote'; id: string; opts: string[] }
  | { v: 1; t: 'edit'; id: string; text: string }
  | { v: 1; t: 'delete'; id: string }
  | { v: 1; t: 'timer'; ttlMs: number }
  | { v: 1; t: 'read'; ids: string[] }
  /** Groups only (inside MLS): "I'm typing", shown for a few seconds. */
  | { v: 1; t: 'typing' }
  /** My sealed-sender access key, for my connections only (ADR-018). */
  | { v: 1; t: 'ak'; k: string }
  /** End-to-end delivery receipt for message ids (sealed sends get no relay receipt). */
  | { v: 1; t: 'dlv'; ids: string[] }
  /** "I couldn't decrypt these envelopes": the sender resends them once on a fresh session. */
  | { v: 1; t: 'retry'; ids: string[] }
  /** From my own other device: a copy of what it sent to `to`. Accepted only from myself. */
  | { v: 1; t: 'sync'; to: string; w: Wire }
  /** "I took a screenshot" of the chat or of a photo (where the phone can tell). */
  | { v: 1; t: 'shot'; what: 'chat' | 'media' }
  /** Alias Mode / chat style for one person, to my own devices only (inside `sync`). */
  | ({ v: 1; t: 'prefs' } & Prefs)
  /** Groups only (inside MLS): the group's name and description, from an admin. */
  | { v: 1; t: 'gmeta'; name: string; desc?: string }
  /**
   * Groups only (inside MLS), from an admin (ADR-032): who the admins are, when people
   * were removed (the epoch after), and revoked invite links (their public keys).
   */
  | { v: 1; t: 'gstate'; admins: string[]; removed: [string, number][]; revoked: string[]; used: [string, string[]][] }
  /** My newest signed key-transparency head, to compare logs (gossip, Phase 12). */
  | { v: 1; t: 'kth'; h: KtHead };

export const GROUP_NAME_MAX = 40;
export const GROUP_DESC_MAX = 300;
export const GSTATE_ADMINS_MAX = 256;
export const GSTATE_REMOVED_MAX = 512;
export const GSTATE_REVOKED_MAX = 64;
const GUSER = /^[a-z][a-z0-9._]{2,19}$/;

export function encodeWire(w: Wire): Uint8Array {
  return strToU8(JSON.stringify(w));
}

const isStr = (x: unknown, max: number): x is string => typeof x === 'string' && x.length > 0 && x.length <= max;
const isId = (x: unknown): x is string => typeof x === 'string' && ID.test(x);

function body(b: unknown): WireBody | null {
  if (typeof b !== 'object' || b === null) return null;
  const o = b as Record<string, unknown>;
  switch (o.kind) {
    case 'text': return isStr(o.text, MAX_TEXT) ? { kind: 'text', text: o.text } : null;
    case 'sticker': return isStr(o.stickerId, 40) ? { kind: 'sticker', stickerId: o.stickerId } : null;
    case 'avatarSticker':
      return isStr(o.expression, 20) && typeof o.caption === 'string' && o.caption.length <= 40
        ? { kind: 'avatarSticker', expression: o.expression, caption: o.caption } : null;
    case 'duo':
      return isExpression(o.mine) && isExpression(o.yours) && typeof o.caption === 'string' && o.caption.length <= 40
        ? { kind: 'duo', mine: o.mine, yours: o.yours, caption: o.caption } : null;
    case 'voice':
      if (o.views !== undefined && o.views !== 1) return null;
      return isStr(o.blob, 40) && isStr(o.key, 64) && typeof o.ms === 'number' && o.ms > 0 && o.ms <= 5 * 60_000
        ? { kind: 'voice', blob: o.blob, key: o.key, ms: Math.round(o.ms), ...(o.views ? { views: 1 as const } : {}) } : null;
    case 'gif': {
      const d = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x > 0 && x <= 2048;
      return isStr(o.blob, 40) && isStr(o.key, 64) && d(o.w) && d(o.h) && (o.mime === 'image/gif' || o.mime === 'image/webp')
        ? { kind: 'gif', blob: o.blob, key: o.key, w: o.w as number, h: o.h as number, mime: o.mime } : null;
    }
    case 'image': {
      const dim = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x > 0 && x <= 8192;
      if (o.views !== undefined && !VIEW_LIMITS.includes(o.views as ViewLimit)) return null;
      return isStr(o.blob, 40) && isStr(o.key, 64) && dim(o.w) && dim(o.h)
        ? { kind: 'image', blob: o.blob, key: o.key, w: o.w as number, h: o.h as number, ...(o.views ? { views: o.views as ViewLimit } : {}) } : null;
    }
    case 'file': {
      if (o.views !== undefined && o.views !== 1) return null;
      const okName = typeof o.name === 'string' && o.name.length > 0 && o.name.length <= 80 && cleanFileName(o.name) === o.name;
      const okSize = typeof o.size === 'number' && Number.isInteger(o.size) && o.size > 0 && o.size <= MAX_FILE_BYTES;
      return isStr(o.blob, 40) && isStr(o.key, 64) && okName && okSize && typeof o.mime === 'string' && FILE_MIMES.includes(o.mime)
        ? { kind: 'file', blob: o.blob, key: o.key, name: o.name as string, mime: o.mime, size: o.size as number, ...(o.views ? { views: 1 as const } : {}) } : null;
    }
    case 'video': {
      if (o.views !== undefined && o.views !== 1) return null;
      const dim = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x > 0 && x <= 8192;
      const okMs = typeof o.ms === 'number' && Number.isInteger(o.ms) && o.ms > 0 && o.ms <= MAX_VIDEO_MS;
      const okSize = typeof o.size === 'number' && Number.isInteger(o.size) && o.size > 0 && o.size <= MAX_VIDEO_BYTES;
      return isStr(o.blob, 40) && isStr(o.key, 64) && dim(o.w) && dim(o.h) && okMs && okSize
        ? { kind: 'video', blob: o.blob, key: o.key, w: o.w as number, h: o.h as number, ms: o.ms as number, size: o.size as number, ...(o.views ? { views: 1 as const } : {}) } : null;
    }
    case 'poll': {
      if (!isStr(o.question, POLL_QUESTION_MAX) || !Array.isArray(o.options)) return null;
      if (o.multi !== undefined && o.multi !== true) return null;
      if (o.options.length < POLL_MIN || o.options.length > POLL_MAX) return null;
      const opts: { id: string; label: string }[] = [];
      for (const x of o.options as unknown[]) {
        const r = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
        if (typeof r.id !== 'string' || !POLL_OPTION_ID.test(r.id) || !isStr(r.label, POLL_OPTION_MAX)) return null;
        if (opts.some((p) => p.id === r.id)) return null;
        opts.push({ id: r.id, label: r.label });
      }
      return { kind: 'poll', question: o.question, options: opts, ...(o.multi ? { multi: true as const } : {}) };
    }
    default: return null;
  }
}

/** Parse and validate. Returns null for anything malformed or unknown. */
export function decodeWire(bytes: Uint8Array): Wire | null {
  let v: unknown;
  try { v = JSON.parse(strFromU8(bytes)); } catch { return null; }
  return parse(v, true);
}

function parse(v: unknown, outer: boolean): Wire | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (o.v !== 1) return null;
  switch (o.t) {
    case 'msg': {
      const b = body(o.body);
      if (!isId(o.id) || !b) return null;
      if (o.replyTo !== undefined && !isId(o.replyTo)) return null;
      if (o.fx !== undefined && !EFFECTS.includes(o.fx as Effect)) return null;
      return { v: 1, t: 'msg', id: o.id, body: b, ...(o.replyTo ? { replyTo: o.replyTo as string } : {}), ...(o.fx ? { fx: o.fx as Effect } : {}) };
    }
    case 'duo':
      return typeof o.on === 'boolean' ? { v: 1, t: 'duo', on: o.on } : null;
    case 'react':
      return isId(o.id) && isEmoji(o.emoji) && typeof o.on === 'boolean' ? { v: 1, t: 'react', id: o.id, emoji: o.emoji, on: o.on } : null;
    case 'vote':
      return isId(o.id) && Array.isArray(o.opts) && o.opts.length <= POLL_MAX && o.opts.every((x) => typeof x === 'string' && POLL_OPTION_ID.test(x))
        ? { v: 1, t: 'vote', id: o.id, opts: o.opts as string[] } : null;
    case 'edit':
      return isId(o.id) && isStr(o.text, MAX_TEXT) ? { v: 1, t: 'edit', id: o.id, text: o.text } : null;
    case 'delete':
      return isId(o.id) ? { v: 1, t: 'delete', id: o.id } : null;
    case 'timer':
      return typeof o.ttlMs === 'number' && o.ttlMs >= 5_000 && o.ttlMs <= 7 * 86_400_000 ? { v: 1, t: 'timer', ttlMs: Math.round(o.ttlMs) } : null;
    case 'typing':
      return { v: 1, t: 'typing' };
    case 'read':
      return Array.isArray(o.ids) && o.ids.length > 0 && o.ids.length <= 200 && o.ids.every(isId) ? { v: 1, t: 'read', ids: o.ids as string[] } : null;
    case 'ak':
      return typeof o.k === 'string' && ACCESS_KEY.test(o.k) ? { v: 1, t: 'ak', k: o.k } : null;
    case 'dlv':
      return Array.isArray(o.ids) && o.ids.length > 0 && o.ids.length <= 200 && o.ids.every(isId) ? { v: 1, t: 'dlv', ids: o.ids as string[] } : null;
    case 'retry':
      return Array.isArray(o.ids) && o.ids.length > 0 && o.ids.length <= 50 && o.ids.every((x) => typeof x === 'string' && ENVELOPE_ID.test(x))
        ? { v: 1, t: 'retry', ids: o.ids as string[] } : null;
    case 'sync': {
      // One level only, and only things a person sends in a chat.
      if (!outer || typeof o.to !== 'string' || !USERNAME.test(o.to)) return null;
      const w = parse(o.w, false);
      return w && ['msg', 'react', 'vote', 'edit', 'delete', 'timer', 'prefs'].includes(w.t) ? { v: 1, t: 'sync', to: o.to, w } : null;
    }
    case 'prefs': {
      if (outer) return null; // only ever inside a sync from myself
      const p = parsePrefs(o);
      return p ? { v: 1, t: 'prefs', ...p } : null;
    }
    case 'shot':
      return o.what === 'chat' || o.what === 'media' ? { v: 1, t: 'shot', what: o.what } : null;
    case 'kth': {
      if (!outer) return null;
      const h = parseHead(o.h);
      return h ? { v: 1, t: 'kth', h } : null;
    }
    case 'gstate': {
      if (!outer || !Array.isArray(o.admins) || !Array.isArray(o.removed) || !Array.isArray(o.revoked)) return null;
      if (o.admins.length > GSTATE_ADMINS_MAX || o.removed.length > GSTATE_REMOVED_MAX || o.revoked.length > GSTATE_REVOKED_MAX) return null;
      if (!o.admins.every((u) => typeof u === 'string' && GUSER.test(u))) return null;
      if (!o.removed.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && GUSER.test(x[0]) && Number.isSafeInteger(x[1]) && (x[1] as number) >= 0)) return null;
      if (!o.revoked.every((k) => typeof k === 'string' && /^[A-Za-z0-9_-]{43}$/.test(k))) return null;
      // Who joined with each link, as admins' phones counted them (use limits).
      const used = o.used ?? [];
      if (!Array.isArray(used) || used.length > GSTATE_REVOKED_MAX) return null;
      if (!used.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && /^[A-Za-z0-9_-]{43}$/.test(x[0])
        && Array.isArray(x[1]) && x[1].length <= 1000 && x[1].every((u: unknown) => typeof u === 'string' && GUSER.test(u)))) return null;
      return { v: 1, t: 'gstate', admins: [...new Set(o.admins as string[])], removed: o.removed as [string, number][], revoked: [...new Set(o.revoked as string[])], used: used as [string, string[]][] };
    }
    case 'gmeta': {
      if (!outer || !isStr(o.name, GROUP_NAME_MAX) || !o.name.trim()) return null;
      if (o.desc !== undefined && (typeof o.desc !== 'string' || o.desc.length > GROUP_DESC_MAX)) return null;
      return { v: 1, t: 'gmeta', name: o.name, ...(o.desc ? { desc: o.desc as string } : {}) };
    }
    default:
      return null;
  }
}
