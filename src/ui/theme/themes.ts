import { palette } from './tokens';

/**
 * The complete interface themes. New accounts start on Midnight; every other look is a choice in Settings.
 * Each uses only a few palette colours: the spec forbids "every colour everywhere".
 */
export type AppTheme = {
  id: AppThemeId;
  name: string;
  tagline: string;
  dark: boolean;
  bg: string;
  surface: string;
  surfaceAlt: string;
  line: string;
  text: string;
  textMuted: string;
  accent: string; // primary highlight (ghost strip, active nav)
  onAccent: string;
  /** The highlight as lettering on `bg`: always readable, which a fill colour may not be. */
  accentText: string;
  accent2: string; // secondary
  onAccent2: string;
  danger: string;
};

export type AppThemeId = 'nightbloom' | 'midnight' | 'voltage' | 'paper' | 'bubble';

export const APP_THEMES: Record<AppThemeId, AppTheme> = {
  nightbloom: {
    id: 'nightbloom', name: 'Nightbloom', tagline: 'Magenta, teal, plum', dark: true,
    bg: '#1B2328', surface: palette.slate, surfaceAlt: '#2A3940', line: '#304048',
    text: '#F4EEF1', textMuted: '#9DB0B1',
    accent: palette.bloom, onAccent: '#FFFFFF', accentText: '#F07AB9', accent2: palette.teal, onAccent2: '#F4EEF1', danger: '#FF6B86',
  },
  midnight: {
    id: 'midnight', name: 'Midnight', tagline: 'Navy, lime, electric', dark: true,
    bg: palette.navy900, surface: palette.navy800, surfaceAlt: palette.navy700, line: '#232B57',
    text: palette.softWhite, textMuted: '#8C93BD',
    accent: palette.lime, onAccent: palette.ink, accentText: palette.lime, accent2: palette.electric, onAccent2: '#FFFFFF', danger: palette.danger,
  },
  voltage: {
    id: 'voltage', name: 'Voltage', tagline: 'Deep violet, pink', dark: true,
    bg: '#100828', surface: '#1B1045', surfaceAlt: '#27195C', line: '#2F2166',
    text: '#F6F0FF', textMuted: '#A597D6',
    accent: palette.pink, onAccent: palette.ink, accentText: palette.pink, accent2: palette.lime, onAccent2: palette.ink, danger: '#FF6B7A',
  },
  paper: {
    id: 'paper', name: 'Paper', tagline: 'Soft white, navy ink', dark: false,
    bg: palette.softWhite, surface: '#FFFFFF', surfaceAlt: '#E9E6DC', line: '#D9D5C8',
    text: palette.navy800, textMuted: '#5D637F',
    accent: palette.electric, onAccent: '#FFFFFF', accentText: palette.electric, accent2: palette.violet, onAccent2: '#FFFFFF', danger: '#CC2436',
  },
  bubble: {
    id: 'bubble', name: 'Bubble', tagline: 'Pink paper, lavender', dark: false,
    bg: '#FFEAF3', surface: '#FFF7FB', surfaceAlt: '#F6D9E8', line: '#EEC7DA',
    text: '#2A1466', textMuted: '#6A4F8B',
    accent: '#C9266B', onAccent: '#FFFFFF', accentText: '#B81F60', accent2: palette.violet, onAccent2: '#FFFFFF', danger: '#C81E3A',
  },
};

/** Per-chat personalities (Section 17). Independent from the app theme. */
export type Personality = {
  id: string;
  name: string;
  dark: boolean;
  bg: string;
  pattern: WallpaperId;
  patternColor: string;
  mine: string;
  onMine: string;
  theirs: string;
  onTheirs: string;
  meta: string;
  accent: string;
  /** Lettering on `accent`. */
  onAccent: string;
  /** `accent` as lettering on `bg`. */
  accentText: string;
  /** Quiet lettering on `theirs` (placeholders, icons, hints). */
  quiet: string;
  /** The composer: a calm surface close to `bg`, so messages stay the loudest thing in the chat. */
  field: string;
  onField: string;
  quietField: string;
  /** Corner radius of the "tail" corner: sharp = editorial cut. */
  tail: number;
  round: number;
};

