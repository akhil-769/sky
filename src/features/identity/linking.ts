/**
 * Linking a new device to an account (ADR-018).
 *
 * 1. The NEW device makes its own SKY device key and a one-off provisioning key
 *    pair, registers a pending link with the server, and shows a QR code:
 *      sky://link/<link id>?d=<new device key>#<provisioning public key>
 *    The provisioning key is after `#`; it travels only through the camera.
 * 2. The EXISTING device scans it, signs "link|<id>|<new device key>" with its own
 *    device key (the server adds the device only with that signature, and only for
 *    that exact key), and seals the account's secrets to the provisioning key with
 *    HPKE (libsignal). The server stores the sealed bytes; it can't open them.
 * 3. The new device polls, opens the payload, signs in with its own key, and keeps
 *    the Signal identity (shared by all of an account's devices, as in Signal) with
 *    a registration id of its own.
 *
 * Everything parsed here comes from a camera or the network: validated strictly.
 */
import { b64url, fromB64url } from '@/lib/b64';
import type { SignalCore } from '@/features/security/signal/core';
import { strFromU8, strToU8 } from '@/features/messaging/utf8';

export const LINK_INFO = 'SKY link v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const B64U = /^[A-Za-z0-9_-]+$/;
const USERNAME = /^[a-z0-9._]{3,32}$/;

export type LinkQr = { linkId: string; deviceKey: string; provisioningKey: Uint8Array };

export function encodeLinkQr(q: LinkQr): string {
  return `sky://link/${q.linkId}?d=${q.deviceKey}#${b64url(q.provisioningKey)}`;
}

export function parseLinkQr(raw: string): LinkQr | null {
  const m = raw.trim().match(/^sky:\/\/link\/([0-9a-f-]{36})\?d=([A-Za-z0-9_-]{43})#([A-Za-z0-9_-]{44})$/);
  if (!m || !UUID.test(m[1]!)) return null;
  try {
    const pk = fromB64url(m[3]!);
    if (pk.length !== 33 || pk[0] !== 0x05 || fromB64url(m[2]!).length !== 32) return null;
    return { linkId: m[1]!, deviceKey: m[2]!, provisioningKey: pk };
  } catch {
    return null;
  }
}

/** What the existing device hands over. `history`: an encrypted blob of my chats. */
export type LinkPayload = {
  v: 1;
  username: string;
  skyId: string;
  /** The account's Signal identity key pair and public key (base64url). */
  ikp: string;
  ik: string;
  /** People whose keys I know, and whether I verified them. */
  peers: { name: string; ik: string; verified: boolean }[];
  history?: { blob: string; key: string };
};

export function parseLinkPayload(bytes: Uint8Array): LinkPayload | null {
  let o: Record<string, unknown>;
  try { o = JSON.parse(strFromU8(bytes)) as Record<string, unknown>; } catch { return null; }
  const s = (x: unknown, max: number) => typeof x === 'string' && x.length > 0 && x.length <= max;
  if (!o || o.v !== 1 || !s(o.username, 32) || !USERNAME.test(o.username as string) || !s(o.skyId, 64)) return null;
  if (!s(o.ikp, 200) || !B64U.test(o.ikp as string) || !s(o.ik, 64) || !B64U.test(o.ik as string)) return null;
  if (!Array.isArray(o.peers) || o.peers.length > 5000) return null;
  const peers: LinkPayload['peers'] = [];
  for (const p of o.peers as Record<string, unknown>[]) {
    if (!p || !s(p.name, 32) || !USERNAME.test(p.name as string) || !s(p.ik, 64) || !B64U.test(p.ik as string) || typeof p.verified !== 'boolean') return null;
    peers.push({ name: p.name as string, ik: p.ik as string, verified: p.verified });
  }
  let history: LinkPayload['history'];
  if (o.history !== undefined) {
    const h = o.history as Record<string, unknown>;
    if (!h || !s(h.blob, 40) || !UUID.test(h.blob as string) || !s(h.key, 64) || !B64U.test(h.key as string)) return null;
    history = { blob: h.blob as string, key: h.key as string };
  }
  return { v: 1, username: o.username as string, skyId: o.skyId as string, ikp: o.ikp as string, ik: o.ik as string, peers, ...(history ? { history } : {}) };
}

export async function sealLinkPayload(core: Pick<SignalCore, 'hpkeSeal'>, provisioningKey: Uint8Array, p: LinkPayload): Promise<Uint8Array> {
  return core.hpkeSeal(provisioningKey, strToU8(JSON.stringify(p)), LINK_INFO);
}

export async function openLinkPayload(core: Pick<SignalCore, 'hpkeOpen'>, provisioningPrivate: Uint8Array, sealed: Uint8Array): Promise<LinkPayload | null> {
  try {
    return parseLinkPayload(await core.hpkeOpen(provisioningPrivate, sealed, LINK_INFO));
  } catch {
    return null;
  }
}

/** A device's own Signal registration id: 14-bit, never 0 (as libsignal makes them). */
export function newRegistrationId(random: (n: number) => Uint8Array): number {
  const b = random(2);
  return (((b[0]! << 8) | b[1]!) % 16380) + 1;
}
