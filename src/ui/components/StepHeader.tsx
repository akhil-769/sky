import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { useTheme } from '../theme/ThemeProvider';
import { IconButton } from './Button';
import { T } from './T';

/** Onboarding progress: "03 / 07" plus a segmented rule. */
export function StepHeader({ step, total, onSkip, color }: { step: number; total: number; onSkip?: () => void; color?: string }) {
  const { t } = useTheme();
  const ink = color ?? t.text;
  return (
    <View style={{ marginBottom: 28, gap: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginLeft: -10 }}>
        <IconButton name="back" label="Back" color={ink} onPress={() => router.back()} />
        <T v="mono" color={color ?? t.textMuted}>{String(step).padStart(2, '0')} / {String(total).padStart(2, '0')}</T>
        {onSkip ? <T v="label" color={ink} onPress={onSkip} accessibilityRole="button" style={{ padding: 8 }}>Skip</T> : <View style={{ width: 44 }} />}
      </View>
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {Array.from({ length: total }).map((_, i) => (
          <View key={i} style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: color ? (i < step ? color : color + '33') : i < step ? t.accent : t.line }} />
        ))}
      </View>
    </View>
  );
}
