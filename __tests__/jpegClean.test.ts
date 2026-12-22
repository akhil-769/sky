import { hasJpegMetadata, stripJpegMetadata } from '@/features/media/jpegClean';

const seg = (marker: number, payload: number[] | Uint8Array) => {
  const p = Array.from(payload);
  const len = p.length + 2;
  return [0xff, marker, len >> 8, len & 0xff, ...p];
};
const text = (s: string) => Array.from(new TextEncoder().encode(s));
const SCAN = [0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78]; // entropy data with stuffing and a restart marker

function jpeg(...segments: number[][]) {
  return new Uint8Array([0xff, 0xd8, ...segments.flat(), ...seg(0xda, [1, 1, 0, 0, 63, 0]), ...SCAN, 0xff, 0xd9]);
}

describe('JPEG metadata stripping', () => {
  const dqt = seg(0xdb, new Array(65).fill(1));
  const sof = seg(0xc0, [8, 0, 16, 0, 16, 1, 1, 0x11, 0]);
  const exif = seg(0xe1, text('Exif\0\0GPSLatitude 52.37 N; Model: Pixel 9; DateTimeOriginal 2026:12:22'));
  const xmp = seg(0xe1, text('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS</x:xmpmeta>'));
  const icc = seg(0xe2, text('ICC_PROFILE\0...'));
  const jfxx = seg(0xe0, text('JFXX\0thumbnail-bytes'));
  const com = seg(0xfe, text('taken at home'));

  it('removes EXIF, XMP, ICC, thumbnails and comments, and keeps the image', () => {
    const input = jpeg(exif, jfxx, dqt, xmp, icc, com, sof);
    expect(hasJpegMetadata(input)).toBe(true);
    const out = stripJpegMetadata(input)!;
    expect(out).not.toBeNull();
    expect(hasJpegMetadata(out)).toBe(false);
    const s = new TextDecoder('latin1').decode(out);
    for (const leak of ['GPS', 'Pixel', '2026', 'Exif', 'xmpmeta', 'ICC', 'thumbnail', 'home']) expect(s).not.toContain(leak);
    // Structure: SOI, JFIF, tables, frame, scan data unchanged, EOI.
    expect([out[0], out[1], out[2], out[3]]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(s).toContain(new TextDecoder('latin1').decode(new Uint8Array(dqt)));
    expect(s).toContain(new TextDecoder('latin1').decode(new Uint8Array(SCAN)));
    expect([out[out.length - 2], out[out.length - 1]]).toEqual([0xff, 0xd9]);
    // Idempotent.
    expect(stripJpegMetadata(out)).toEqual(out);
  });

  it('refuses anything that is not a well-formed JPEG', () => {
    const good = jpeg(exif, dqt, sof);
    expect(stripJpegMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull(); // PNG
    expect(stripJpegMetadata(good.slice(0, 20))).toBeNull(); // truncated segment
    expect(stripJpegMetadata(good.slice(0, good.length - 2))).toBeNull(); // no EOI
    const badLen = good.slice(); badLen[5] = 0xff; // segment longer than the file
    expect(stripJpegMetadata(badLen)).toBeNull();
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0x00, 0x00]))).toBeNull();
  });
});

it('recognises only real JPEG data', () => {
  const { isJpeg } = jest.requireActual('@/features/media/jpegClean') as typeof import('@/features/media/jpegClean');
  expect(isJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe(true);
  for (const bad of [[0x47, 0x49, 0x46, 0x38], [0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8], []]) expect(isJpeg(new Uint8Array(bad))).toBe(false);
});
