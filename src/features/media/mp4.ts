/**
 * MP4 / 3GP / QuickTime cleaner and checker for shared videos (ADR-034).
 *
 * Phone videos carry metadata: GPS position (`©xyz` in `udta`), device make and model,
 * XMP (`uuid` boxes), creation times in `mvhd`/`tkhd`/`mdhd`, and sometimes whole
 * metadata tracks (camera motion, GPS) whose samples sit in `mdat`. This walks the box
 * tree with strict bounds and:
 *  - replaces every metadata box with a `free` box of the same size, all zeros, so no
 *    chunk offset moves and the video still plays;
 *  - zeroes creation and modification times;
 *  - turns tracks that aren't video or audio into `free` and zeroes their samples;
 *  - drops bytes after the last box (vendor trailers);
 *  - refuses anything else odd: bad sizes, deep nesting, fragmented files, codecs
 *    outside a short list, no video track.
 *
 * The receiver runs the same function on what it decrypts before the phone's player
 * sees it, so a hostile sender can't reach the platform parser with an arbitrary file.
 * It's a container check, not a decoder: the codec bitstream itself isn't re-encoded.
 */

export const MAX_VIDEO_BYTES = 15 * 1024 * 1024;

const BRANDS = new Set(['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4A ', 'mmp4', '3gp4', '3gp5', '3gp6', '3g2a', '3gg6', 'qt  ', 'heic', 'MSNV', 'dash']);
const VIDEO_CODECS = new Set(['avc1', 'avc3', 'hvc1', 'hev1', 'mp4v', 'vp09', 'av01', 's263']);
const AUDIO_CODECS = new Set(['mp4a', 'samr', 'sawb', 'Opus', 'ac-3', 'ec-3']);

/** Boxes kept as they are, per parent ('' = top level). Anything else becomes `free`. */
const KEEP: Record<string, Set<string>> = {
  '': new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'pdin']),
  moov: new Set(['mvhd', 'trak', 'iods', 'free', 'skip']),
  trak: new Set(['tkhd', 'mdia', 'edts', 'tref', 'tapt', 'free', 'skip']),
  edts: new Set(['elst']),
  mdia: new Set(['mdhd', 'hdlr', 'minf', 'elng']),
  minf: new Set(['vmhd', 'smhd', 'nmhd', 'gmhd', 'dinf', 'stbl', 'hdlr']),
  dinf: new Set(['dref']),
  stbl: new Set(['stsd', 'stts', 'ctts', 'cslg', 'stss', 'stps', 'sdtp', 'stsc', 'stsz', 'stz2', 'stco', 'co64', 'sgpd', 'sbgp', 'subs', 'saiz', 'saio']),
};
/** Containers walked into (their children are checked against KEEP). */
const CONTAINERS = new Set(['moov', 'trak', 'edts', 'mdia', 'minf', 'dinf', 'stbl']);
/** Fragmented MP4: not what a phone camera writes, and much harder to check. Refused. */
const FRAGMENTED = new Set(['moof', 'mfra', 'mvex', 'styp', 'sidx', 'ssix', 'emsg']);

const MAX_DEPTH = 10;
const MAX_BOXES = 20_000;

type Box = { type: string; start: number; body: number; end: number };

class Bad extends Error {}
const bad = (why: string): never => { throw new Bad(why); };

const u32 = (b: Uint8Array, at: number) => {
  if (at < 0 || at + 4 > b.length) bad('short');
  return ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
};
const fourcc = (b: Uint8Array, at: number) => {
  if (at + 4 > b.length) bad('short');
  return String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);
};

/** Boxes in [from, to). At the top level, an unparseable tail returns `tail` (dropped). */
function boxes(b: Uint8Array, from: number, to: number, top: boolean): { list: Box[]; tail: number } {
  const list: Box[] = [];
  let at = from;
  while (at < to) {
    if (to - at < 8) { if (top) return { list, tail: at }; bad('short box'); }
    let size = u32(b, at);
    const type = fourcc(b, at + 4);
    let body = at + 8;
    if (size === 1) {
      if (to - at < 16) bad('short box');
      const hi = u32(b, at + 8);
      if (hi > 0x1fffff) bad('huge');
      size = hi * 2 ** 32 + u32(b, at + 12);
      body = at + 16;
    } else if (size === 0) {
      if (!top) bad('open box');
      size = to - at;
    }
    if (!/^[\x20-\x7e©]{4}$/.test(type) || size < body - at || at + size > to) {
      if (top && list.length) return { list, tail: at }; // vendor trailer after the last box
      bad('bad box');
    }
    list.push({ type, start: at, body, end: at + size });
    at += size;
  }
  return { list, tail: to };
}

