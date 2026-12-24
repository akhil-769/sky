import React from 'react';
import { StyleSheet, Text, type TextProps, type TextStyle } from 'react-native';
import { CURSIVE_TYPE, DISPLAY_FONTS, fonts, typeScale, type TypeVariant } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';

type Props = TextProps & { v?: TypeVariant; color?: string; muted?: boolean; align?: TextStyle['textAlign'] };

/** The one text component. Body sizes follow the user's text-size setting; display sizes stay fixed for layout. */
export function T({ v = 'body', color, muted, align, style, ...rest }: Props) {
  const { t, textScale, displayFont, cursive } = useTheme();
  const display = v === 'mega' || v === 'h1' || v === 'h2' ? DISPLAY_FONTS[displayFont] : null;
  const base = display
    ? { ...typeScale[v], fontFamily: display.family, fontSize: Math.round(typeScale[v].fontSize * display.size),
        lineHeight: Math.round(typeScale[v].fontSize * display.size * display.line + (display.line > 1 ? 4 : 0)),
        letterSpacing: (typeScale[v].letterSpacing ?? 0) * display.tracking }
    : cursive && v !== 'mega' && v !== 'h1' && v !== 'h2' && v !== 'code'
      ? (() => {
          const c = CURSIVE_TYPE[v];
          const fs = Math.round(typeScale[v].fontSize * c.scale);
          return { fontFamily: c.fontFamily, fontSize: fs, lineHeight: Math.round(fs * c.line), letterSpacing: v === 'label' ? 0.2 : 0, textTransform: 'none' as const };
        })()
      : typeScale[v];
  const scales = v === 'body' || v === 'bodyStrong' || v === 'small';
  // Screens sometimes size big titles explicitly; re-fit those to the active display face so tall script letters never clip.
  const flat = StyleSheet.flatten(style) as TextStyle | undefined;
  const fitted: TextStyle | null = display && flat?.fontSize
    ? { fontSize: Math.round(flat.fontSize * display.size), lineHeight: Math.round(flat.fontSize * display.size * display.line + (display.line > 1 ? 4 : 0)), letterSpacing: (flat.letterSpacing ?? 0) * display.tracking }
    : null;
  const fontSize = scales ? Math.round(base.fontSize * textScale) : base.fontSize;
  const lineHeight = scales ? Math.round(base.lineHeight * textScale) : base.lineHeight;
  return (
    <Text
      maxFontSizeMultiplier={v === 'mega' || v === 'h1' ? 1.2 : 1.8}
      style={[base, { fontSize, lineHeight, color: color ?? (muted ? t.textMuted : t.text), textAlign: align, fontVariant: v === 'mono' || v === 'code' ? ['tabular-nums'] : undefined }, style, fitted]}
      {...rest}
    />
  );
}

/** A code inside a sentence (a SKY ID in a detail line): same protected lettering as `v="code"`. */
export function Code({ children }: { children: string }) {
  const { textScale } = useTheme();
  return <Text style={{ fontFamily: fonts.displayMedium, fontSize: Math.round(13 * textScale), letterSpacing: 0.6, fontVariant: ['tabular-nums'] }}>{children}</Text>;
}
