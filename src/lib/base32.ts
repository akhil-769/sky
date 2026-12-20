/**
 * Crockford Base32 encoding (no padding). Chosen for human-transcribable codes:
 * it omits I, L, O and U, so codes are hard to misread or mistype.
 *
 * Takes the bytes 5 bits at a time, so a uniform byte stream gives a uniform
 * character stream (no modulo bias).
 */
export const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function encodeCrockford(bytes: Uint8Array, length?: number): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += CROCKFORD[(buffer << (5 - bits)) & 31];
  return length === undefined ? out : out.slice(0, length);
}

/** Normalise user input: uppercase, strip separators, map common confusables. */
export function normalizeCrockford(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
}

export function group(code: string, size = 4, sep = '-'): string {
  return code.match(new RegExp(`.{1,${size}}`, 'g'))?.join(sep) ?? '';
}
