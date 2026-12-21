/** UTF-8 without relying on TextEncoder/TextDecoder (missing on some Hermes builds). */
import { utf8ToBytes } from '@noble/hashes/utils.js';

export const strToU8 = (s: string): Uint8Array => utf8ToBytes(s);

export function strFromU8(b: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8', { fatal: true }).decode(b);
  // Fallback: decode via percent-encoding; throws on invalid UTF-8.
  let s = '';
  for (const x of b) s += '%' + x.toString(16).padStart(2, '0');
  return decodeURIComponent(s);
}