const BASE: Omit<Personality, 'onAccent' | 'accentText' | 'quiet' | 'field' | 'onField' | 'quietField'>[] = [
  { id: 'nightbloom', name: 'Nightbloom', dark: true, bg: '#1B2328', pattern: 'blooms', patternColor: '#26353B', mine: palette.bloom, onMine: '#FFFFFF', theirs: palette.teal, onTheirs: '#F4EEF1', meta: '#9DB0B1', accent: '#E85AA8', tail: 4, round: 22 },
  { id: 'plum', name: 'Plum', dark: true, bg: palette.charcoal, pattern: 'cherries', patternColor: '#37333B', mine: palette.bloom, onMine: '#FFFFFF', theirs: palette.plum, onTheirs: '#F7E9F0', meta: '#B49CA9', accent: '#4FB3A9', tail: 22, round: 24 },
  { id: 'midnight', name: 'Midnight', dark: true, bg: '#070B1F', pattern: 'moons', patternColor: '#18214A', mine: palette.electric, onMine: '#FFFFFF', theirs: '#18204A', onTheirs: palette.softWhite, meta: '#8C93BD', accent: palette.lime, tail: 4, round: 22 },
  { id: 'bubblegum', name: 'Bubblegum', dark: false, bg: '#FFE3EF', pattern: 'hearts', patternColor: '#FFCBE1', mine: '#C9266B', onMine: '#FFFFFF', theirs: '#FFFFFF', onTheirs: '#3B1240', meta: '#8A4A6E', accent: palette.violet, tail: 22, round: 26 },
  { id: 'cyber', name: 'Cyber', dark: true, bg: '#05060A', pattern: 'grid', patternColor: '#11161F', mine: palette.lime, onMine: palette.ink, theirs: '#141A24', onTheirs: '#D8FFE0', meta: '#7C8F88', accent: '#00E5FF', tail: 0, round: 4 },
  { id: 'minimal', name: 'Minimal', dark: false, bg: '#F7F6F2', pattern: 'none', patternColor: '#F7F6F2', mine: '#111318', onMine: '#FFFFFF', theirs: '#E9E7E0', onTheirs: '#111318', meta: '#66645D', accent: '#111318', tail: 8, round: 14 },
  { id: 'sunset', name: 'Sunset', dark: true, bg: '#2A0F1F', pattern: 'stars', patternColor: '#3B1630', mine: '#FF7A3D', onMine: '#1A0710', theirs: '#4A1B33', onTheirs: '#FFE6D6', meta: '#C48A93', accent: '#FFC53D', tail: 4, round: 20 },
  { id: 'dreamy', name: 'Dreamy', dark: false, bg: '#EAE4FF', pattern: 'clouds', patternColor: '#D8CEFF', mine: palette.violet, onMine: '#FFFFFF', theirs: '#FFFFFF', onTheirs: '#2A1466', meta: '#61558C', accent: palette.pink, tail: 22, round: 28 },
  { id: 'chaos', name: 'Chaos', dark: true, bg: '#12002E', pattern: 'bolts', patternColor: '#260D52', mine: palette.pink, onMine: palette.ink, theirs: palette.lime, onTheirs: palette.ink, meta: '#B49CFF', accent: '#00E5FF', tail: 0, round: 18 },
];

/** WCAG relative luminance of a #RRGGBB colour. */
export function luminance(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
export const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };

/** `amount` of `a` over `b`, as a solid colour. */
export const mix = (a: string, b: string, amount: number) =>
  '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * amount + parseInt(b.slice(i, i + 2), 16) * (1 - amount)).toString(16).padStart(2, '0')).join('');

/** Ink or white, whichever reads better on `bg`. */
export const inkOn = (bg: string) => (contrast(bg, '#FFFFFF') >= contrast(bg, '#0B0D17') ? '#FFFFFF' : '#0B0D17');

