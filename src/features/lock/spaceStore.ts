/**
 * Where sealed spaces live: rows in the SQLCipher database (so at rest they are
 * encrypted twice: by the database key, and by the space's own key that only the
 * PIN or biometrics can open). Web preview / tests: memory only.
 */
import { encryptedDbAvailable, openEncryptedDb } from '@/storage/encryptedDb';
import { strFromU8, strToU8 } from '@/features/messaging/utf8';
import type { Space } from './lockKeys';
import { parseSegments, type Segment, type SpaceContent } from './sealedSpace';
import type { State } from '@/state/types';

const memory = new Map<string, string>();
const segKey = (s: Space) => `space:${s}`;
const blobKey = (s: Space, id: string) => `vblob:${s}:${id}`;

async function get(k: string): Promise<string | null> {
  if (!encryptedDbAvailable()) return memory.get(k) ?? null;
  const db = await openEncryptedDb();
  const row = await db.first<{ v: Uint8Array }>('SELECT v FROM kv WHERE k = ?', [k]);
  return row ? strFromU8(new Uint8Array(row.v)) : null;
}
async function put(k: string, v: string): Promise<void> {
  if (!encryptedDbAvailable()) { memory.set(k, v); return; }
  const db = await openEncryptedDb();
  await db.run('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [k, strToU8(v)]);
}
async function del(prefixOrKey: string, prefix = false): Promise<void> {
  if (!encryptedDbAvailable()) { for (const k of [...memory.keys()]) if (prefix ? k.startsWith(prefixOrKey) : k === prefixOrKey) memory.delete(k); return; }
  const db = await openEncryptedDb();
  if (prefix) await db.run("DELETE FROM kv WHERE substr(k, 1, ?) = ?", [prefixOrKey.length, prefixOrKey]);
  else await db.run('DELETE FROM kv WHERE k = ?', [prefixOrKey]);
}

export const readSegments = async (s: Space): Promise<Segment[]> => parseSegments(await get(segKey(s)));
export const writeSegments = (s: Space, segs: Segment[]) => put(segKey(s), JSON.stringify(segs));
export async function appendSegments(s: Space, add: Segment[]) {
  await writeSegments(s, [...(await readSegments(s)), ...add]);
}

/** Vault files are sealed once, on their own, so re-sealing the space stays small. */
export const putVaultBlob = (s: Space, id: string, sealed: string) => put(blobKey(s, id), sealed);
export const getVaultBlob = (s: Space, id: string) => get(blobKey(s, id));
export const deleteVaultBlob = (s: Space, id: string) => del(blobKey(s, id));

/** Delete a space completely (turning the PIN off, or removing the decoy). */
export async function destroySpace(s: Space) {
  await del(segKey(s));
  await del(`vblob:${s}:`, true);
}

/** The part of the app state that belongs to an open space. */
export function contentOf(state: State, space: Space): Omit<SpaceContent, 'stash'> {
  const chats = Object.values(state.chats).filter((c) => state.lock.lockedIds[c.id] === space);
  const messages: SpaceContent['messages'] = {};
  for (const c of chats) messages[c.id] = state.messages[c.id] ?? [];
  return { chats, messages, vault: state.lock.open === space ? state.vault.items : [] };
}

/** For tests. */
export const _memory = memory;
