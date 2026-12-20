import { getRandomBytes } from 'expo-crypto';

/**
 * The ONLY source of randomness for anything security-relevant in SKY.
 * expo-crypto reads the OS CSPRNG (SecRandomCopyBytes on iOS,
 * SecureRandom on Android, crypto.getRandomValues on web).
 * Never use Math.random for identifiers, codes or keys.
 */
export type RandomBytes = (count: number) => Uint8Array;

export const secureRandomBytes: RandomBytes = (count) => getRandomBytes(count);

/** Uniform integer in [0, max) via rejection sampling (for non-secret UI picks it is still unbiased). */
export function randomInt(max: number, rng: RandomBytes = secureRandomBytes): number {
  if (max <= 0 || max > 0xffff) throw new RangeError('max must be in (0, 65535]');
  const limit = 0x10000 - (0x10000 % max);
  for (;;) {
    const b = rng(2);
    const v = ((b[0] ?? 0) << 8) | (b[1] ?? 0);
    if (v < limit) return v % max;
  }
}
