/**
 * Decrypted photos live only here, in memory, as data URIs: never written to a
 * file. Only unlimited photos are kept (a few, for smooth scrolling); view-limited
 * ones exist only while their viewer is open. Cleared on sign-out.
 */
import { b64url } from '@/lib/b64';

/** At most this many entries, and at most this many characters in all (about 24 MB of JPEG). */
const MAX_ITEMS = 24;
const MAX_CHARS = 32_000_000;
const cache = new Map<string, string>();
let chars = 0;

export const toDataUri = (bytes: Uint8Array, mime: 'image/jpeg' | 'image/gif' | 'image/webp' = 'image/jpeg') => {
  const s = b64url(bytes).replace(/-/g, '+').replace(/_/g, '/');
  return `data:${mime};base64,${s}${'='.repeat((4 - (s.length % 4)) % 4)}`;
};

export function remember(id: string, uri: string) {
  forget(id);
  if (uri.length > MAX_CHARS) return;
  cache.set(id, uri);
  chars += uri.length;
  while (cache.size > MAX_ITEMS || chars > MAX_CHARS) forget(cache.keys().next().value!);
}

export const recall = (id: string) => cache.get(id);
export function forget(id: string) {
  const u = cache.get(id);
  if (u === undefined) return;
  chars -= u.length;
  cache.delete(id);
}
export const forgetAll = () => { cache.clear(); chars = 0; };

/** Drop what belongs to messages that are gone (expired, deleted by either side, chat removed). */
export function keepOnly(live: ReadonlySet<string>) {
  for (const id of [...cache.keys()]) if (!live.has(id)) forget(id);
}

/** For tests. */
export const memoryUse = () => ({ items: cache.size, chars });
