import React, { useEffect, useMemo } from 'react';
import { protectAppSwitcher } from '@/features/media/screen';
import { DefaultTheme, Stack, ThemeProvider as NavTheme } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SpaceGrotesk_500Medium } from '@expo-google-fonts/space-grotesk/500Medium';
import { SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk/700Bold';
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { DMSans_400Regular } from '@expo-google-fonts/dm-sans/400Regular';
import { DMSans_500Medium } from '@expo-google-fonts/dm-sans/500Medium';
import { Pacifico_400Regular } from '@expo-google-fonts/pacifico/400Regular';
import { DancingScript_600SemiBold } from '@expo-google-fonts/dancing-script/600SemiBold';
import { Caveat_500Medium } from '@expo-google-fonts/caveat/500Medium';
import { Caveat_700Bold } from '@expo-google-fonts/caveat/700Bold';
import { PlayfairDisplay_700Bold_Italic } from '@expo-google-fonts/playfair-display/700Bold_Italic';
import { PlayfairDisplay_400Regular_Italic } from '@expo-google-fonts/playfair-display/400Regular_Italic';
import { StoreProvider } from '@/state/store';
import { SessionProvider, useSession } from '@/features/identity/session';
import { SessionBridge } from '@/features/identity/SessionBridge';
import { Persistence } from '@/state/Persistence';
import { LockProvider } from '@/features/lock/LockProvider';
import { AppLockGate } from '@/features/lock/AppLockGate';
import { NetworkGate } from '@/features/network/NetworkGate';
import { VibeProvider } from '@/features/vibe/VibeProvider';
import { ThemeProvider, useTheme } from '@/ui/theme/ThemeProvider';
import { SheetProvider } from '@/ui/components/PhaseSheet';
import { MessengerProvider } from '@/features/messaging/MessengerProvider';
import { GroupProvider } from '@/features/groups/GroupProvider';
import { UpgradeGate } from '@/features/upgrade/UpgradeGate';

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceGrotesk_500Medium, SpaceGrotesk_700Bold, Inter_400Regular, Inter_500Medium, Inter_600SemiBold, DMSans_400Regular, DMSans_500Medium,
    Pacifico_400Regular, DancingScript_600SemiBold, Caveat_500Medium, Caveat_700Bold, PlayfairDisplay_700Bold_Italic, PlayfairDisplay_400Regular_Italic,
  });
  if (!loaded && !error) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <NetworkGate>
        <SessionProvider>
          <StoreProvider>
            <SessionBridge />
            <Persistence />
            <LockProvider>
            <MessengerProvider>
            <GroupProvider>
            <VibeProvider>
              <ThemeProvider>
                <SheetProvider>
                  <RootStack />
                </SheetProvider>
              </ThemeProvider>
            </VibeProvider>
            </GroupProvider>
            </MessengerProvider>
            </LockProvider>
          </StoreProvider>
        </SessionProvider>
        </NetworkGate>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function RootStack() {
  const { status } = useSession();
  const { t, reduceMotion } = useTheme();
  // What shows between screens while they move: SKY's own background, never the library's grey.
  const nav = useMemo(() => ({ ...DefaultTheme, dark: t.dark, colors: { ...DefaultTheme.colors, background: t.bg } }), [t.dark, t.bg]);
  // Keep the splash up until the keystore has told us whether this phone has an identity.
  useEffect(() => { if (status !== 'loading') SplashScreen.hideAsync().catch(() => {}); }, [status]);
  // iOS: the app switcher shows a blurred snapshot, not the open chat.
  useEffect(() => { protectAppSwitcher(); }, []);
  if (status === 'loading') return null;
  const onboarded = status === 'signedIn';
  return (
    <NavTheme value={nav}>
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg }, animation: reduceMotion ? 'none' : 'fade' }}>
      <Stack.Screen name="index" />
      <Stack.Protected guard={!onboarded}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
      <Stack.Protected guard={onboarded}>
        <Stack.Screen name="(app)" />
      </Stack.Protected>
    </Stack>
    {onboarded ? <AppLockGate /> : null}
    <UpgradeGate />
    </NavTheme>
  );
}
