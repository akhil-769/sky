/**
 * "Build from a selfie", deliberately simple: it suggests a skin tone and a hair
 * colour from the colours in two fixed regions of a small (96 px) copy of the
 * photo, which the person lines up inside a guide. No face detection, no face
 * geometry, no biometric template, no model. Everything runs on the phone, the
 * photo is never uploaded, and every suggestion is only a suggestion.
 */
import { decode } from 'jpeg-js';
import { HAIR_COLORS, SKIN_TONES } from './config';

export type SelfieSuggestion = { skin: number | null; hairColor: number | null };

type RGB = [number, number, number];

/** sRGB → CIE Lab (D65), for perceptual colour distance. */
export function toLab([r, g, b]: RGB): RGB {
  const lin = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const hexRgb = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const dist = (a: RGB, b: RGB) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function nearest(c: RGB, palette: readonly string[]): { index: number; distance: number } {
  const lab = toLab(c);
  let best = { index: 0, distance: Infinity };
  palette.forEach((h, i) => { const d = dist(lab, toLab(hexRgb(h))); if (d < best.distance) best = { index: i, distance: d }; });
  return best;
}

/** Per-channel median of a rectangular region (fractions of the image), ignoring glare and deep shadow. */
export function regionMedian(px: Uint8Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number): RGB | null {
  const rs: number[] = [], gs: number[] = [], bs: number[] = [];
  for (let y = Math.floor(y0 * h); y < Math.ceil(y1 * h); y++) {
    for (let x = Math.floor(x0 * w); x < Math.ceil(x1 * w); x++) {
      const i = (y * w + x) * 4;
      const r = px[i]!, g = px[i + 1]!, b = px[i + 2]!;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      // Skip near-white glare and near-black shadow only. (Testing on one channel, e.g.
      // max > 250, would throw away the lightest skin tones, whose red channel is 255.)
      if (min > 245 || max < 8) continue;
      rs.push(r); gs.push(g); bs.push(b);
    }
  }
  if (rs.length < 12) return null;
  const med = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1]!;
  return [med(rs), med(gs), med(bs)];
}

/** The guide: face in the oval (cheeks/forehead band), hair just above it. */
export const FACE_REGION = [0.38, 0.42, 0.62, 0.6] as const;
export const HAIR_REGION = [0.36, 0.1, 0.64, 0.2] as const;

export function suggestFromPixels(px: Uint8Array, w: number, h: number): SelfieSuggestion {
  const face = regionMedian(px, w, h, ...FACE_REGION);
  const hair = regionMedian(px, w, h, ...HAIR_REGION);
  const skin = face ? nearest(face, SKIN_TONES) : null;
  let hairColor: number | null = null;
  if (hair) {
    const n = nearest(hair, HAIR_COLORS);
    // A close match to a hair colour is suggested even when it's near the skin colour:
    // dark skin and dark hair are often close, and skipping those would fail darker-skinned
    // people systematically. Weaker matches that look like the face (no hair, shaved, a hat
    // in skin tones) are skipped.
    const likeFace = face ? dist(toLab(hair), toLab(face)) < 12 : false;
    if (n.distance < 8 || (!likeFace && n.distance < 40)) hairColor = n.index;
  }
  return { skin: skin && skin.distance < 30 ? skin.index : null, hairColor };
}

/** From a small JPEG (photo.ts output at 96 px). The bytes are not kept. */
export function suggestFromJpeg(jpeg: Uint8Array): SelfieSuggestion {
  const img = decode(jpeg, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 1, maxMemoryUsageInMB: 32 });
  return suggestFromPixels(img.data, img.width, img.height);
}
