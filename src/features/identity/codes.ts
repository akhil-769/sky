import { encodeCrockford, group, normalizeCrockford, CROCKFORD } from '@/lib/base32';
import type { RandomBytes } from '@/lib/random';
import { MINUTE } from '@/lib/time';

/**
 * Recovery key: 160 bits from the OS CSPRNG, shown as 32 Crockford chars
 * in groups of four. Spec minimum is 128 bits. The server only ever receives
 * a one-way verifier of it (src/features/identity/secrets.ts).
 */
export const RECOVERY_KEY_BYTES = 20;
export const RECOVERY_KEY_ENTROPY_BITS = RECOVERY_KEY_BYTES * 8;

export function generateRecoveryKey(rng: RandomBytes): string {
  return group(encodeCrockford(rng(RECOVERY_KEY_BYTES), 32), 4, ' ');
}

/**
 * Pairing codes: 8 Crockford chars = 40 bits, valid for 5 minutes, single use.
 * The server generates them (server/src/routes/social.rs). 40 bits is only
 * enough because redemption is throttled per device and per IP.
 */
export const PAIRING_CODE_TTL_MS = 5 * MINUTE;
export const PAIRING_CODE_LENGTH = 8;

export function parsePairingCode(input: string): string | null {
  const n = normalizeCrockford(input);
  if (n.length !== PAIRING_CODE_LENGTH) return null;
  for (const ch of n) if (!CROCKFORD.includes(ch)) return null;
  return n;
}

export const formatPairingCode = (code: string) => group(code, 4, '-');
