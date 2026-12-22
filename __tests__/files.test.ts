import { checkFile, cleanFileName, isTextMime, readableSize, MAX_FILE_BYTES } from '@/features/media/fileTypes';
import { decodeWire, encodeWire, type Wire } from '@/features/messaging/protocol';
import { strToU8 } from '@/features/messaging/utf8';

const b = (s: string) => strToU8(s);
const PDF = b('%PDF-1.7\n...');
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);

describe('file types are checked by name AND content', () => {
  it('accepts real documents', () => {
    expect(checkFile('report.pdf', PDF)?.mime).toBe('application/pdf');
    expect(checkFile('notes.TXT', b('hello ☾'))?.kind).toBe('text');
    expect(checkFile('sheet.xlsx', ZIP)?.kind).toBe('zipdoc');
  });
  it('refuses disguised, unsupported or oversized files', () => {
    expect(checkFile('evil.pdf', b('MZ\x90\x00 not a pdf'))).toBeNull();    // an .exe named .pdf
    expect(checkFile('evil.docx', PDF)).toBeNull();
    expect(checkFile('app.apk', ZIP)).toBeNull();                         // apps are never accepted
    expect(checkFile('page.html', b('<script>'))).toBeNull();
    expect(checkFile('bin.txt', new Uint8Array([0x68, 0, 0x69]))).toBeNull(); // NUL: not text
    expect(checkFile('bad.txt', new Uint8Array([0xff, 0xfe, 0x41]))).toBeNull(); // invalid UTF-8
    expect(checkFile('noext', PDF)).toBeNull();
    expect(checkFile('empty.pdf', new Uint8Array())).toBeNull();
    expect(checkFile('huge.txt', new Uint8Array(MAX_FILE_BYTES + 1).fill(0x61))).toBeNull();
    expect(isTextMime('application/pdf')).toBe(false);
  });
  it('cleans names: no paths, control or direction tricks, bounded length', () => {
    expect(cleanFileName('../../etc/passwd')).toBe('etcpasswd');
    expect(cleanFileName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
    expect(cleanFileName('a\u0000b\nc.txt')).toBe('abc.txt');
    expect(cleanFileName('   ')).toBe('file');
    const long = cleanFileName(`${'x'.repeat(200)}.pdf`);
    expect(long.length).toBe(80);
    expect(long.endsWith('.pdf')).toBe(true);
    expect(readableSize(1536)).toBe('2 KB');
  });
});

describe('wire: files', () => {
  const ID = 'AbCdEfGhIjKlMnOp';
  const file = { kind: 'file', blob: 'b'.repeat(36), key: 'k'.repeat(43), name: 'report.pdf', mime: 'application/pdf', size: 1234 };
  const dec = (body: object) => decodeWire(strToU8(JSON.stringify({ v: 1, t: 'msg', id: ID, body })));
  it('round-trips, with and without open-once', () => {
    for (const body of [file, { ...file, views: 1 }]) {
      const w = { v: 1, t: 'msg', id: ID, body } as Wire;
      expect(decodeWire(encodeWire(w))).toEqual(w);
    }
  });
  it('refuses unsafe names, unknown types, bad sizes and view counts', () => {
    expect(dec({ ...file, name: '../x.pdf' })).toBeNull();
    expect(dec({ ...file, name: 'x\u202Efdp.exe' })).toBeNull();
    expect(dec({ ...file, name: '' })).toBeNull();
    expect(dec({ ...file, mime: 'application/x-msdownload' })).toBeNull();
    expect(dec({ ...file, mime: 'text/html' })).toBeNull();
    expect(dec({ ...file, size: 0 })).toBeNull();
    expect(dec({ ...file, size: MAX_FILE_BYTES + 1 })).toBeNull();
    expect(dec({ ...file, size: 1.5 })).toBeNull();
    expect(dec({ ...file, views: 2 })).toBeNull();
  });
});
