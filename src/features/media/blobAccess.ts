/**
 * Encrypted blobs on the relay (voice notes, photos, history transfer). Opening
 * one asks the server first: it counts a view (refusing once a view limit is used
 * up) and returns a ticket valid for a minute; the bytes come only with it.
 */
import { request, requestBytes } from '@/net/api';
import { strFromU8 } from '@/features/messaging/utf8';
import type { ViewLimit } from '@/features/messaging/protocol';

export async function uploadBlob(token: string, to: string, ttlSec: number, sealed: Uint8Array, views?: ViewLimit): Promise<string> {
  const q = `to=${encodeURIComponent(to)}&ttl=${ttlSec}${views ? `&views=${views}` : ''}`;
  const res = await requestBytes('POST', `/v1/blobs?${q}`, token, sealed);
  return (JSON.parse(strFromU8(res)) as { id: string }).id;
}

/** Uses a view (if limited). `viewsLeft`: null when unlimited. */
export async function fetchBlob(token: string, id: string): Promise<{ data: Uint8Array; viewsLeft: number | null }> {
  const t = await request<{ ticket: string; ticket_expires: number; views_left: number | null }>('POST', `/v1/blobs/${encodeURIComponent(id)}/open`, { token, body: {} });
  const data = await requestBytes('GET', `/v1/blobs/${encodeURIComponent(id)}?t=${encodeURIComponent(t.ticket)}&e=${t.ticket_expires}`, token);
  return { data, viewsLeft: t.views_left };
}

/** The sender takes the media back (the message was deleted). Already gone is fine. */
export async function revokeBlob(token: string, id: string): Promise<void> {
  await request('DELETE', `/v1/blobs/${encodeURIComponent(id)}`, { token }).catch(() => {});
}
