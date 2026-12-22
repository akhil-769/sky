import { Stack } from 'expo-router';
import { useTheme } from '@/ui/theme/ThemeProvider';

export default function AppLayout() {
  const { t, reduceMotion } = useTheme();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg }, animation: reduceMotion ? 'none' : 'slide_from_right' }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="vibe/[id]" options={{ presentation: 'modal', animation: reduceMotion ? 'none' : 'slide_from_bottom' }} />
      <Stack.Screen name="camera/[id]" options={{ presentation: 'fullScreenModal', animation: reduceMotion ? 'none' : 'slide_from_bottom', contentStyle: { backgroundColor: '#000' } }} />
      <Stack.Screen name="media/[id]" options={{ animation: reduceMotion ? 'none' : 'fade', contentStyle: { backgroundColor: '#000' } }} />
    </Stack>
  );
}
