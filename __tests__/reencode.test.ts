import * as fc from 'fast-check';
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

describe('the native core is preferred when present', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { reencodeReceivedAsync } = require('@/features/media/jpegClean') as typeof import('@/features/media/jpegClean');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { b64url, fromB64url } = require('@/lib/b64') as typeof import('@/lib/b64');

  it('sends the bytes to jpeg_reencode and returns its JPEG', async () => {
    const src = jpeg(8, 8);
    const out = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const calls: [string, Record<string, unknown> | undefined][] = [];
    const core = async (op: string, args?: Record<string, unknown>) => { calls.push([op, args]); return { data: b64url(out), width: 8, height: 8 }; };
    expect(await reencodeReceivedAsync(src, core)).toEqual(out);
    expect(calls[0]![0]).toBe('jpeg_reencode');
    expect(fromB64url(calls[0]![1]!.data as string)).toEqual(src);
  });

  it('a core refusal, or a non-JPEG answer, is a refusal', async () => {
    const src = jpeg(8, 8);
    expect(await reencodeReceivedAsync(src, async () => { throw new Error('mls: bad_image'); })).toBeNull();
    expect(await reencodeReceivedAsync(src, async () => ({ data: b64url(new Uint8Array([1, 2, 3])) }))).toBeNull();
    expect(await reencodeReceivedAsync(new Uint8Array([1, 2]), async () => { throw new Error('never called'); })).toBeNull();
  });

  it('without the core, falls back to the JavaScript decoder', async () => {
    const out = await reencodeReceivedAsync(jpeg(16, 16, true), null);
    expect(out && out[0]).toBe(0xff);
  });
});

describe('received GIF and WebP go through the core', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { reencodeAnimated } = require('@/features/media/gifs') as typeof import('@/features/media/gifs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { b64url, fromB64url } = require('@/lib/b64') as typeof import('@/lib/b64');
  const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0, 0x3b]);
  const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0]);
  const CLEAN = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 9, 9]);

  it('sends the bytes to anim_reencode and returns its GIF, for GIF and WebP', async () => {
    for (const [src, mime] of [[GIF, 'image/gif'], [WEBP, 'image/webp']] as const) {
      const seen: unknown[] = [];
      const core = async (op: string, args?: Record<string, unknown>) => { seen.push(op, fromB64url(args!.data as string)); return { data: b64url(CLEAN) }; };
      expect(await reencodeAnimated(src, mime, core)).toEqual({ bytes: CLEAN, mime: 'image/gif' });
      expect(seen).toEqual(['anim_reencode', src]);
    }
  });

  it('a wrong claimed type, a core refusal or a non-GIF answer is a refusal', async () => {
    const never = async () => { throw new Error('never called'); };
    expect(await reencodeAnimated(GIF, 'image/webp', never)).toBeNull();
    expect(await reencodeAnimated(new Uint8Array([1, 2, 3]), 'image/gif', never)).toBeNull();
    expect(await reencodeAnimated(GIF, 'image/gif', async () => { throw new Error('mls: bad_image'); })).toBeNull();
    expect(await reencodeAnimated(GIF, 'image/gif', async () => ({ data: b64url(new Uint8Array([0xff, 0xd8, 0xff])) }))).toBeNull();
  });

  it('without the core, only the type check applies', async () => {
    expect(await reencodeAnimated(WEBP, 'image/webp', null)).toEqual({ bytes: WEBP, mime: 'image/webp' });
  });
});
