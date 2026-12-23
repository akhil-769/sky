/**
 * Signed membership approvals (ADR-031).
 *
 * The server keeps a group's member list, so without this a malicious server could put
 * a real account on it and admins' phones would add that account's devices to the
 * group's encryption. Now an admin's phone adds someone new only with proof that an
 * admin let them in:
 * - `add`: an admin's device signed "this person may join" (an invite, or an approved
 *   request) with its MLS signature key.
 * - `join`: the person signed with the key of an invite link, and an admin's device
 *   signed that link's public key. The link's secret is in the link only (as the
 *   preview key is), so the server can't make this proof.
 *
 * Admin signatures are checked against the key the MLS tree has for the signing device,
 * so they must come from a device that is really in the group. Each approval names the
 * group's epoch when it was made: one made before someone was last removed doesn't let
 * them back in. Signed text is `SKY-gauth-v1|…`, which nothing else signs.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { b64url, fromB64url } from '@/lib/b64';
import { parseIdentity } from './links';

export const AUTH_PREFIX = 'SKY-gauth-v1|';
/** An approval is used within this long (invites last 7 days; links up to 30). */
export const APPROVAL_TTL_MS = 30 * 86_400_000;
/** Clocks differ a little between phones. */
const SKEW_MS = 5 * 60_000;

export type AddApproval = { v: 1; k: 'add'; g: string; u: string; by: string; e: number; at: number; sig: string };
/** `max`: how many people may join with it (0: no limit), counted on admins' phones. */
export type LinkApproval = { v: 1; k: 'link'; g: string; by: string; e: number; pub: string; exp: number; max: number; sig: string };
export type JoinProof = { v: 1; k: 'join'; u: string; link: LinkApproval; at: number; sig: string };
export type Approval = AddApproval | JoinProof;

export const addPayload = (a: Omit<AddApproval, 'v' | 'k' | 'sig'>) => `${AUTH_PREFIX}add|${a.g}|${a.u}|${a.by}|${a.e}|${a.at}`;
export const linkPayload = (a: Omit<LinkApproval, 'v' | 'k' | 'sig'>) => `${AUTH_PREFIX}link|${a.g}|${a.by}|${a.e}|${a.pub}|${a.exp}|${a.max}`;
export const joinPayload = (g: string, u: string, pub: string, at: number) => `${AUTH_PREFIX}join|${g}|${u}|${pub}|${at}`;

/** The signing key of an invite link, derived from the secret in the link. */
export function linkKeys(linkSecret: string): { secret: Uint8Array; pub: string } {
  const secret = sha256(new Uint8Array([...utf8ToBytes('SKY-join-key-v1'), ...fromB64url(linkSecret)]));
  return { secret, pub: b64url(ed25519.getPublicKey(secret)) };
}

/** A join proof for me, if the link's signed key matches the link I hold. */
export function proveJoin(linkSecret: string, link: LinkApproval, username: string, now: number): JoinProof | null {
  const { secret, pub } = linkKeys(linkSecret);
  if (link.pub !== pub) return null;
  const sig = b64url(ed25519.sign(utf8ToBytes(joinPayload(link.g, username, pub, now)), secret));
  return { v: 1, k: 'join', u: username, link, at: now, sig };
}

const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const isB64 = (x: unknown, n: number): x is string => typeof x === 'string' && x.length === n && /^[A-Za-z0-9_-]+$/.test(x);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USER = /^[a-z][a-z0-9._]{2,19}$/;

function asLink(o: Record<string, unknown>): LinkApproval | null {
  if (o.v !== 1 || o.k !== 'link' || typeof o.g !== 'string' || !UUID.test(o.g) || !parseIdentity(o.by)) return null;
  if (!isInt(o.e) || !isInt(o.exp) || !isInt(o.max) || o.max > 1000 || !isB64(o.pub, 43) || !isB64(o.sig, 86)) return null;
  return { v: 1, k: 'link', g: o.g, by: o.by as string, e: o.e, pub: o.pub, exp: o.exp, max: o.max, sig: o.sig };
}

export function parseLinkApproval(raw: unknown): LinkApproval | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  try {
    const o = JSON.parse(raw) as unknown;
    return o && typeof o === 'object' ? asLink(o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Strictly one of the two shapes, or null. */
export function parseApproval(raw: unknown): Approval | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let o: Record<string, unknown>;
  try {
    const x = JSON.parse(raw) as unknown;
    if (!x || typeof x !== 'object') return null;
    o = x as Record<string, unknown>;
  } catch {
    return null;
  }
  if (o.v !== 1 || typeof o.u !== 'string' || !USER.test(o.u) || !isInt(o.at) || !isB64(o.sig, 86)) return null;
  if (o.k === 'add') {
    if (typeof o.g !== 'string' || !UUID.test(o.g) || !parseIdentity(o.by) || !isInt(o.e)) return null;
    return { v: 1, k: 'add', g: o.g, u: o.u, by: o.by as string, e: o.e, at: o.at, sig: o.sig };
  }
  if (o.k === 'join' && o.link && typeof o.link === 'object') {
    const link = asLink(o.link as Record<string, unknown>);
    return link ? { v: 1, k: 'join', u: o.u, link, at: o.at, sig: o.sig } : null;
  }
  return null;
}

export type ApprovalContext = {
  gid: string;
  username: string;
  /** Signature keys of the devices in the MLS tree, by identity. */
  tree: Map<string, string>;
  /** Whether this account is an admin (the roster's word, or me). */
  isAdmin: (username: string) => boolean;
  /** The epoch after this person was last removed, as this phone saw it. */
  removedAt: number;
  now: number;
};

function verify(sig: string, payload: string, pub: string): boolean {
  try {
    return ed25519.verify(fromB64url(sig), utf8ToBytes(payload), fromB64url(pub));
  } catch {
    return false;
  }
}

/** An admin device in the tree signed this, at or after the last removal. */
function adminSigned(c: ApprovalContext, by: string, e: number, sig: string, payload: string): boolean {
  const who = parseIdentity(by);
  const key = c.tree.get(by);
  return !!who && !!key && c.isAdmin(who.username) && e >= c.removedAt && verify(sig, payload, key);
}

/** Whether one approval lets this person into this group now. */
export function approves(a: Approval, c: ApprovalContext): boolean {
  if (a.u !== c.username || a.at > c.now + SKEW_MS || a.at < c.now - APPROVAL_TTL_MS) return false;
  if (a.k === 'add') return a.g === c.gid && adminSigned(c, a.by, a.e, a.sig, addPayload(a));
  const l = a.link;
  return l.g === c.gid
    && a.at <= l.exp + SKEW_MS
    && adminSigned(c, l.by, l.e, l.sig, linkPayload(l))
    && verify(a.sig, joinPayload(l.g, a.u, l.pub, a.at), l.pub);
}
