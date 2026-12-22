/**
 * Documents: picking, checking, and opening, for the Vault and for file messages.
 *
 * - The system document picker (no storage permission): SKY sees only the file chosen.
 *   The picker's cached copy is read into memory and deleted at once.
 * - Only document types SKY supports, checked by their contents, not just the name:
 *   PDF, plain text (UTF-8), Office / OpenDocument files. No apps, scripts or archives.
 * - Opening: text is shown inside SKY. Anything else needs the system viewer, so a
 *   temporary copy is written to SKY's private cache, shown (iOS: Quick Look inside
 *   SKY; Android: another app chosen by the person), and deleted when SKY is back
 *   in front, or at the next launch at the latest.
 */
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { AppState } from 'react-native';

import { MAX_FILE_BYTES, FILE_MIMES, checkFile, cleanFileName, isTextMime, readableSize } from './fileTypes';
export { MAX_FILE_BYTES, FILE_MIMES, checkFile, cleanFileName, isTextMime, readableSize };

export type PickedFile = { name: string; mime: string; bytes: Uint8Array };

/** Null if cancelled. Throws 'file_too_big' or 'file_type' for files SKY won't take. */
export async function pickDocument(): Promise<PickedFile | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: FILE_MIMES, copyToCacheDirectory: true, multiple: false });
  if (r.canceled || !r.assets?.[0]) return null;
  const asset = r.assets[0];
  const f = new File(asset.uri);
  try {
    if ((asset.size ?? f.size) > MAX_FILE_BYTES) throw new Error('file_too_big');
    const bytes = await f.bytes();
    const name = cleanFileName(asset.name);
    const t = checkFile(name, bytes);
    if (!t) throw new Error(bytes.length > MAX_FILE_BYTES ? 'file_too_big' : 'file_type');
    return { name, mime: t.mime, bytes };
  } finally {
    try { if (f.exists) f.delete(); } catch { /* the picker's copy is already gone */ }
  }
}

const openDir = () => new Directory(Paths.cache, 'sky-open');

/** Delete every temporary copy made for viewing. Called at launch and when SKY is back in front. */
export function purgeOpened() {
  try { const d = openDir(); if (d.exists) d.delete(); } catch { /* nothing to remove */ }
}

/** Show a decrypted document with the system viewer, then remove the copy. */
export async function openDocument(bytes: Uint8Array, name: string, mime: string) {
  const d = openDir();
  if (!d.exists) d.create({ intermediates: true });
  const f = new File(d, cleanFileName(name));
  if (f.exists) f.delete();
  f.create();
  await f.write(bytes);
  const sub = AppState.addEventListener('change', (s) => { if (s === 'active') { sub.remove(); setTimeout(purgeOpened, 1500); } });
  await File.preview(f, { title: name, mimeType: mime });
}

