/**
 * A locked space (locked chats + Vault) at rest: a list of sealed segments.
 *
 * Each segment is a NaCl box from a fresh one-time key pair to the space's
 * public key (tweetnacl, used as specified; the one-time public key and the
 * random nonce travel in front):  ephPub(32) || nonce(24) || box(json)
 * So anything can be ADDED without the PIN (a message for a locked chat that
 * arrives while it's locked), but only the PIN (or biometrics) can READ.
 *
 * Each segment carries one clear field, `exp`: when everything in it has expired.
 * Expired segments are deleted without opening them, so disappearing messages
 * in a locked chat leave the phone on time even if the chat is never opened.
 * Vault segments never expire (exp: null).
 */
import nacl from 'tweetnacl';
import { b64url, fromB64url } from '@/lib/b64';
import { secureRandomBytes, type RandomBytes } from '@/lib/random';
import { strFromU8, strToU8 } from '@/features/messaging/utf8';
import { expiresAt, pruneExpired } from '@/features/messaging/expiry';
import type { Chat, Message } from '@/features/messaging/types';
import type { Wire } from '@/features/messaging/protocol';

export type VaultItem =
  | { id: string; kind: 'note'; title: string; body: string; createdAt: number }
  /** `blob`: id of a separately sealed payload (kept out of the space's main segment). */
  | { id: string; kind: 'image' | 'doc'; title: string; name: string; mime: string; size: number; blob: string; createdAt: number; w?: number; h?: number };

/** Something that arrived for a locked chat while it was locked: replayed when it's opened. */
export type Stashed = { chatId: string; from: string; sentAt: number; expiresAt: number; w: Wire; mine: boolean };

export type SpaceContent = { chats: Chat[]; messages: Record<string, Message[]>; vault: VaultItem[]; stash: Stashed[] };
export const EMPTY_SPACE: SpaceContent = { chats: [], messages: {}, vault: [], stash: [] };

export type Segment = { exp: number | null; d: string };

export function seal(pub: Uint8Array, data: Uint8Array, rng: RandomBytes = secureRandomBytes): string {
  const eph = nacl.box.keyPair.fromSecretKey(rng(nacl.box.secretKeyLength));
  const nonce = rng(nacl.box.nonceLength);
  const ct = nacl.box(data, nonce, pub, eph.secretKey);
  const out = new Uint8Array(32 + nonce.length + ct.length);
  out.set(eph.publicKey); out.set(nonce, 32); out.set(ct, 32 + nonce.length);
  return b64url(out);
}

export function open(sk: Uint8Array, sealed: string): Uint8Array | null {
  let b: Uint8Array;
  try { b = fromB64url(sealed); } catch { return null; }
  const n = nacl.box.nonceLength;
  if (b.length < 32 + n + nacl.box.overheadLength) return null;
  return nacl.box.open(b.subarray(32 + n), b.subarray(32, 32 + n), b.subarray(0, 32), sk);
}

const sealJson = (pub: Uint8Array, o: unknown, rng?: RandomBytes) => seal(pub, strToU8(JSON.stringify(o)), rng);

type Part = { k: 'space'; chats: Chat[]; vault: VaultItem[] } | { k: 'msgs'; messages: Record<string, Message[]> } | { k: 'stash'; s: Stashed };

/** The whole space as segments: one for chats + Vault, one for messages, one per stashed item. */
export function sealSpace(pub: Uint8Array, c: SpaceContent, now: number, rng?: RandomBytes): Segment[] {
  const out: Segment[] = [{ exp: null, d: sealJson(pub, { k: 'space', chats: c.chats, vault: c.vault } satisfies Part, rng) }];
  const messages: Record<string, Message[]> = {};
  let last = 0;
  for (const [id, list] of Object.entries(c.messages)) {
    const kept = pruneExpired(list, now);
    if (!kept.length) continue;
    messages[id] = kept;
    for (const m of kept) last = Math.max(last, expiresAt(m));
  }
  if (last) out.push({ exp: last, d: sealJson(pub, { k: 'msgs', messages } satisfies Part, rng) });
  for (const s of c.stash) if (s.expiresAt > now) out.push(stashSegment(pub, s, rng));
  return out;
}

export const stashSegment = (pub: Uint8Array, s: Stashed, rng?: RandomBytes): Segment => ({ exp: s.expiresAt, d: sealJson(pub, { k: 'stash', s } satisfies Part, rng) });

/** Add a chat (and its messages) to a space without opening it. */
export function chatSegments(pub: Uint8Array, chat: Chat, messages: Message[], now: number, rng?: RandomBytes): Segment[] {
  return sealSpace(pub, { chats: [chat], messages: { [chat.id]: messages }, vault: [], stash: [] }, now, rng);
}

/** Drop what has expired, without the key. */
export const sweep = (segs: Segment[], now: number) => segs.filter((s) => s.exp === null || s.exp > now);

/** Open every segment and merge. Unreadable segments are skipped (never half-applied). */
export function openSpace(sk: Uint8Array, segs: Segment[], now: number): SpaceContent {
  const chats = new Map<string, Chat>();
  const vault = new Map<string, VaultItem>();
  const messages: Record<string, Message[]> = {};
  const stash: Stashed[] = [];
  for (const seg of sweep(segs, now)) {
    const raw = open(sk, seg.d);
    if (!raw) continue;
    let p: Part;
    try { p = JSON.parse(strFromU8(raw)) as Part; } catch { continue; }
    if (p.k === 'space') {
      for (const c of p.chats ?? []) chats.set(c.id, c);
      for (const v of p.vault ?? []) vault.set(v.id, v);
    } else if (p.k === 'msgs') {
      for (const [id, list] of Object.entries(p.messages ?? {})) {
        const seen = new Set((messages[id] ?? []).map((m) => m.id));
        messages[id] = [...(messages[id] ?? []), ...list.filter((m) => !seen.has(m.id))];
      }
    } else if (p.k === 'stash' && p.s) stash.push(p.s);
  }
  for (const id of Object.keys(messages)) messages[id] = pruneExpired(messages[id]!.sort((a, b) => a.sentAt - b.sentAt), now);
  return { chats: [...chats.values()], messages, vault: [...vault.values()].sort((a, b) => b.createdAt - a.createdAt), stash: stash.sort((a, b) => a.sentAt - b.sentAt) };
}

export function parseSegments(json: string | null): Segment[] {
  if (!json) return [];
  try {
    const a = JSON.parse(json) as unknown;
    return Array.isArray(a) ? a.filter((s): s is Segment => !!s && typeof s === 'object' && typeof (s as Segment).d === 'string' && ((s as Segment).exp === null || typeof (s as Segment).exp === 'number')) : [];
  } catch { return []; }
}
