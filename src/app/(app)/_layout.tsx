import { Stack } from 'expo-router';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { MessengerProvider } from '@/features/messaging/MessengerProvider';

export default function AppLayout() {
  const { t, reduceMotion } = useTheme();
  return (
    <MessengerProvider>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg }, animation: reduceMotion ? 'none' : 'slide_from_right' }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="vibe/[id]" options={{ presentation: 'modal', animation: reduceMotion ? 'none' : 'slide_from_bottom' }} />
      </Stack>
    </MessengerProvider>
  );
}
