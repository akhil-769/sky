/**
 * Derivations from the secrets only the user holds. Audited primitives only
 * (@noble/hashes): HKDF-SHA256 and Argon2id.
 */
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { CROCKFORD, normalizeCrockford } from '@/lib/base32';

/** Parse a typed recovery key: 32 Crockford chars, any spacing or case. */
export function parseRecoveryKey(input: string): string | null {
  const n = normalizeCrockford(input);
  if (n.length !== 32 || [...n].some((c) => !CROCKFORD.includes(c))) return null;
  return n;
}

/**
 * What the server stores (hashed again) to recognise the recovery key. One-way:
 * the server cannot get the key back from it. 160-bit input, so HKDF is enough;
 * no slow hash is needed.
 */
export function recoveryVerifier(recoveryKey: string): Uint8Array {
  const n = parseRecoveryKey(recoveryKey);
  if (!n) throw new Error('invalid recovery key');
  return hkdf(sha256, utf8ToBytes(n), utf8ToBytes('SKY-recovery-v1'), utf8ToBytes('verifier'), 32);
}

/** OWASP's minimum Argon2id profile; the server returns these with the salt. */
export const PIN_KDF = { m: 19_456, t: 2, p: 1 } as const;
export type PinKdf = { m: number; t: number; p: number };

/**
 * Registration Lock verifier = Argon2id(PIN, salt). A PIN is low-entropy, so the
 * slow hash plus the server's online backoff is what protects it.
 * LIMITATION: someone holding a copy of the server database could still try all
 * PINs offline (they would also need the recovery key to use one). See
 * docs/security/DECISIONS.md ADR-009.
 */
export async function pinVerifier(pin: string, salt: Uint8Array, kdf: PinKdf = PIN_KDF): Promise<Uint8Array> {
  if (!/^\d{6}$/.test(pin)) throw new Error('PIN must be 6 digits');
  if (kdf.m < PIN_KDF.m || kdf.t < PIN_KDF.t) throw new Error('KDF parameters below minimum');
  return argon2idAsync(utf8ToBytes(pin), salt, { m: kdf.m, t: kdf.t, p: kdf.p, dkLen: 32 });
}
