/**
 * Length hiding: plaintext is padded to a multiple of 256 bytes before it is
 * encrypted, so message sizes reveal only a rough bucket. Format: u32 length
 * (big-endian) ‖ data ‖ zeros. Unpadding checks the zeros.
 */
export const PAD_BLOCK = 256;

export function pad(data: Uint8Array, block = PAD_BLOCK): Uint8Array {
  const total = Math.ceil((data.length + 4) / block) * block;
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(data, 4);
  return out;
}

export function unpad(padded: Uint8Array): Uint8Array | null {
  if (padded.length < 4) return null;
  const n = new DataView(padded.buffer, padded.byteOffset, padded.byteLength).getUint32(0);
  if (n > padded.length - 4) return null;
  for (let i = 4 + n; i < padded.length; i++) if (padded[i] !== 0) return null;
  return padded.slice(4, 4 + n);
}
