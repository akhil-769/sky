/**
 * The audio container type travels *inside* the encrypted blob as a short
 * header line, so the server only ever sees opaque bytes.
 */
import { strFromU8, strToU8 } from '@/features/messaging/utf8';

const EXT = /^(m4a|webm|ogg|wav)$/;

export function packVoice(ext: string, audio: Uint8Array): Uint8Array {
  const e = EXT.test(ext) ? ext : 'm4a';
  const head = strToU8(e + '\n');
  const out = new Uint8Array(head.length + audio.length);
  out.set(head, 0);
  out.set(audio, head.length);
  return out;
}

export function unpackVoice(data: Uint8Array): { ext: string; audio: Uint8Array } | null {
  const nl = data.subarray(0, 8).indexOf(10);
  if (nl < 0) return null;
  const ext = strFromU8(data.subarray(0, nl));
  if (!EXT.test(ext)) return null;
  return { ext, audio: data.subarray(nl + 1) };
}

export function extOf(uri: string): string {
  const m = /\.([a-z0-9]{2,5})(?:\?|$)/i.exec(uri);
  return m && EXT.test(m[1]!.toLowerCase()) ? m[1]!.toLowerCase() : 'm4a';
}
