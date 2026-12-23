/**
 * Removes every metadata segment from a JPEG before it is sent: EXIF (GPS
 * position, camera and device model, timestamps), XMP, ICC profiles, Photoshop
 * IRB, comments, and embedded thumbnails, which are all in APP1–APP15 and COM.
 * The image is re-encoded first (photo.ts), and this pass makes the result
 * independent of what each platform's encoder chooses to keep.
 *
 * Only the segment structure is parsed; image data is copied as is. Anything
 * that isn't a well-formed JPEG is refused (null), never sent half-cleaned.
 */
import { decode, encode } from 'jpeg-js';
import { b64url, fromB64url } from '@/lib/b64';

/** A minimal JFIF header (APP0, version 1.01, no thumbnail). */
const JFIF = new Uint8Array([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);

const isStandalone = (m: number) => m === 0x01 || (m >= 0xd0 && m <= 0xd7);
const isMetadata = (m: number) => (m >= 0xe0 && m <= 0xef) || m === 0xfe;

export function stripJpegMetadata(b: Uint8Array): Uint8Array | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts: Uint8Array[] = [b.subarray(0, 2), JFIF];
  let o = 2;
  for (;;) {
    if (o + 2 > b.length || b[o] !== 0xff) return null;
    let m = b[o + 1]!;
    while (m === 0xff) { o++; if (o + 1 >= b.length) return null; m = b[o + 1]!; } // fill bytes
    if (m === 0xd9) { parts.push(b.subarray(o, o + 2)); break; } // EOI without image data
    if (isStandalone(m)) { parts.push(b.subarray(o, o + 2)); o += 2; continue; }
    if (o + 4 > b.length) return null;
    const len = (b[o + 2]! << 8) | b[o + 3]!;
    if (len < 2 || o + 2 + len > b.length) return null;
    const seg = b.subarray(o, o + 2 + len);
    if (m === 0xda) {
      // Start of scan: entropy-coded data (and any later scans) runs to the end.
      const rest = b.subarray(o);
      if (rest.length < 4 || rest[rest.length - 2] !== 0xff || rest[rest.length - 1] !== 0xd9) return null;
      parts.push(rest);
      break;
    }
    if (!isMetadata(m)) parts.push(seg);
    o += 2 + len;
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let w = 0;
  for (const p of parts) { out.set(p, w); w += p.length; }
  return out;
}

/** True if any APPn (other than our bare JFIF) or COM segment is present before the image data. */
export function hasJpegMetadata(b: Uint8Array): boolean {
  let o = 2;
  while (o + 4 <= b.length && b[o] === 0xff) {
    const m = b[o + 1]!;
    if (m === 0xda || m === 0xd9) return false;
    if (isStandalone(m)) { o += 2; continue; }
    const len = (b[o + 2]! << 8) | b[o + 3]!;
    const seg = b.subarray(o, o + 2 + len);
    if (isMetadata(m) && !(m === 0xe0 && seg.length === JFIF.length && seg.every((x, i) => x === JFIF[i]))) return true;
    o += 2 + len;
  }
  return false;
}

/** A JPEG starts with SOI then a marker. Received "photos" must be this before they're decoded. */
export const isJpeg = (b: Uint8Array): boolean => b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** The largest photo a sender's app produces: 2048 px on the long side (photo.ts). */
const RECEIVED_MAX_MP = 4.3;

/**
 * Received photos (§25.5: re-encode received images). The untrusted bytes are decoded
 * by jpeg-js, a memory-safe JavaScript decoder, with size and memory caps, and
 * re-encoded, so the phone's native image decoder only ever sees a JPEG that SKY
 * itself produced. Anything that doesn't decode cleanly is refused (null).
 */
export function reencodeReceived(b: Uint8Array, quality = 85): Uint8Array | null {
  if (!isJpeg(b)) return null;
  let img: { width: number; height: number; data: Uint8Array };
  try {
    img = decode(b, { useTArray: true, formatAsRGBA: true, tolerantDecoding: false, maxResolutionInMP: RECEIVED_MAX_MP, maxMemoryUsageInMB: 96 });
  } catch {
    return null;
  }
  if (!img.width || !img.height) return null;
  // jpeg-js's encoder returns Buffer.from(bytes) under CommonJS; React Native has no
  // Buffer. Provide one for this synchronous call only, then restore whatever was there.
  const g = globalThis as { Buffer?: unknown };
  const had = Object.prototype.hasOwnProperty.call(g, 'Buffer');
  const prev = g.Buffer;
  if (typeof prev === 'undefined') g.Buffer = { from: (a: ArrayLike<number>) => Uint8Array.from(a) };
  try {
    const out = encode({ data: img.data, width: img.width, height: img.height }, quality).data;
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  } catch {
    return null;
  } finally {
    if (had) g.Buffer = prev; else delete g.Buffer;
  }
}

/** The native core's call (sky-mls), or null where it isn't built in. */
type CoreCall = (op: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;

/**
 * As reencodeReceived, preferring the Rust core (pure-Rust jpeg-decoder/jpeg-encoder,
 * same size cap; about 15× faster than jpeg-js, off the UI thread). Falls back to
 * jpeg-js where the core isn't present (web, tests). Refused input is null either way.
 */
export async function reencodeReceivedAsync(b: Uint8Array, core: CoreCall | null): Promise<Uint8Array | null> {
  if (!isJpeg(b)) return null;
  if (!core) return reencodeReceived(b);
  try {
    const r = await core('jpeg_reencode', { data: b64url(b) });
    if (typeof r.data !== 'string') return null;
    const out = fromB64url(r.data);
    return isJpeg(out) ? out : null;
  } catch {
    return null;
  }
}
