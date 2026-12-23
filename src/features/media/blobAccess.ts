/**
 * Encrypted blobs on the relay (voice notes, photos, history transfer). Opening
 * one asks the server first: it counts a view (refusing once a view limit is used
 * up) and returns a ticket valid for a minute; the bytes come only with it.
 */
import { request, requestBytes } from '@/net/api';
import { strFromU8 } from '@/features/messaging/utf8';
import type { ViewLimit } from '@/features/messaging/protocol';

/** Where an attachment lives: a 1:1 blob for one person, or a group's (any current member may open it). */
export type BlobScope = { group?: string };
const base = (s?: BlobScope) => (s?.group ? '/v1/group-blobs' : '/v1/blobs');

/** A group attachment: view limits are counted per member; removed members lose access at once. */
export async function uploadGroupBlob(token: string, group: string, ttlSec: number, sealed: Uint8Array, views?: ViewLimit): Promise<string> {
  const q = `ttl=${ttlSec}${views ? `&views=${views}` : ''}`;
  const res = await requestBytes('POST', `/v1/groups/${encodeURIComponent(group)}/blobs?${q}`, token, sealed);
  return (JSON.parse(strFromU8(res)) as { id: string }).id;
}

export async function uploadBlob(token: string, to: string, ttlSec: number, sealed: Uint8Array, views?: ViewLimit): Promise<string> {
  const q = `to=${encodeURIComponent(to)}&ttl=${ttlSec}${views ? `&views=${views}` : ''}`;
  const res = await requestBytes('POST', `/v1/blobs?${q}`, token, sealed);
  return (JSON.parse(strFromU8(res)) as { id: string }).id;
}

/** Uses a view (if limited). `viewsLeft`: null when unlimited. */
export async function fetchBlob(token: string, id: string, scope?: BlobScope): Promise<{ data: Uint8Array; viewsLeft: number | null }> {
  const t = await request<{ ticket: string; ticket_expires: number; views_left: number | null }>('POST', `${base(scope)}/${encodeURIComponent(id)}/open`, { token, body: {} });
  const data = await requestBytes('GET', `${base(scope)}/${encodeURIComponent(id)}?t=${encodeURIComponent(t.ticket)}&e=${t.ticket_expires}`, token);
  return { data, viewsLeft: t.views_left };
}

/** The sender takes the media back (the message was deleted). Already gone is fine. */
export async function revokeBlob(token: string, id: string, scope?: BlobScope): Promise<void> {
  await request('DELETE', `${base(scope)}/${encodeURIComponent(id)}`, { token }).catch(() => {});
}
