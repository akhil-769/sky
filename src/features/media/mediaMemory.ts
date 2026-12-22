/**
 * Decrypted photos live only here, in memory, as data URIs: never written to a
 * file. Only unlimited photos are kept (a few, for smooth scrolling); view-limited
 * ones exist only while their viewer is open. Cleared on sign-out.
 */
import { b64url } from '@/lib/b64';

const MAX = 24;
const cache = new Map<string, string>();

export const toDataUri = (jpeg: Uint8Array) => {
  const s = b64url(jpeg).replace(/-/g, '+').replace(/_/g, '/');
  return `data:image/jpeg;base64,${s}${'='.repeat((4 - (s.length % 4)) % 4)}`;
};

export function remember(id: string, uri: string) {
  cache.delete(id);
  cache.set(id, uri);
  while (cache.size > MAX) cache.delete(cache.keys().next().value!);
}

export const recall = (id: string) => cache.get(id);
export const forget = (id: string) => { cache.delete(id); };
export const forgetAll = () => cache.clear();