/** Replace with a same-size `free` box of zeros: offsets elsewhere don't move. */
function blank(out: Uint8Array, x: Box) {
  out.fill(0, x.start + 4, x.end);
  out.set([0x66, 0x72, 0x65, 0x65], x.start + 4); // 'free'
  if (x.body - x.start === 16) { // keep the 64-bit size form intact
    out.set([0, 0, 0, 1], x.start);
    const size = x.end - x.start;
    const hi = Math.floor(size / 2 ** 32), lo = size >>> 0;
    out.set([hi >>> 24, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255, lo >>> 24, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255], x.start + 8);
  }
}

/** Creation and modification times in mvhd / tkhd / mdhd (full boxes). */
function zeroTimes(out: Uint8Array, x: Box) {
  const v = out[x.body];
  const len = v === 1 ? 16 : 8;
  if (v !== 0 && v !== 1) bad('box version');
  if (x.body + 4 + len > x.end) bad('short header');
  out.fill(0, x.body + 4, x.body + 4 + len);
}

function child(b: Uint8Array, parent: Box, type: string): Box | undefined {
  return boxes(b, parent.body, parent.end, false).list.find((x) => x.type === type);
}

/** Byte ranges of a track's samples, from stsc + stsz + stco/co64. */
function sampleRanges(b: Uint8Array, stbl: Box): [number, number][] {
  const stsc = child(b, stbl, 'stsc'), stsz = child(b, stbl, 'stsz');
  const stco = child(b, stbl, 'stco') ?? child(b, stbl, 'co64');
  if (!stsc || !stsz || !stco) return bad('no sample table');
  const chunks = u32(b, stco.body + 4);
  const wide = stco.type === 'co64';
  if (stco.body + 8 + chunks * (wide ? 8 : 4) > stco.end || chunks > 1_000_000) bad('stco');
  const offset = (i: number) => (wide ? u32(b, stco.body + 8 + i * 8) * 2 ** 32 + u32(b, stco.body + 12 + i * 8) : u32(b, stco.body + 8 + i * 4));
  const uniform = u32(b, stsz.body + 4), count = u32(b, stsz.body + 8);
  if (count > 5_000_000 || (!uniform && stsz.body + 12 + count * 4 > stsz.end)) bad('stsz');
  const sizeOf = (i: number) => (uniform || u32(b, stsz.body + 12 + i * 4));
  const runs = u32(b, stsc.body + 4);
  if (stsc.body + 8 + runs * 12 > stsc.end) bad('stsc');
  const out: [number, number][] = [];
  let sample = 0;
  for (let r = 0; r < runs; r++) {
    const first = u32(b, stsc.body + 8 + r * 12) - 1;
    const per = u32(b, stsc.body + 12 + r * 12);
    const last = r + 1 < runs ? u32(b, stsc.body + 8 + (r + 1) * 12) - 1 : chunks;
    if (first < 0 || last > chunks || last < first || per > 1_000_000) bad('stsc run');
    for (let c = first; c < last; c++) {
      let at = offset(c);
      for (let k = 0; k < per && sample < count; k++, sample++) {
        const n = sizeOf(sample);
        out.push([at, at + n]);
        at += n;
      }
    }
  }
  return out;
}

type Ctx = { b: Uint8Array; out: Uint8Array; seen: number; video: number; zero: [number, number][] };

function walk(c: Ctx, parent: string, from: number, to: number, depth: number) {
  if (depth > MAX_DEPTH) bad('too deep');
  for (const x of boxes(c.b, from, to, false).list) {
    if (++c.seen > MAX_BOXES) bad('too many boxes');
    if (FRAGMENTED.has(x.type)) bad('fragmented');
    if (!KEEP[parent]!.has(x.type)) { blank(c.out, x); continue; }
    if (x.type === 'mvhd' || x.type === 'tkhd' || x.type === 'mdhd') zeroTimes(c.out, x);
    if (x.type === 'trak') { track(c, x, depth); continue; }
    if (CONTAINERS.has(x.type)) walk(c, x.type, x.body, x.end, depth + 1);
  }
}

