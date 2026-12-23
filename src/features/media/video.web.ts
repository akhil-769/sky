/** Videos on the web: picked with the browser's file input, played from in-memory Blob URLs. */
import * as ImagePicker from 'expo-image-picker';
import { cleanMp4, MAX_VIDEO_BYTES, videoSize } from './mp4';

export { MAX_VIDEO_BYTES };
export const MAX_VIDEO_MS = 10 * 60_000;
export type PreparedVideo = { bytes: Uint8Array; w: number; h: number; ms: number };

export async function pickVideo(): Promise<PreparedVideo | null> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['videos'], allowsMultipleSelection: false });
  if (r.canceled || !r.assets?.[0]) return null;
  const a = r.assets[0];
  const raw = new Uint8Array(await (await fetch(a.uri)).arrayBuffer());
  if (a.uri.startsWith('blob:')) URL.revokeObjectURL(a.uri);
  return prepare(raw, a.duration ?? 0, a.width, a.height);
}

export function prepare(raw: Uint8Array, ms: number, w: number, h: number): PreparedVideo {
  if (raw.length > MAX_VIDEO_BYTES) throw new Error('video_too_big');
  const bytes = cleanMp4(raw);
  raw.fill(0);
  if (!bytes) throw new Error('video_unsupported');
  const size = videoSize(bytes) ?? { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
  return { bytes, w: size.w, h: size.h, ms: Math.min(MAX_VIDEO_MS, Math.max(1, Math.round(ms))) };
}

export function purgeVideos() {}

export type VideoFile = { uri: string; dispose: () => void };

export function videoFile(_id: string, data: Uint8Array): VideoFile {
  const uri = URL.createObjectURL(new Blob([data as BlobPart], { type: 'video/mp4' }));
  return { uri, dispose: () => URL.revokeObjectURL(uri) };
}
