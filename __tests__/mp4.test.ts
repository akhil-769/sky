import { readFileSync } from 'fs';
import { join } from 'path';

import { cleanMp4, videoSize } from '@/features/media/mp4';

const fx = (n: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures', n)));
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(Buffer.from(s, 'latin1'));

describe('MP4 cleaner (ADR-034)', () => {
  it('removes location, device and capture time, keeping the video intact', () => {
    const raw = fx('gps.mp4');
    expect(has(raw, '+37.7749-122.4194')).toBe(true);
    expect(has(raw, 'TestPhone')).toBe(true);
    const out = cleanMp4(raw)!;
    expect(out).not.toBeNull();
    expect(out.length).toBe(raw.length); // same-size `free` boxes: no offset moves
    expect(has(out, '+37.7749')).toBe(false);
    expect(has(out, 'TestPhone')).toBe(false);
    expect(has(out, 'Lavf')).toBe(false); // the encoder tag, in udta
    // Only metadata changed: mdat (the frames and sound) is byte-identical.
    const at = Buffer.from(raw).indexOf('mdat') - 4;
    const end = at + Buffer.from(raw).readUInt32BE(at);
    expect(Buffer.from(out.subarray(at, end)).equals(Buffer.from(raw.subarray(at, end)))).toBe(true);
    expect(videoSize(out)).toEqual({ w: 320, h: 240 });
  });

  it('is idempotent, so the receiver’s check passes what an honest sender made', () => {
    for (const n of ['gps.mp4', 'sub.mp4', 'fast.mp4']) {
      const once = cleanMp4(fx(n))!;
      expect(Buffer.from(cleanMp4(once)!).equals(Buffer.from(once))).toBe(true);
    }
  });

  it('removes non-video, non-audio tracks and zeroes their samples', () => {
    const raw = fx('sub.mp4');
    expect(has(raw, 'SECRET-TRACK-TEXT')).toBe(true);
    const out = cleanMp4(raw)!;
    expect(has(out, 'SECRET-TRACK-TEXT')).toBe(false);
    expect(has(out, 'tx3g')).toBe(false);
    expect(has(out, '+37.7749')).toBe(false);
  });

  it('zeroes creation and modification times', () => {
    const out = cleanMp4(fx('gps.mp4'))!;
    const b = Buffer.from(out);
    for (const box of ['mvhd', 'tkhd', 'mdhd']) {
      let at = b.indexOf(box);
      while (at >= 0) {
        const v = b[at + 4]!;
        expect(b.subarray(at + 8, at + 8 + (v === 1 ? 16 : 8)).every((x) => x === 0)).toBe(true);
        at = b.indexOf(box, at + 4);
      }
    }
  });

  it('refuses fragmented files, unknown codecs, non-MP4 and broken sizes', () => {
    expect(cleanMp4(fx('frag.mp4'))).toBeNull();
    const raw = fx('fast.mp4');
    const codec = Buffer.from(raw);
    codec.write('zzzz', codec.lastIndexOf('avc1'), 'latin1'); // the stsd entry, not the ftyp brand
    expect(cleanMp4(new Uint8Array(codec))).toBeNull();
    const brand = Buffer.from(raw);
    brand.write('evil', 8, 'latin1');
    expect(cleanMp4(new Uint8Array(brand))).toBeNull();
    const size = Buffer.from(raw);
    const moov = size.indexOf('moov') - 4;
    size.writeUInt32BE(0x7fffffff, moov);
    expect(cleanMp4(new Uint8Array(size))).toBeNull();
    expect(cleanMp4(new TextEncoder().encode('%PDF-1.7 not a video at all'))).toBeNull();
    expect(cleanMp4(new Uint8Array(0))).toBeNull();
  });

  it('drops vendor trailers after the last box', () => {
    const raw = fx('fast.mp4');
    const withTail = new Uint8Array([...raw, ...new TextEncoder().encode('SEFTtrailer+37.7749')]);
    const out = cleanMp4(withTail)!;
    expect(out.length).toBe(raw.length);
    expect(has(out, 'SEFT')).toBe(false);
  });

  it('never throws on corrupted input (random mutations)', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (const n of ['gps.mp4', 'sub.mp4']) {
      const raw = fx(n);
      for (let i = 0; i < 400; i++) {
        const m = raw.slice(0, 1 + Math.floor(rnd() * raw.length));
        for (let k = 0; k < 8; k++) m[Math.floor(rnd() * m.length)] = Math.floor(rnd() * 256);
        expect(() => cleanMp4(m)).not.toThrow();
        const r = cleanMp4(m);
        if (r) expect(r.length).toBeLessThanOrEqual(m.length);
      }
    }
  });
});

describe('wire: videos', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { decodeWire, encodeWire } = require('@/features/messaging/protocol') as typeof import('@/features/messaging/protocol');
  const ID = 'AbCdEfGhIjKlMnOp';
  const video = { kind: 'video', blob: 'b'.repeat(36), key: 'k'.repeat(43), w: 320, h: 240, ms: 4000, size: 18008 };
  const dec = (body: object) => decodeWire(new TextEncoder().encode(JSON.stringify({ v: 1, t: 'msg', id: ID, body })));
  it('round-trips, with and without watch-once', () => {
    for (const body of [video, { ...video, views: 1 }]) {
      const w = { v: 1, t: 'msg', id: ID, body } as Parameters<typeof encodeWire>[0];
      expect(decodeWire(encodeWire(w))).toEqual(w);
    }
  });
  it('refuses bad sizes, lengths and view counts', () => {
    expect(dec({ ...video, size: 16 * 1024 * 1024 })).toBeNull();
    expect(dec({ ...video, ms: 11 * 60_000 })).toBeNull();
    expect(dec({ ...video, ms: 0 })).toBeNull();
    expect(dec({ ...video, w: 0 })).toBeNull();
    expect(dec({ ...video, views: 2 })).toBeNull();
    expect(dec({ ...video, blob: 7 })).toBeNull();
  });
});
