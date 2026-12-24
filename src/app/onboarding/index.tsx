import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import Animated from 'react-native-reanimated';
import { Screen } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Wordmark } from '@/ui/components/Wordmark';
import { arrive } from '@/ui/motion';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette } from '@/ui/theme/tokens';
import { useSession } from '@/features/identity/session';

export default function Welcome() {
  const { t, reduceMotion } = useTheme();
  const { revoked } = useSession();
  const enter = (i: number) => arrive(!reduceMotion, i * 2);
  return (
    <Screen scroll={false} bg="transparent">
      <View style={{ flex: 1, justifyContent: 'flex-end', gap: 22 }}>
        {revoked ? (
          <View style={{ padding: 14, borderRadius: 14, backgroundColor: palette.plum, gap: 4 }} accessibilityLiveRegion="assertive">
            <T v="bodyStrong" color={palette.softWhite}>This phone was signed out.</T>
            <T v="small" color={palette.softWhite}>Your account was restored on another phone, or deleted. If that wasn’t you, restore it here with your recovery key now: that signs the other phone out.</T>
          </View>
        ) : null}
        <Animated.View entering={enter(0)}><Wordmark size={112} color={t.text} dot={t.accent} /></Animated.View>
        <Animated.View entering={enter(1)}>
          <T v="h1" style={{ maxWidth: 330 }}>Say it.{'\n'}<T v="h1" color={t.accentText}>Let it go.</T></T>
        </Animated.View>
        <Animated.View entering={enter(2)} style={{ gap: 4, borderLeftWidth: 2, borderColor: t.accent, paddingLeft: 12 }}>
          <T muted>No phone number. No email. No real name.</T>
          <T muted>Messages fade in 24 hours. You start invisible.</T>
        </Animated.View>
        <Animated.View entering={enter(3)} style={{ gap: 12, marginTop: 12 }}>
          <Button label="Make my SKY" icon="chevron" full onPress={() => router.push('/onboarding/username')} />
          <Button label="I already have a SKY" variant="ghost" full colors={{ bg: 'transparent', fg: t.text }} onPress={() => router.push('/onboarding/restore')} />
          <T v="small" muted align="center">Nothing is requested from your phone. No permissions, no contacts.</T>
        </Animated.View>
      </View>
    </Screen>
  );
}
