import React from 'react';
import { Text, type TextProps, type TextStyle } from 'react-native';
import { typeScale, type TypeVariant } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';

type Props = TextProps & { v?: TypeVariant; color?: string; muted?: boolean; align?: TextStyle['textAlign'] };

/** The one text component. Body sizes follow the user's text-size setting; display sizes stay fixed for layout. */
export function T({ v = 'body', color, muted, align, style, ...rest }: Props) {
  const { t, textScale } = useTheme();
  const base = typeScale[v];
  const scales = v === 'body' || v === 'bodyStrong' || v === 'small';
  const fontSize = scales ? Math.round(base.fontSize * textScale) : base.fontSize;
  const lineHeight = scales ? Math.round(base.lineHeight * textScale) : base.lineHeight;
  return (
    <Text
      maxFontSizeMultiplier={v === 'mega' || v === 'h1' ? 1.2 : 1.8}
      style={[base, { fontSize, lineHeight, color: color ?? (muted ? t.textMuted : t.text), textAlign: align, fontVariant: v === 'mono' ? ['tabular-nums'] : undefined }, style]}
      {...rest}
    />
  );
}
