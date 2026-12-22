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
import { strFromU8 } from '@/features/messaging/utf8';

/** Under the relay's 16 MiB attachment limit, with room for encryption. */
export const MAX_FILE_BYTES = 15 * 1024 * 1024;

const TYPES: Record<string, { mime: string; kind: 'pdf' | 'text' | 'zipdoc' }> = {
  pdf: { mime: 'application/pdf', kind: 'pdf' },
  txt: { mime: 'text/plain', kind: 'text' },
  md: { mime: 'text/markdown', kind: 'text' },
  csv: { mime: 'text/csv', kind: 'text' },
  json: { mime: 'application/json', kind: 'text' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'zipdoc' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'zipdoc' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'zipdoc' },
  odt: { mime: 'application/vnd.oasis.opendocument.text', kind: 'zipdoc' },
  ods: { mime: 'application/vnd.oasis.opendocument.spreadsheet', kind: 'zipdoc' },
  odp: { mime: 'application/vnd.oasis.opendocument.presentation', kind: 'zipdoc' },
};
export const FILE_MIMES = Object.values(TYPES).map((t) => t.mime);
const BIDI_CTRL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff/\\:*?"<>|]/g;

/** A file name safe to show and to write: no paths, controls or direction tricks. */
export function cleanFileName(raw: string): string {
  const s = raw.normalize('NFC').replace(BIDI_CTRL, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  if (!s) return 'file';
  if (s.length <= 80) return s;
  const dot = s.lastIndexOf('.');
  const ext = dot > 0 && s.length - dot <= 6 ? s.slice(dot) : '';
  return s.slice(0, 80 - ext.length) + ext;
}

const extOf = (name: string) => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : ''; };

function isUtf8Text(b: Uint8Array): boolean {
  if (b.includes(0)) return false;
  try { strFromU8(b); return true; } catch { return false; }
}

/** The type a file really is, judged by its name AND its first bytes. Null = not supported. */
export function checkFile(name: string, b: Uint8Array): { mime: string; kind: 'pdf' | 'text' | 'zipdoc' } | null {
  const t = TYPES[extOf(name)];
  if (!t || b.length === 0 || b.length > MAX_FILE_BYTES) return null;
  if (t.kind === 'pdf') return b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d ? t : null; // %PDF-
  if (t.kind === 'zipdoc') return b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04 ? t : null; // PK\3\4
  return isUtf8Text(b) ? t : null;
}

export const isTextMime = (mime: string) => Object.values(TYPES).some((t) => t.mime === mime && t.kind === 'text');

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

export const readableSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
