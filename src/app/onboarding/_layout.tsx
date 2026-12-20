import { Stack } from 'expo-router';
import { DraftProvider } from '@/features/onboarding/draft';
import { useTheme } from '@/ui/theme/ThemeProvider';

export default function OnboardingLayout() {
  const { t, reduceMotion } = useTheme();
  return (
    <DraftProvider>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg }, animation: reduceMotion ? 'none' : 'slide_from_right' }} />
    </DraftProvider>
  );
}
