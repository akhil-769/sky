/**
 * What travels inside an encrypted envelope. The server never sees any of this.
 * Everything decoded here came from another person's device, so it is validated
 * field by field, and anything unexpected is dropped rather than half-applied.
 */
import { strFromU8, strToU8 } from './utf8';

export const MAX_TEXT = 4000;
const ID = /^[A-Za-z0-9_-]{16,32}$/;
const EMOJI_MAX = 16;

export type WireBody =
  | { kind: 'text'; text: string }
  | { kind: 'sticker'; stickerId: string }
  | { kind: 'avatarSticker'; expression: string; caption: string }
  | { kind: 'voice'; blob: string; key: string; ms: number };

export type Wire =
  | { v: 1; t: 'msg'; id: string; body: WireBody; replyTo?: string }
  | { v: 1; t: 'react'; id: string; emoji: string; on: boolean }
  | { v: 1; t: 'edit'; id: string; text: string }
  | { v: 1; t: 'delete'; id: string }
  | { v: 1; t: 'timer'; ttlMs: number }
  | { v: 1; t: 'read'; ids: string[] };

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
    case 'voice':
      return isStr(o.blob, 40) && isStr(o.key, 64) && typeof o.ms === 'number' && o.ms > 0 && o.ms <= 5 * 60_000
        ? { kind: 'voice', blob: o.blob, key: o.key, ms: Math.round(o.ms) } : null;
    default: return null;
  }
}

/** Parse and validate. Returns null for anything malformed or unknown. */
export function decodeWire(bytes: Uint8Array): Wire | null {
  let o: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(strFromU8(bytes));
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    o = v as Record<string, unknown>;
  } catch {
    return null;
  }
  if (o.v !== 1) return null;
  switch (o.t) {
    case 'msg': {
      const b = body(o.body);
      if (!isId(o.id) || !b) return null;
      if (o.replyTo !== undefined && !isId(o.replyTo)) return null;
      return { v: 1, t: 'msg', id: o.id, body: b, ...(o.replyTo ? { replyTo: o.replyTo as string } : {}) };
    }
    case 'react':
      return isId(o.id) && isStr(o.emoji, EMOJI_MAX) && typeof o.on === 'boolean' ? { v: 1, t: 'react', id: o.id, emoji: o.emoji, on: o.on } : null;
    case 'edit':
      return isId(o.id) && isStr(o.text, MAX_TEXT) ? { v: 1, t: 'edit', id: o.id, text: o.text } : null;
    case 'delete':
      return isId(o.id) ? { v: 1, t: 'delete', id: o.id } : null;
    case 'timer':
      return typeof o.ttlMs === 'number' && o.ttlMs >= 5_000 && o.ttlMs <= 7 * 86_400_000 ? { v: 1, t: 'timer', ttlMs: Math.round(o.ttlMs) } : null;
    case 'read':
      return Array.isArray(o.ids) && o.ids.length > 0 && o.ids.length <= 200 && o.ids.every(isId) ? { v: 1, t: 'read', ids: o.ids as string[] } : null;
    default:
      return null;
  }
}
