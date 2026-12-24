/**
 * SKY design tokens. Raw palette is never used directly in screens:
 * screens read semantic roles from the active theme.
 */
export const palette = {
  navy900: '#070B1F',
  navy800: '#0E1433',
  navy700: '#18204A',
  navy600: '#262F63',
  electric: '#2E5BFF',
  electricSoft: '#8AA2FF',
  violet: '#5B2BD9',
  violetDeep: '#1A0E3D',
  lime: '#C8FF2E',
  pink: '#FF5FA2',
  lavender: '#C9B8FF',
  softWhite: '#F4F2EC',
  ink: '#0B0D17',
  sunset: '#FF7A3D',
  // Nightbloom palette
  bloom: '#B8287A',
  plum: '#5C2A3E',
  teal: '#1D4E4F',
  slate: '#22303A',
  charcoal: '#2B2D33',
  danger: '#FF4D5E',
} as const;

export const space = { xxs: 2, xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32, xxxl: 48, huge: 72 } as const;

/** Few radii on purpose: sharp editorial corners, plus one pill. */
export const radius = { s: 6, m: 14, l: 24, pill: 999 } as const;

export const fonts = {
  display: 'SpaceGrotesk_700Bold',
  displayMedium: 'SpaceGrotesk_500Medium',
  body: 'Inter_400Regular',
  bodyMedium: 'Inter_500Medium',
  bodySemi: 'Inter_600SemiBold',
  alt: 'DMSans_400Regular',
  altMedium: 'DMSans_500Medium',
  script: 'Pacifico_400Regular',
  serifItalic: 'PlayfairDisplay_700Bold_Italic',
  hand: 'Caveat_700Bold',
} as const;

/**
 * Headline styles (big titles only: mega, h1, h2). Labels, buttons and body text
 * stay in Space Grotesk / Inter so the app is always readable.
 * Script faces need looser tracking and taller lines than the grotesk.
 */
export type DisplayFontId = 'script' | 'serif' | 'hand' | 'grotesk';
export const DISPLAY_FONTS: Record<DisplayFontId, { label: string; family: string; size: number; line: number; tracking: number }> = {
  script: { label: 'Script', family: 'Pacifico_400Regular', size: 0.82, line: 1.32, tracking: 0 },
  serif: { label: 'Serif italic', family: 'PlayfairDisplay_700Bold_Italic', size: 0.98, line: 1.08, tracking: -0.5 },
  hand: { label: 'Handwritten', family: 'Caveat_700Bold', size: 1.18, line: 0.98, tracking: 0 },
  grotesk: { label: 'Grotesk', family: 'SpaceGrotesk_700Bold', size: 1, line: 1, tracking: 1 },
};

/**
 * `code` is for anything read out, compared or copied by hand (SKY IDs, recovery keys,
 * safety numbers, pairing codes). It is always Space Grotesk with even-width digits,
 * whatever headline or handwriting font is chosen: a misread character has real costs.
 */
export type TypeVariant = 'mega' | 'h1' | 'h2' | 'h3' | 'body' | 'bodyStrong' | 'small' | 'label' | 'mono' | 'code';

export const typeScale: Record<TypeVariant, { fontFamily: string; fontSize: number; lineHeight: number; letterSpacing?: number; textTransform?: 'uppercase' }> = {
  mega: { fontFamily: fonts.display, fontSize: 68, lineHeight: 64, letterSpacing: -3 },
  h1: { fontFamily: fonts.display, fontSize: 42, lineHeight: 42, letterSpacing: -1.6 },
  h2: { fontFamily: fonts.display, fontSize: 28, lineHeight: 30, letterSpacing: -0.8 },
  h3: { fontFamily: fonts.displayMedium, fontSize: 20, lineHeight: 24, letterSpacing: -0.3 },
  body: { fontFamily: fonts.body, fontSize: 16, lineHeight: 23 },
  bodyStrong: { fontFamily: fonts.bodySemi, fontSize: 16, lineHeight: 23 },
  small: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18 },
  label: { fontFamily: fonts.displayMedium, fontSize: 11, lineHeight: 14, letterSpacing: 1.6, textTransform: 'uppercase' },
  mono: { fontFamily: fonts.displayMedium, fontSize: 13, lineHeight: 16, letterSpacing: 0.4 },
  code: { fontFamily: fonts.displayMedium, fontSize: 14, lineHeight: 20, letterSpacing: 0.8 },
};

/**
 * "Cursive everywhere": every non-headline text style gets a handwritten face.
 * Caveat has a small x-height, so it is scaled up; labels lose their uppercase
 * tracking because script capitals in tracked caps are unreadable.
 */
export const CURSIVE_TYPE: Record<Exclude<TypeVariant, 'mega' | 'h1' | 'h2' | 'code'>, { fontFamily: string; scale: number; line: number }> = {
  h3: { fontFamily: 'DancingScript_600SemiBold', scale: 1.12, line: 1.22 },
  body: { fontFamily: 'Caveat_500Medium', scale: 1.3, line: 1.22 },
  bodyStrong: { fontFamily: 'Caveat_700Bold', scale: 1.3, line: 1.22 },
  small: { fontFamily: 'Caveat_500Medium', scale: 1.32, line: 1.22 },
  label: { fontFamily: 'Caveat_700Bold', scale: 1.45, line: 1.2 },
  mono: { fontFamily: 'Caveat_700Bold', scale: 1.32, line: 1.2 },
};
export const CURSIVE_INPUT = { fontFamily: 'Caveat_500Medium', scale: 1.3 };
