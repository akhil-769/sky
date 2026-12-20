/**
 * SKY Self avatar configuration.
 *
 * An avatar is a tiny JSON config rendered on-device: no images, no face
 * data. Configs received from other people are UNTRUSTED: always pass them
 * through `sanitizeAvatar` before rendering.
 */
import { randomInt, type RandomBytes } from '@/lib/random';

export const SKIN_TONES = [
  '#FFE3CC', '#F8D0B0', '#EFBD96', '#E2A67B', '#D09166', '#BC7B50',
  '#A66940', '#8C5532', '#744428', '#5C3420', '#472818', '#362013',
] as const;

export const HAIR_COLORS = [
  '#17161D', '#3A2418', '#6A4127', '#9B3C1F', '#E6C066', '#B7B6C0',
  '#EEEDF3', '#FF5FA2', '#C8FF2E', '#2E5BFF', '#C9B8FF',
] as const;

export const OUTFIT_COLORS = [
  '#2E5BFF', '#5B2BD9', '#C8FF2E', '#FF5FA2', '#C9B8FF', '#0E1433', '#F4F2EC', '#FF7A3D', '#1FA37A',
] as const;

export const AVATAR_OPTIONS = {
  face: ['round', 'oval', 'square', 'heart'],
  eyes: ['dot', 'almond', 'bright', 'sleepy'],
  brows: ['straight', 'arched', 'bold', 'none'],
  nose: ['line', 'button', 'wide', 'none'],
  expression: ['happy', 'chill', 'smirk', 'shocked', 'laugh', 'wink'],
  hair: ['none', 'buzz', 'crop', 'curls', 'afro', 'long', 'bun', 'waves', 'braids', 'bob'],
  facialHair: ['none', 'stubble', 'mustache', 'beard'],
  glasses: ['none', 'round', 'square', 'visor'],
  body: ['slim', 'mid', 'broad'],
  outfit: ['hoodie', 'tee', 'kurta', 'saree', 'jacket', 'turtleneck'],
  headwear: ['none', 'beanie', 'cap', 'hijab', 'turban', 'headband'],
  age: ['teen', 'adult', 'senior'],
  pose: ['front', 'tilt', 'peace'],
} as const;

export type AvatarOptionKey = keyof typeof AVATAR_OPTIONS;
type Opt<K extends AvatarOptionKey> = (typeof AVATAR_OPTIONS)[K][number];

export type AvatarConfig = { [K in AvatarOptionKey]: Opt<K> } & {
  v: 1;
  skin: number; // index into SKIN_TONES
  hairColor: number;
  outfitColor: number;
  headwearColor: number; // index into OUTFIT_COLORS
  accessories: { hearingAid: boolean; bindi: boolean; earrings: boolean; freckles: boolean };
  wheelchair: boolean;
};

export const DEFAULT_AVATAR: AvatarConfig = {
  v: 1,
  face: 'round', eyes: 'bright', brows: 'straight', nose: 'line', expression: 'happy',
  hair: 'crop', facialHair: 'none', glasses: 'none', body: 'mid', outfit: 'hoodie',
  headwear: 'none', age: 'adult', pose: 'front',
  skin: 4, hairColor: 1, outfitColor: 0, headwearColor: 1,
  accessories: { hearingAid: false, bindi: false, earrings: false, freckles: false },
  wheelchair: false,
};

function pick<K extends AvatarOptionKey>(key: K, rng: RandomBytes): Opt<K> {
  const list = AVATAR_OPTIONS[key] as readonly Opt<K>[];
  return list[randomInt(list.length, rng)]!;
}

/**
 * Randomise looks, but never randomise identity-linked choices that people
 * would find inappropriate to have assigned (religious headwear, mobility aids,
 * hearing aids): those stay as the user set them.
 */
export function randomizeAvatar(current: AvatarConfig, rng: RandomBytes): AvatarConfig {
  const secular = ['none', 'beanie', 'cap', 'headband'] as const;
  const keepHeadwear = current.headwear === 'hijab' || current.headwear === 'turban';
  return {
    ...current,
    face: pick('face', rng), eyes: pick('eyes', rng), brows: pick('brows', rng), nose: pick('nose', rng),
    expression: pick('expression', rng), hair: pick('hair', rng), facialHair: pick('facialHair', rng),
    glasses: pick('glasses', rng), outfit: pick('outfit', rng),
    headwear: keepHeadwear ? current.headwear : secular[randomInt(secular.length, rng)]!,
    skin: randomInt(SKIN_TONES.length, rng),
    hairColor: randomInt(HAIR_COLORS.length, rng),
    outfitColor: randomInt(OUTFIT_COLORS.length, rng),
    headwearColor: randomInt(OUTFIT_COLORS.length, rng),
    accessories: { ...current.accessories, earrings: randomInt(2, rng) === 1, freckles: randomInt(3, rng) === 0 },
  };
}

function oneOf<K extends AvatarOptionKey>(key: K, v: unknown): Opt<K> {
  const list = AVATAR_OPTIONS[key] as readonly unknown[];
  return (list.includes(v) ? v : DEFAULT_AVATAR[key]) as Opt<K>;
}
function index(v: unknown, len: number, fallback: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < len ? v : fallback;
}
const bool = (v: unknown) => v === true;

/** Rebuild a config from untrusted input. Unknown keys are dropped, bad values fall back to defaults. */
export function sanitizeAvatar(input: unknown): AvatarConfig {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const acc = (typeof o.accessories === 'object' && o.accessories !== null ? o.accessories : {}) as Record<string, unknown>;
  const out = { v: 1 } as AvatarConfig;
  for (const key of Object.keys(AVATAR_OPTIONS) as AvatarOptionKey[]) {
    (out as Record<string, unknown>)[key] = oneOf(key, o[key]);
  }
  out.skin = index(o.skin, SKIN_TONES.length, DEFAULT_AVATAR.skin);
  out.hairColor = index(o.hairColor, HAIR_COLORS.length, DEFAULT_AVATAR.hairColor);
  out.outfitColor = index(o.outfitColor, OUTFIT_COLORS.length, DEFAULT_AVATAR.outfitColor);
  out.headwearColor = index(o.headwearColor, OUTFIT_COLORS.length, DEFAULT_AVATAR.headwearColor);
  out.accessories = {
    hearingAid: bool(acc.hearingAid), bindi: bool(acc.bindi), earrings: bool(acc.earrings), freckles: bool(acc.freckles),
  };
  out.wheelchair = bool(o.wheelchair);
  return out;
}
