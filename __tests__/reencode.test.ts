import fc from 'fast-check';
import { encode, decode } from 'jpeg-js';
import { hasJpegMetadata, reencodeReceived } from '@/features/media/jpegClean';

function jpeg(w: number, h: number, exif = false): Uint8Array {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = (i / 4) % 251; data[i + 1] = 80; data[i + 2] = 160; data[i + 3] = 255; }
  // jpeg-js writes an APP1 segment when given exif bytes (here: "Exif\0\0" + fake GPS-ish payload).
  const exifBuf = exif ? Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0, 0x47, 0x50, 0x53, 1, 2, 3]) : undefined;
  const out = encode({ data, width: w, height: h, exifBuffer: exifBuf } as never, 90).data;
  return new Uint8Array(out);
}

describe('received photos are re-encoded by a memory-safe decoder', () => {
  it('keeps the picture, drops metadata', () => {
    const src = jpeg(64, 48, true);
    expect(hasJpegMetadata(src)).toBe(true);
    const out = reencodeReceived(src)!;
    expect(out).not.toBeNull();
    expect(hasJpegMetadata(out)).toBe(false);
    const img = decode(out, { useTArray: true });
    expect([img.width, img.height]).toEqual([64, 48]);
  });

  it('refuses what isn’t a clean JPEG', () => {
    const src = jpeg(32, 32);
    expect(reencodeReceived(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(reencodeReceived(src.slice(0, src.length / 2))).toBeNull();
    expect(reencodeReceived(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull();
  });

  it('refuses pictures bigger than any SKY sender makes (decompression bombs)', () => {
    expect(reencodeReceived(jpeg(2048, 2048))).not.toBeNull();
    expect(reencodeReceived(jpeg(4000, 1500))).toBeNull();
  });

  it('works without a global Buffer (as in React Native) and leaves none behind', () => {
    const g = globalThis as { Buffer?: unknown };
    const real = g.Buffer;
    const src = jpeg(16, 16);
    delete g.Buffer;
    try {
      expect(reencodeReceived(src)).not.toBeNull();
      expect('Buffer' in g).toBe(false);
    } finally {
      g.Buffer = real;
    }
  });

  it('never throws on corrupted photos', () => {
    const src = jpeg(24, 24);
    fc.assert(fc.property(fc.array(fc.tuple(fc.nat(), fc.integer({ min: 1, max: 255 })), { minLength: 1, maxLength: 8 }), (flips) => {
      const b = src.slice();
      for (const [at, x] of flips) { const i = at % b.length; b[i] = b[i]! ^ x; }
      const out = reencodeReceived(b);
      if (out) expect(out[0]).toBe(0xff);
    }), { numRuns: 300 });
  });
});
