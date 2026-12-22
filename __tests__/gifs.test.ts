import { sniffAnimated } from '@/features/media/gifs';
import { decodeWire, encodeWire, type Wire } from '@/features/messaging/protocol';
import { strToU8 } from '@/features/messaging/utf8';
import { toDataUri } from '@/features/media/mediaMemory';

const ID = 'abcdefghijklmnop1234';
const BLOB = '0b2d6f2c-5a7e-4c1b-9a64-2f0c1e9d8a77';

it('accepts only real GIF or WebP bytes', () => {
  expect(sniffAnimated(new TextEncoder().encode('GIF89a....'))).toBe('image/gif');
  expect(sniffAnimated(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('image/webp');
  expect(sniffAnimated(new TextEncoder().encode('<html><script>'))).toBeNull();
  expect(sniffAnimated(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
});

it('GIF messages round-trip and junk is refused', () => {
  const ok: Wire = { v: 1, t: 'msg', id: ID, body: { kind: 'gif', blob: BLOB, key: 'k'.repeat(43), w: 200, h: 150, mime: 'image/gif' } };
  expect(decodeWire(encodeWire(ok))).toEqual(ok);
  for (const body of [
    { kind: 'gif', blob: BLOB, key: 'k', w: 200, h: 150, mime: 'text/html' },
    { kind: 'gif', blob: BLOB, key: 'k', w: 0, h: 150, mime: 'image/gif' },
    { kind: 'gif', blob: BLOB, key: 'k', w: 4096, h: 150, mime: 'image/gif' },
    { kind: 'gif', url: 'https://tracker.example/x.gif', w: 200, h: 150, mime: 'image/gif' }, // never a link
  ]) expect(decodeWire(strToU8(JSON.stringify({ v: 1, t: 'msg', id: ID, body })))).toBeNull();
});

it('data URIs carry the right type', () => {
  expect(toDataUri(new Uint8Array([0x47]), 'image/gif').startsWith('data:image/gif;base64,')).toBe(true);
});
