/**
 * INTERIM message encryption (Phase 3): NaCl `box` from tweetnacl-js, until libsignal
 * (Phase 4).
 *
 * The `box` construction is X25519 + XSalsa20-Poly1305: a complete, standard
 * authenticated encryption scheme, not something composed here. tweetnacl-js was
 * audited by Cure53 (2017).
 *
 * What it gives:
 *   - End-to-end confidentiality and integrity. The server relays bytes it can't read.
 *   - Sender authenticity: only the holder of the sender's X25519 secret could have
 *     produced the box.
 * What it does NOT give, and Phase 4 adds:
 *   - Forward secrecy and post-compromise security. A stolen X25519 secret decrypts
 *     every past message that was recorded.
 *   - Deniability, sealed sender, safety numbers.
 *
 * Every plaintext is padded to a multiple of 256 bytes, so lengths leak less.
 */
import nacl from 'tweetnacl';
import { secureRandomBytes, type RandomBytes } from '@/lib/random';

// tweetnacl looks for a CSPRNG it can't find in Hermes. Give it the OS CSPRNG. We
// pass our own nonces and keys anyway; this only guards against accidental use.
nacl.setPRNG((x, n) => x.set(secureRandomBytes(n)));

export type KxKeyPair = { publicKey: Uint8Array; secretKey: Uint8Array };

export const PAD_BLOCK = 256;
const NONCE = nacl.box.nonceLength; // 24

export function kxFromSecret(secretKey: Uint8Array): KxKeyPair {
  return nacl.box.keyPair.fromSecretKey(secretKey);
}

export function createKx(rng: RandomBytes = secureRandomBytes): KxKeyPair {
  return kxFromSecret(rng(32));
}

export function pad(data: Uint8Array): Uint8Array {
  const total = Math.ceil((4 + data.length) / PAD_BLOCK) * PAD_BLOCK;
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(data, 4);
  return out;
}

export function unpad(padded: Uint8Array): Uint8Array | null {
  if (padded.length < 4 || padded.length % PAD_BLOCK !== 0) return null;
  const len = new DataView(padded.buffer, padded.byteOffset, padded.byteLength).getUint32(0);
  if (len > padded.length - 4) return null;
  for (let i = 4 + len; i < padded.length; i++) if (padded[i] !== 0) return null;
  return padded.slice(4, 4 + len);
}

/** nonce (24) || box(pad(plaintext)). */
export function seal(plaintext: Uint8Array, theirPublic: Uint8Array, mySecret: Uint8Array, rng: RandomBytes = secureRandomBytes): Uint8Array {
  const nonce = rng(NONCE);
  const ct = nacl.box(pad(plaintext), nonce, theirPublic, mySecret);
  const out = new Uint8Array(NONCE + ct.length);
  out.set(nonce, 0);
  out.set(ct, NONCE);
  return out;
}

/** Returns null for anything that doesn't authenticate. Never throws on bad input. */
export function open(sealed: Uint8Array, theirPublic: Uint8Array, mySecret: Uint8Array): Uint8Array | null {
  if (sealed.length < NONCE + nacl.box.overheadLength + PAD_BLOCK) return null;
  const pt = nacl.box.open(sealed.subarray(NONCE), sealed.subarray(0, NONCE), theirPublic, mySecret);
  return pt ? unpad(pt) : null;
}

/** Attachments (voice notes): a fresh random key per file, NaCl secretbox. */
export function sealBlob(data: Uint8Array, rng: RandomBytes = secureRandomBytes): { sealed: Uint8Array; key: Uint8Array } {
  const key = rng(nacl.secretbox.keyLength);
  const nonce = rng(nacl.secretbox.nonceLength);
  const ct = nacl.secretbox(data, nonce, key);
  const sealed = new Uint8Array(nonce.length + ct.length);
  sealed.set(nonce, 0);
  sealed.set(ct, nonce.length);
  return { sealed, key };
}

export function openBlob(sealed: Uint8Array, key: Uint8Array): Uint8Array | null {
  const n = nacl.secretbox.nonceLength;
  if (sealed.length < n + nacl.secretbox.overheadLength || key.length !== nacl.secretbox.keyLength) return null;
  return nacl.secretbox.open(sealed.subarray(n), sealed.subarray(0, n), key);
}
