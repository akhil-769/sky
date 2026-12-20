import React from 'react';
import { View } from 'react-native';
import { T } from './T';
import { useTheme } from '../theme/ThemeProvider';

/** "sky." — lowercase, tight, with the accent period. The period is the brand. */
export function Wordmark({ size = 34, color, dot }: { size?: number; color?: string; dot?: string }) {
  const { t } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end' }} accessibilityRole="header" accessibilityLabel="SKY">
      <T v="mega" color={color ?? t.text} style={{ fontSize: size, lineHeight: size * 1.02, letterSpacing: -size * 0.06 }}>sky</T>
      <View style={{ width: size * 0.22, height: size * 0.22, borderRadius: size, backgroundColor: dot ?? t.accent, marginBottom: size * 0.16, marginLeft: size * 0.04 }} />
    </View>
  );
}