/** Lettering colours are worked out, not hand-picked, so no style can end up unreadable. */
export const PERSONALITIES: Personality[] = BASE.map((p) => {
  const onField = inkOn(p.bg);
  const field = mix(onField, p.bg, 0.1);
  return {
    ...p,
    field, onField, quietField: mix(onField, field, 0.68),
    onAccent: inkOn(p.accent),
    accentText: contrast(p.accent, p.bg) >= 4.5 ? p.accent : inkOn(p.bg),
    quiet: contrast(p.meta, p.theirs) >= 4.5 ? p.meta : mix(p.onTheirs, p.theirs, 0.75),
  };
});

export const personalityById = (id: string): Personality =>
  PERSONALITIES.find((p) => p.id === id) ?? PERSONALITIES[0]!;

/** Chat fonts. `scale` evens out optical size: Caveat runs small, Pacifico runs large. */
export const CHAT_FONTS = {
  inter: { label: 'Inter', regular: 'Inter_400Regular', scale: 1, style: 'clean' },
  grotesk: { label: 'Space Grotesk', regular: 'SpaceGrotesk_500Medium', scale: 1, style: 'clean' },
  dmsans: { label: 'DM Sans', regular: 'DMSans_400Regular', scale: 1, style: 'clean' },
  dancing: { label: 'Dancing Script', regular: 'DancingScript_600SemiBold', scale: 1.18, style: 'script' },
  caveat: { label: 'Caveat', regular: 'Caveat_500Medium', scale: 1.3, style: 'script' },
  playfair: { label: 'Playfair Italic', regular: 'PlayfairDisplay_400Regular_Italic', scale: 1.04, style: 'script' },
  pacifico: { label: 'Pacifico', regular: 'Pacifico_400Regular', scale: 0.92, style: 'script' },
} as const;
export type ChatFontId = keyof typeof CHAT_FONTS;

/** With "Cursive everywhere" on, the default chat font (Inter) is shown as Caveat. Explicit picks are respected. */
export const effectiveChatFont = (font: ChatFontId, cursive: boolean): ChatFontId => (cursive && font === 'inter' ? 'caveat' : font);

/** Chat wallpapers: simple textures plus drawn symbol patterns. */
export const WALLPAPERS = [
  { id: 'hearts', label: 'Hearts' }, { id: 'stars', label: 'Stars' }, { id: 'moons', label: 'Moons' },
  { id: 'sparkles', label: 'Sparkles' }, { id: 'flowers', label: 'Flowers' }, { id: 'clouds', label: 'Clouds' },
  { id: 'bolts', label: 'Bolts' }, { id: 'notes', label: 'Music' }, { id: 'ghosts', label: 'Ghosts' },
  { id: 'smileys', label: 'Smileys' },
  { id: 'blooms', label: 'Blooms' }, { id: 'leaves', label: 'Leaves' }, { id: 'cherries', label: 'Cherries' },
  { id: 'butterflies', label: 'Butterflies' }, { id: 'bugs', label: 'Bugs' }, { id: 'crowns', label: 'Crowns' },
  { id: 'diamonds', label: 'Diamonds' }, { id: 'mushrooms', label: 'Mushrooms' }, { id: 'paws', label: 'Paws' },
  { id: 'flames', label: 'Flames' }, { id: 'planets', label: 'Planets' }, { id: 'eyes', label: 'Eyes' }, { id: 'dots', label: 'Dots' }, { id: 'grid', label: 'Grid' },
  { id: 'stripes', label: 'Stripes' }, { id: 'rings', label: 'Rings' }, { id: 'none', label: 'Plain' },
] as const;
export type WallpaperId = (typeof WALLPAPERS)[number]['id'];

export const CHAT_TEXT_SIZES = [14, 16, 18, 21] as const;

/** Bubble colours for my messages (per chat). Text colour is picked for contrast. */
export const BUBBLE_COLOURS = ['#2E5BFF', '#B8287A', '#5B2BD9', '#FF5FA2', '#FF7A3D', '#1D4E4F', '#C8FF2E', '#F4F2EC', '#0B0D17'] as const;

/** The personality with my bubble colour swapped in, and readable text on it. */
export function withBubble(p: Personality, mine?: string): Personality {
  if (!mine || !/^#[0-9A-Fa-f]{6}$/.test(mine)) return p;
  return { ...p, mine, onMine: inkOn(mine) };
}
