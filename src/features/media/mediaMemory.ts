/**
 * Decrypted photos live only here, in memory, as data URIs: never written to a
 * file. Only unlimited photos are kept (a few, for smooth scrolling); view-limited
 * ones exist only while their viewer is open. Cleared on sign-out.
 */
import { b64url } from '@/lib/b64';

const MAX = 24;
const cache = new Map<string, string>();

export const toDataUri = (bytes: Uint8Array, mime: 'image/jpeg' | 'image/gif' | 'image/webp' = 'image/jpeg') => {
  const s = b64url(bytes).replace(/-/g, '+').replace(/_/g, '/');
  return `data:${mime};base64,${s}${'='.repeat((4 - (s.length % 4)) % 4)}`;
};

export function remember(id: string, uri: string) {
  cache.delete(id);
  cache.set(id, uri);
  while (cache.size > MAX) cache.delete(cache.keys().next().value!);
}

export const recall = (id: string) => cache.get(id);
export const forget = (id: string) => { cache.delete(id); };
export const forgetAll = () => cache.clear();
