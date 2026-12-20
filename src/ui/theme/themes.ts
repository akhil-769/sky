import { palette } from './tokens';

/**
 * Four complete interface themes. Each uses only a few palette colours:
 * the spec forbids "every colour everywhere".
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
  accent2: string; // secondary
  onAccent2: string;
  danger: string;
};

export type AppThemeId = 'midnight' | 'voltage' | 'paper' | 'bubble';

export const APP_THEMES: Record<AppThemeId, AppTheme> = {
  midnight: {
    id: 'midnight', name: 'Midnight', tagline: 'Navy, lime, electric', dark: true,
    bg: palette.navy900, surface: palette.navy800, surfaceAlt: palette.navy700, line: '#232B57',
    text: palette.softWhite, textMuted: '#8C93BD',
    accent: palette.lime, onAccent: palette.ink, accent2: palette.electric, onAccent2: '#FFFFFF', danger: palette.danger,
  },
  voltage: {
    id: 'voltage', name: 'Voltage', tagline: 'Deep violet, pink', dark: true,
    bg: '#100828', surface: '#1B1045', surfaceAlt: '#27195C', line: '#2F2166',
    text: '#F6F0FF', textMuted: '#A597D6',
    accent: palette.pink, onAccent: palette.ink, accent2: palette.lime, onAccent2: palette.ink, danger: '#FF6B7A',
  },
  paper: {
    id: 'paper', name: 'Paper', tagline: 'Soft white, navy ink', dark: false,
    bg: palette.softWhite, surface: '#FFFFFF', surfaceAlt: '#E9E6DC', line: '#D9D5C8',
    text: palette.navy800, textMuted: '#5D637F',
    accent: palette.electric, onAccent: '#FFFFFF', accent2: palette.violet, onAccent2: '#FFFFFF', danger: '#D42A3C',
  },
  bubble: {
    id: 'bubble', name: 'Bubble', tagline: 'Pink paper, lavender', dark: false,
    bg: '#FFEAF3', surface: '#FFF7FB', surfaceAlt: '#F6D9E8', line: '#EEC7DA',
    text: '#2A1466', textMuted: '#7A5F9A',
    accent: '#E0337E', onAccent: '#FFFFFF', accent2: palette.violet, onAccent2: '#FFFFFF', danger: '#C81E3A',
  },
};

/** Per-chat personalities (Section 17). Independent from the app theme. */
export type Personality = {
  id: string;
  name: string;
  dark: boolean;
  bg: string;
  pattern: 'none' | 'grid' | 'dots' | 'stripes' | 'rings';
  patternColor: string;
  mine: string;
  onMine: string;
  theirs: string;
  onTheirs: string;
  meta: string;
  accent: string;
  /** Corner radius of the "tail" corner: sharp = editorial cut. */
  tail: number;
  round: number;
};

export const PERSONALITIES: Personality[] = [
  { id: 'midnight', name: 'Midnight', dark: true, bg: '#070B1F', pattern: 'dots', patternColor: '#151C40', mine: palette.electric, onMine: '#FFFFFF', theirs: '#18204A', onTheirs: palette.softWhite, meta: '#8C93BD', accent: palette.lime, tail: 4, round: 22 },
  { id: 'bubblegum', name: 'Bubblegum', dark: false, bg: '#FFE3EF', pattern: 'rings', patternColor: '#FFD0E4', mine: '#E0337E', onMine: '#FFFFFF', theirs: '#FFFFFF', onTheirs: '#3B1240', meta: '#9A5A7E', accent: palette.violet, tail: 22, round: 26 },
  { id: 'cyber', name: 'Cyber', dark: true, bg: '#05060A', pattern: 'grid', patternColor: '#11161F', mine: palette.lime, onMine: palette.ink, theirs: '#141A24', onTheirs: '#D8FFE0', meta: '#6D7F78', accent: '#00E5FF', tail: 0, round: 4 },
  { id: 'minimal', name: 'Minimal', dark: false, bg: '#F7F6F2', pattern: 'none', patternColor: '#F7F6F2', mine: '#111318', onMine: '#FFFFFF', theirs: '#E9E7E0', onTheirs: '#111318', meta: '#77756E', accent: '#111318', tail: 8, round: 14 },
  { id: 'sunset', name: 'Sunset', dark: true, bg: '#2A0F1F', pattern: 'stripes', patternColor: '#341427', mine: '#FF7A3D', onMine: '#1A0710', theirs: '#4A1B33', onTheirs: '#FFE6D6', meta: '#C48A93', accent: '#FFC53D', tail: 4, round: 20 },
  { id: 'dreamy', name: 'Dreamy', dark: false, bg: '#EAE4FF', pattern: 'dots', patternColor: '#DCD3FF', mine: palette.violet, onMine: '#FFFFFF', theirs: '#FFFFFF', onTheirs: '#2A1466', meta: '#7C70A8', accent: palette.pink, tail: 22, round: 28 },
  { id: 'chaos', name: 'Chaos', dark: true, bg: '#12002E', pattern: 'stripes', patternColor: '#1F0A45', mine: palette.pink, onMine: palette.ink, theirs: palette.lime, onTheirs: palette.ink, meta: '#B49CFF', accent: '#00E5FF', tail: 0, round: 18 },
];

export const personalityById = (id: string): Personality =>
  PERSONALITIES.find((p) => p.id === id) ?? PERSONALITIES[0]!;

export const CHAT_FONTS = {
  grotesk: { label: 'Space Grotesk', regular: 'SpaceGrotesk_500Medium' },
  inter: { label: 'Inter', regular: 'Inter_400Regular' },
  dmsans: { label: 'DM Sans', regular: 'DMSans_400Regular' },
} as const;

export const CHAT_TEXT_SIZES = [14, 16, 18, 21] as const;
