/** base64url without padding (RFC 4648 §5): the wire format for keys and signatures. */
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const R: Record<string, number> = Object.fromEntries([...A].map((c, i) => [c, i]));

export function b64url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += A[(n >> 18) & 63]! + A[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += A[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += A[n & 63]!;
  }
  return out;
}

export function fromB64url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error('bad base64url');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const n = (R[s[i]!]! << 18) | (R[s[i + 1]!]! << 12) | ((R[s[i + 2] ?? 'A'] ?? 0) << 6) | (R[s[i + 3] ?? 'A'] ?? 0);
    out[o++] = (n >> 16) & 255;
    if (i + 2 < s.length) out[o++] = (n >> 8) & 255;
    if (i + 3 < s.length) out[o++] = n & 255;
  }
  return out;
}
