/**
 * SKY's built-in sticker pack: original typographic stickers, drawn with
 * code. No third-party art.
 */
import React from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { T } from '@/ui/components/T';
import { palette } from '@/ui/theme/tokens';

export type StickerDef = { id: string; text: string; bg: string; ink: string; rotate: number; shape: 'pill' | 'burst' | 'tag' | 'block' | 'cloud'; pack: 'core' | 'mood' };

export const STICKERS: StickerDef[] = [
  { id: 'brb-vanishing', text: 'brb\nvanishing', bg: palette.lime, ink: palette.ink, rotate: -6, shape: 'cloud', pack: 'core' },
  { id: 'no-thoughts', text: 'no thoughts\njust vibes', bg: palette.pink, ink: palette.ink, rotate: 4, shape: 'pill', pack: 'core' },
  { id: 'ghosted', text: 'ghosted\n(respectfully)', bg: palette.softWhite, ink: palette.navy800, rotate: -3, shape: 'tag', pack: 'core' },
  { id: 'say-less', text: 'SAY\nLESS', bg: palette.electric, ink: '#FFFFFF', rotate: 7, shape: 'burst', pack: 'core' },
  { id: 'its-giving', text: 'it’s\ngiving', bg: palette.lavender, ink: palette.violetDeep, rotate: -8, shape: 'block', pack: 'mood' },
  { id: 'on-my-way', text: 'on my way\n(not yet)', bg: palette.sunset, ink: palette.ink, rotate: 3, shape: 'pill', pack: 'mood' },
  { id: 'lowkey', text: 'low\nkey', bg: palette.navy700, ink: palette.lime, rotate: -4, shape: 'block', pack: 'mood' },
  { id: 'iconic', text: 'ICONIC', bg: palette.lime, ink: palette.violetDeep, rotate: 6, shape: 'burst', pack: 'mood' },
  { id: 'gn', text: 'gn\n☾', bg: palette.violet, ink: '#FFFFFF', rotate: -5, shape: 'cloud', pack: 'core' },
  { id: 'deleted', text: 'this msg will\nself-destruct', bg: palette.ink, ink: palette.pink, rotate: 2, shape: 'tag', pack: 'core' },
];

export const stickerById = (id: string) => STICKERS.find((s) => s.id === id);

export function StickerArt({ id, size = 120 }: { id: string; size?: number }) {
  const s = stickerById(id);
  if (!s) return null;
  const scale = size / 120;
  const radius = s.shape === 'pill' ? 60 : s.shape === 'cloud' ? 40 : s.shape === 'tag' ? 6 : 14;
  return (
    <View accessibilityRole="image" accessibilityLabel={`Sticker: ${s.text.replace('\n', ' ')}`}
      style={{ width: size, height: size * 0.8, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: `${s.rotate}deg` }] }}>
      {s.shape === 'burst' ? (
        <Svg width={size} height={size * 0.8} viewBox="0 0 120 96" style={{ position: 'absolute' }}>
          <Path d="M60 2 L70 18 L90 8 L90 28 L114 26 L102 44 L118 58 L96 64 L102 86 L80 78 L66 94 L56 78 L34 90 L34 68 L8 70 L20 52 L2 38 L24 30 L18 10 L40 18 Z" fill={s.bg} stroke={palette.ink} strokeWidth={3} strokeLinejoin="round" />
        </Svg>
      ) : (
        <View style={{ position: 'absolute', left: 6 * scale, right: 6 * scale, top: 10 * scale, bottom: 10 * scale, backgroundColor: s.bg, borderRadius: radius * scale, borderWidth: 3 * scale, borderColor: palette.ink,
          shadowColor: palette.ink, shadowOffset: { width: 4 * scale, height: 4 * scale }, shadowOpacity: 1, shadowRadius: 0, elevation: 0 }} />
      )}
      <T v="h3" align="center" color={s.ink} style={{ fontSize: 17 * scale, lineHeight: 18 * scale, letterSpacing: -0.4, paddingHorizontal: 10 * scale }}>{s.text}</T>
    </View>
  );
}

export const SELF_CAPTIONS: Record<string, string> = { happy: 'heyyy', chill: 'ok.', smirk: 'sure jan', shocked: 'WAIT', laugh: 'LMAO', wink: 'ur welcome' };
/** Duo pairs: my expression, theirs, the caption. */
export const DUO_PAIRS: { mine: string; yours: string; caption: string }[] = [
  { mine: 'laugh', yours: 'laugh', caption: 'us fr' },
  { mine: 'wink', yours: 'shocked', caption: 'told u' },
  { mine: 'happy', yours: 'happy', caption: 'besties' },
  { mine: 'smirk', yours: 'chill', caption: 'plotting' },
];
