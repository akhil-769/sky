/**
 * Group identities, invite links and their encrypted previews (ADR-023).
 *
 * - Every device is its own MLS member, named `sky:<username>:<device id>`; the server
 *   only accepts key packages whose name matches the uploading device.
 * - An invite link is `sky://join/<token>.<key>`: the token lets the server find the
 *   link; the key (never sent to the server) opens the preview, the group's name and
 *   description sealed with NaCl secretbox, as attachments are.
 */
import { b64url, fromB64url } from '@/lib/b64';
import { openBlob, sealBlob } from '@/features/media/blobCrypto';
import { strFromU8, strToU8 } from '@/features/messaging/utf8';
import { GROUP_DESC_MAX, GROUP_NAME_MAX } from '@/features/messaging/protocol';

const USERNAME = /^[a-z][a-z0-9._]{2,19}$/;
const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function identityOf(username: string, device: string): string {
  return `sky:${username}:${device}`;
}

/** Null unless exactly `sky:<username>:<device uuid>`. */
export function parseIdentity(id: unknown): { username: string; device: string } | null {
  if (typeof id !== 'string') return null;
  const p = id.split(':');
  if (p.length !== 3 || p[0] !== 'sky' || !USERNAME.test(p[1]!) || !DEVICE.test(p[2]!)) return null;
  return { username: p[1]!, device: p[2]! };
}

export type Preview = { name: string; desc?: string };

export function sealPreview(p: Preview): { sealed: string; key: string } {
  const { sealed, key } = sealBlob(strToU8(JSON.stringify({ name: p.name, ...(p.desc ? { desc: p.desc } : {}) })));
  return { sealed: b64url(sealed), key: b64url(key) };
}

/** Null for anything that doesn't authenticate or isn't a valid preview. */
export function openPreview(sealed: string, key: string): Preview | null {
  try {
    const raw = openBlob(fromB64url(sealed), fromB64url(key));
    if (!raw) return null;
    const o = JSON.parse(strFromU8(raw)) as Record<string, unknown>;
    if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > GROUP_NAME_MAX) return null;
    if (o.desc !== undefined && (typeof o.desc !== 'string' || o.desc.length > GROUP_DESC_MAX)) return null;
    return { name: o.name, ...(o.desc ? { desc: o.desc as string } : {}) };
  } catch {
    return null;
  }
}

export function makeJoinLink(token: string, key: string): string {
  return `sky://join/${token}.${key}`;
}

/** The token (for the server) and preview key (kept on this phone) of a join link. */
export function parseJoinLink(raw: string): { token: string; key: string } | null {
  const m = raw.trim().match(/^(?:sky:\/\/join\/)?([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{43})$/);
  return m ? { token: m[1]!, key: m[2]! } : null;
}
