/**
 * Picking a video to send, and playing a received one (ADR-034).
 * - The system picker: no permission, SKY sees only the video chosen.
 * - Location, device and capture-time metadata removed (mp4.ts), and anything that
 *   isn't a plain phone video refused, before it's encrypted.
 * - The picker's copy is deleted at once. To play a received video, the decrypted
 *   bytes go to SKY's private cache only while it plays, then they're deleted.
 */
import * as ImagePicker from 'expo-image-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { cleanMp4, MAX_VIDEO_BYTES, videoSize } from './mp4';

export { MAX_VIDEO_BYTES };
export const MAX_VIDEO_MS = 10 * 60_000;
export type PreparedVideo = { bytes: Uint8Array; w: number; h: number; ms: number };

/** Null if cancelled. Throws `video_too_big` or `video_unsupported`. */
export async function pickVideo(): Promise<PreparedVideo | null> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['videos'], allowsEditing: false, allowsMultipleSelection: false, base64: false, exif: false, videoMaxDuration: MAX_VIDEO_MS / 1000 });
  if (r.canceled || !r.assets?.[0]) return null;
  const a = r.assets[0];
  const f = new File(a.uri);
  try {
    if ((f.size ?? 0) > MAX_VIDEO_BYTES) throw new Error('video_too_big');
    return prepare(await f.bytes(), a.duration ?? 0, a.width, a.height);
  } finally {
    try { if (f.exists) f.delete(); } catch { /* the picker's copy is already gone */ }
  }
}

export function prepare(raw: Uint8Array, ms: number, w: number, h: number): PreparedVideo {
  if (raw.length > MAX_VIDEO_BYTES) throw new Error('video_too_big');
  const bytes = cleanMp4(raw);
  raw.fill(0);
  if (!bytes) throw new Error('video_unsupported');
  const size = videoSize(bytes) ?? { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
  return { bytes, w: size.w, h: size.h, ms: Math.min(MAX_VIDEO_MS, Math.max(1, Math.round(ms))) };
}

const playDir = () => new Directory(Paths.cache, 'sky-video');

/** Leftovers from a crash mid-playback. */
export function purgeVideos() {
  try { const d = playDir(); if (d.exists) d.delete(); } catch { /* nothing to remove */ }
}

export type VideoFile = { uri: string; dispose: () => void };

export function videoFile(id: string, data: Uint8Array): VideoFile {
  const d = playDir();
  if (!d.exists) d.create();
  const f = new File(d, `${id.replace(/[^A-Za-z0-9_-]/g, '')}.mp4`);
  if (f.exists) f.delete();
  f.create();
  f.write(data);
  data.fill(0);
  return { uri: f.uri, dispose: () => { try { if (f.exists) f.delete(); } catch { /* already gone */ } } };
}
