/**
 * Attachment encryption (voice notes now, photos later): a fresh random 256-bit
 * key per file, NaCl secretbox (XSalsa20-Poly1305) from tweetnacl-js (audited by
 * Cure53). The key and blob id travel inside the Signal-encrypted message, so
 * the server stores only an opaque blob it can't read, as with Signal's own
 * attachments. No SKY-made construction: secretbox is used exactly as specified.
 */
import nacl from 'tweetnacl';
import { secureRandomBytes, type RandomBytes } from '@/lib/random';

// tweetnacl looks for a CSPRNG it can't find in Hermes. Give it the OS CSPRNG. We
// pass our own nonces and keys anyway; this only guards against accidental use.
nacl.setPRNG((x, n) => x.set(secureRandomBytes(n)));

/** nonce (24) || secretbox(data). */
export function sealBlob(data: Uint8Array, rng: RandomBytes = secureRandomBytes): { sealed: Uint8Array; key: Uint8Array } {
  const key = rng(nacl.secretbox.keyLength);
  const nonce = rng(nacl.secretbox.nonceLength);
  const ct = nacl.secretbox(data, nonce, key);
  const sealed = new Uint8Array(nonce.length + ct.length);
  sealed.set(nonce, 0);
  sealed.set(ct, nonce.length);
  return { sealed, key };
}

/** Null for anything that doesn't authenticate. Never throws on bad input. */
export function openBlob(sealed: Uint8Array, key: Uint8Array): Uint8Array | null {
  const n = nacl.secretbox.nonceLength;
  if (sealed.length < n + nacl.secretbox.overheadLength || key.length !== nacl.secretbox.keyLength) return null;
  return nacl.secretbox.open(sealed.subarray(n), sealed.subarray(0, n), key);
}
