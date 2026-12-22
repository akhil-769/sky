/**
 * SKY Camera editor model: layers over a photo, kept as plain data so it can be
 * tested and undone. Positions are fractions of the canvas (0..1), so the same
 * edit renders identically at preview size and at full capture size.
 */
export type LayerBase = { id: string; x: number; y: number; scale: number; rot: number; flip: boolean };
export type Layer =
  | (LayerBase & { type: 'avatar'; expression: string })
  | (LayerBase & { type: 'sticker'; stickerId: string })
  | (LayerBase & { type: 'text'; text: string; colour: string });
export type Stroke = { colour: string; width: number; points: { x: number; y: number }[] };
export type Edit = { layers: Layer[]; strokes: Stroke[] };

export const EMPTY: Edit = { layers: [], strokes: [] };
export const MAX_LAYERS = 20;
export const MAX_TEXT = 80;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Placement presets for the SKY Self layer. */
export const PRESETS = {
  'bottom-left': { x: 0.24, y: 0.78, scale: 1 },
  'bottom-right': { x: 0.76, y: 0.78, scale: 1 },
  centre: { x: 0.5, y: 0.55, scale: 1.3 },
  peek: { x: 0.85, y: 0.9, scale: 0.8 },
} as const;
export type Preset = keyof typeof PRESETS;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type NewLayer = DistributiveOmit<Layer, keyof LayerBase> & Partial<LayerBase>;

export function addLayer(e: Edit, l: NewLayer, id: string): Edit {
  if (e.layers.length >= MAX_LAYERS) return e;
  const base: LayerBase = { id, x: 0.5, y: 0.5, scale: 1, rot: 0, flip: false };
  const layer = { ...base, ...l, id } as Layer;
  if (layer.type === 'text') layer.text = layer.text.slice(0, MAX_TEXT);
  return { ...e, layers: [...e.layers, normalise(layer)] };
}

export function updateLayer(e: Edit, id: string, patch: Partial<LayerBase> & { expression?: string; text?: string }): Edit {
  return { ...e, layers: e.layers.map((l) => (l.id === id ? normalise({ ...l, ...patch } as Layer) : l)) };
}

export const removeLayer = (e: Edit, id: string): Edit => ({ ...e, layers: e.layers.filter((l) => l.id !== id) });

export function toFront(e: Edit, id: string): Edit {
  const l = e.layers.find((x) => x.id === id);
  if (!l || e.layers[e.layers.length - 1]?.id === id) return e;
  return { ...e, layers: [...e.layers.filter((x) => x.id !== id), l] };
}

export const applyPreset = (e: Edit, id: string, p: Preset): Edit => updateLayer(e, id, { ...PRESETS[p], rot: 0 });

export function addStroke(e: Edit, s: Stroke): Edit {
  if (s.points.length < 2) return e;
  const points = s.points.slice(0, 400).map((p) => ({ x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1) }));
  return { ...e, strokes: [...e.strokes.slice(-49), { ...s, points }] };
}

/** Keeps layers on the canvas and at sensible sizes, whatever the gestures did. */
function normalise<L extends Layer>(l: L): L {
  return { ...l, x: clamp(l.x, 0, 1), y: clamp(l.y, 0, 1), scale: clamp(l.scale, 0.3, 4), rot: ((l.rot % 360) + 360) % 360 };
}

/** An SVG path for a stroke at a given canvas size. */
export function strokePath(s: Stroke, w: number, h: number): string {
  return s.points.map((p, i) => `${i ? 'L' : 'M'}${(p.x * w).toFixed(1)} ${(p.y * h).toFixed(1)}`).join(' ');
}

/** Undo history: at most 30 steps. */
export type History = { past: Edit[]; now: Edit };
/** A step that changes nothing (a tap, a drag back to the same spot) isn't an undo step. */
export const commit = (h: History, next: Edit): History =>
  (next === h.now || JSON.stringify(next) === JSON.stringify(h.now) ? h : { past: [...h.past.slice(-29), h.now], now: next });
/** Change the edit as part of the step in progress (no undo entry of its own). */
export const amend = (h: History, next: Edit): History => ({ ...h, now: next });
export const undo = (h: History): History => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1]! } : h);
