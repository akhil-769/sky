/**
 * Picking and preparing a photo to send.
 * - The system photo picker: no permission, SKY sees only the one picture chosen.
 * - Re-encoded as JPEG (at most 2048 px on the long side), then every metadata
 *   segment is removed (jpegClean.ts): no GPS, device or time stamps leave the phone.
 * - Temporary files (the picker's copy, the re-encoded file) are deleted at once;
 *   from here on the photo exists only in memory until it is encrypted.
 */
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { File } from 'expo-file-system';
import { fromB64url } from '@/lib/b64';
import { stripJpegMetadata } from './jpegClean';

const MAX_SIDE = 2048;
/** Under the relay's 2 MiB blob limit with room for encryption overhead. */
export const MAX_PHOTO_BYTES = 1_900_000;

const drop = (uri: string | undefined) => {
  if (!uri) return;
  try { const f = new File(uri); if (f.exists) f.delete(); } catch { /* not a file we own, or gone */ }
};
const b64 = (s: string) => fromB64url(s.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'));

export type PreparedPhoto = { bytes: Uint8Array; w: number; h: number };

/** Null if the person cancelled. Throws if the picture can't be prepared safely. */
export async function pickPhoto(maxSide = MAX_SIDE): Promise<PreparedPhoto | null> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: false, quality: 1, exif: false, base64: false, allowsMultipleSelection: false });
  if (r.canceled || !r.assets?.[0]) return null;
  const asset = r.assets[0];
  try {
    const scale = Math.min(1, maxSide / Math.max(asset.width || maxSide, asset.height || maxSide));
    for (const compress of [0.82, 0.7, 0.55, 0.4]) {
      const ctx = ImageManipulator.manipulate(asset.uri);
      if (scale < 1) ctx.resize({ width: Math.round(asset.width * scale), height: Math.round(asset.height * scale) });
      const img = await ctx.renderAsync();
      const out = await img.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
      drop(out.uri);
      const clean = out.base64 ? stripJpegMetadata(b64(out.base64)) : null;
      if (!clean) throw new Error('photo_unreadable');
      if (clean.length <= MAX_PHOTO_BYTES) return { bytes: clean, w: out.width, h: out.height };
    }
    throw new Error('photo_too_big');
  } finally {
    drop(asset.uri);
  }
}
