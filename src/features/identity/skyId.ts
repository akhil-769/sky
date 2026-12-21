import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { encodeCrockford, group } from '@/lib/base32';

/**
 * SKY ID = fingerprint of the account's first identity key:
 * "SKY-" + Crockford(SHA-256("SKY-ID-v1" || publicKey))[0..12], grouped 4-4-4.
 * The server computes the same value (server/src/crypto.rs) and is the authority.
 * It stays with the account after a restore, so it identifies the account, not the
 * current device. 60 bits: fine for telling people apart, NOT a substitute for safety numbers
 * (Phase 4 adds full key verification).
 */
export function skyIdFromPublicKey(publicKey: Uint8Array): string {
  const d = sha256(concatBytes(utf8ToBytes('SKY-ID-v1'), publicKey));
  return `SKY-${group(encodeCrockford(d, 12), 4, '-')}`;
}
