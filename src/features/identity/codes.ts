import { encodeCrockford, group, normalizeCrockford, CROCKFORD } from '@/lib/base32';
import type { RandomBytes } from '@/lib/random';
import { MINUTE } from '@/lib/time';

/**
 * Recovery key: 160 bits from the OS CSPRNG, shown as 32 Crockford chars
 * in groups of four. Spec minimum is 128 bits.
 *
 * PHASE 1 NOTE: the key is generated for real but is not yet bound to an
 * account. Phase 2 derives the account-recovery secret from it (via HKDF in
 * an audited library) and the server stores only a verifier.
 */
export const RECOVERY_KEY_BYTES = 20;
export const RECOVERY_KEY_ENTROPY_BITS = RECOVERY_KEY_BYTES * 8;

export function generateRecoveryKey(rng: RandomBytes): string {
  return group(encodeCrockford(rng(RECOVERY_KEY_BYTES), 32), 4, ' ');
}

/**
 * SKY ID preview. In Phase 2 this becomes a fingerprint of the device
 * identity public key; in Phase 1 it is random and labelled as a preview.
 */
export function generateSkyIdPreview(rng: RandomBytes): string {
  return `SKY-${group(encodeCrockford(rng(8), 12), 4, '-')}`;
}

/**
 * Pairing codes: 8 Crockford chars = 40 bits, valid for 5 minutes.
 * 40 bits only holds up because the server (Phase 2) rate-limits redemption
 * per device and per IP range and burns a code after a few failures.
 */
export const PAIRING_CODE_TTL_MS = 5 * MINUTE;
export const PAIRING_CODE_LENGTH = 8;

export type PairingCode = { code: string; createdAt: number; expiresAt: number };

export function generatePairingCode(rng: RandomBytes, now: number): PairingCode {
  return {
    code: encodeCrockford(rng(5), PAIRING_CODE_LENGTH),
    createdAt: now,
    expiresAt: now + PAIRING_CODE_TTL_MS,
  };
}

export function isPairingCodeExpired(code: PairingCode, now: number): boolean {
  return now >= code.expiresAt;
}

export function parsePairingCode(input: string): string | null {
  const n = normalizeCrockford(input);
  if (n.length !== PAIRING_CODE_LENGTH) return null;
  for (const ch of n) if (!CROCKFORD.includes(ch)) return null;
  return n;
}

export const formatPairingCode = (code: string) => group(code, 4, '-');
