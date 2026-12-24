import { useMemo } from 'react';
import { DefaultTheme, Stack, ThemeProvider as NavTheme } from 'expo-router';
import { View } from 'react-native';
import { DraftProvider } from '@/features/onboarding/draft';
import { PaperTrail } from '@/features/onboarding/PaperTrail';
import { useTheme } from '@/ui/theme/ThemeProvider';

/** The steps are see-through and cross-fade; the cut paper behind them carries on from one to the next. */
export default function OnboardingLayout() {
  const { t, reduceMotion } = useTheme();
  const clear = useMemo(() => ({ ...DefaultTheme, dark: t.dark, colors: { ...DefaultTheme.colors, background: 'transparent' } }), [t.dark]);
  return (
    <DraftProvider>
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        <PaperTrail />
        <NavTheme value={clear}>
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: 'transparent' }, animation: reduceMotion ? 'none' : 'fade', animationDuration: 220 }} />
        </NavTheme>
      </View>
    </DraftProvider>
  );
}