function track(c: Ctx, trak: Box, depth: number) {
  const mdia = child(c.b, trak, 'mdia');
  const hdlr = mdia && child(c.b, mdia, 'hdlr');
  const stbl = mdia && (() => { const minf = child(c.b, mdia, 'minf'); return minf && child(c.b, minf, 'stbl'); })();
  if (!mdia || !hdlr || !stbl) return bad('incomplete track');
  const handler = fourcc(c.b, hdlr.body + 8);
  if (handler !== 'vide' && handler !== 'soun') {
    // A metadata, text or timecode track: removed, and its samples zeroed.
    c.zero.push(...sampleRanges(c.b, stbl));
    blank(c.out, trak);
    return;
  }
  const stsd = child(c.b, stbl, 'stsd');
  if (!stsd) return bad('no stsd');
  const n = u32(c.b, stsd.body + 4);
  const entries = boxes(c.b, stsd.body + 8, stsd.end, false).list;
  if (n < 1 || entries.length !== n) bad('stsd entries');
  const allowed = handler === 'vide' ? VIDEO_CODECS : AUDIO_CODECS;
  for (const e of entries) if (!allowed.has(e.type)) bad(`codec ${e.type}`);
  if (handler === 'vide') c.video++;
  walk(c, 'trak', trak.body, trak.end, depth + 1);
}

/**
 * The cleaned video, or null if it isn't one SKY sends. The result is a new array.
 * `cleanMp4(cleanMp4(x))` gives the same bytes (the receiver's check is a no-op on
 * what an honest sender made).
 */
export function cleanMp4(input: Uint8Array): Uint8Array | null {
  try {
    if (input.length < 16 || input.length > MAX_VIDEO_BYTES) return null;
    const { list, tail } = boxes(input, 0, input.length, true);
    const ftyp = list[0];
    if (ftyp?.type !== 'ftyp' || ftyp.end - ftyp.body < 8) return null;
    if (!BRANDS.has(fourcc(input, ftyp.body))) return null;
    const out = input.slice(0, tail);
    const c: Ctx = { b: input, out, seen: list.length, video: 0, zero: [] };
    let moov = 0, mdat = 0;
    for (const x of list) {
      if (FRAGMENTED.has(x.type)) return null;
      if (x.type === 'moov') { moov++; walk(c, 'moov', x.body, x.end, 1); continue; }
      if (x.type === 'mdat') { mdat++; continue; }
      if (!KEEP['']!.has(x.type)) blank(out, x);
    }
    if (moov !== 1 || mdat < 1 || c.video < 1) return null;
    // Samples of removed tracks: they must lie inside an mdat.
    const mdats = list.filter((x) => x.type === 'mdat');
    for (const [s, e] of c.zero) {
      if (e < s || !mdats.some((m) => s >= m.body && e <= m.end)) return null;
      out.fill(0, s, e);
    }
    return out;
  } catch (e) {
    if (e instanceof Bad) return null;
    throw e;
  }
}

/** Width and height from the first video track's tkhd (16.16 fixed point), if present. */
export function videoSize(b: Uint8Array): { w: number; h: number } | null {
  try {
    const moov = boxes(b, 0, b.length, true).list.find((x) => x.type === 'moov');
    if (!moov) return null;
    for (const t of boxes(b, moov.body, moov.end, false).list.filter((x) => x.type === 'trak')) {
      const mdia = child(b, t, 'mdia'), hdlr = mdia && child(b, mdia, 'hdlr');
      if (!hdlr || fourcc(b, hdlr.body + 8) !== 'vide') continue;
      const tkhd = child(b, t, 'tkhd');
      if (!tkhd) return null;
      const at = tkhd.end - 8;
      const w = Math.round(u32(b, at) / 65536), h = Math.round(u32(b, at + 4) / 65536);
      return w > 0 && h > 0 && w <= 8192 && h <= 8192 ? { w, h } : null;
    }
    return null;
  } catch {
    return null;
  }
}
