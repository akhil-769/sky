/**
 * Alias Mode and per-chat personalisation, synced only to my own devices.
 * These travel inside `sync` envelopes (end to end, to my own account), never to
 * the person they're about. Everything is validated against known values on
 * arrival: a sync can't inject anything the app doesn't already offer.
 */
import type { Chat } from './types';
import { CHAT_FONTS, PERSONALITIES, WALLPAPERS, type ChatFontId, type WallpaperId } from '@/ui/theme/themes';

export type ChatStyle = Pick<Chat, 'personality' | 'font' | 'wallpaper' | 'textSize' | 'effect' | 'mineColor'>;
/** `duo`: whether I allow duo stickers with this person (my side of the consent). */
export type Prefs = { alias?: string | null; style?: Partial<ChatStyle>; muted?: boolean; duo?: boolean };

export const MAX_ALIAS = 24;
const HEX = /^#[0-9A-Fa-f]{6}$/;

export function cleanAlias(s: string): string {
  return s.trim().replace(/^@/, '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, MAX_ALIAS);
}

export function parseStyle(o: unknown): Partial<ChatStyle> | null {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const x = o as Record<string, unknown>;
  const out: Partial<ChatStyle> = {};
  for (const k of Object.keys(x)) {
    const v = x[k];
    switch (k) {
      case 'personality': if (typeof v !== 'string' || !PERSONALITIES.some((p) => p.id === v)) return null; out.personality = v; break;
      case 'font': if (typeof v !== 'string' || !Object.prototype.hasOwnProperty.call(CHAT_FONTS, v)) return null; out.font = v as ChatFontId; break;
      case 'wallpaper': if (v !== 'default' && !WALLPAPERS.some((w) => w.id === v)) return null; out.wallpaper = v as WallpaperId | 'default'; break;
      case 'textSize': if (v !== 0 && v !== 1 && v !== 2 && v !== 3) return null; out.textSize = v; break;
      case 'effect': if (v !== 'none' && v !== 'pop' && v !== 'bounce') return null; out.effect = v; break;
      case 'mineColor': if (v !== null && (typeof v !== 'string' || !HEX.test(v))) return null; out.mineColor = (v ?? undefined) as string | undefined; break;
      default: return null; // unknown keys: refuse the whole thing
    }
  }
  return out;
}

export function parsePrefs(o: Record<string, unknown>): Prefs | null {
  const p: Prefs = {};
  if ('alias' in o) {
    if (o.alias === null) p.alias = null;
    else if (typeof o.alias === 'string' && o.alias.length <= 64) p.alias = cleanAlias(o.alias) || null;
    else return null;
  }
  if ('style' in o) { const s = parseStyle(o.style); if (!s) return null; p.style = s; }
  if ('muted' in o) { if (typeof o.muted !== 'boolean') return null; p.muted = o.muted; }
  if ('duo' in o) { if (typeof o.duo !== 'boolean') return null; p.duo = o.duo; }
  return Object.keys(p).length ? p : null;
}

/**
 * Duo stickers need mutual consent (§33). Sending needs both sides on; receiving needs
 * my side on (the sender's claim isn't trusted), so a sticker sent without my consent
 * is dropped on my phone.
 */
export const duoCanSend = (c?: { duo?: { mine: boolean; theirs: boolean } }) => !!(c?.duo?.mine && c.duo.theirs);
export const duoCanReceive = (c?: { duo?: { mine: boolean; theirs: boolean } }) => !!c?.duo?.mine;
