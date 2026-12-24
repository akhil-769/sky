import React, { useEffect } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { Easing, FadeInDown, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import { Screen } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Wordmark } from '@/ui/components/Wordmark';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette } from '@/ui/theme/tokens';
import { useSession } from '@/features/identity/session';

/** Drifting shapes: decorative, frozen under reduced motion. */
function Drift({ size, color, top, left, delay, shape }: { size: number; color: string; top: number; left: number; delay: number; shape: 'circle' | 'pill' | 'square' }) {
  const { reduceMotion } = useTheme();
  const y = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) return;
    y.value = withDelay(delay, withRepeat(withSequence(withTiming(-14, { duration: 2600, easing: Easing.inOut(Easing.quad) }), withTiming(0, { duration: 2600, easing: Easing.inOut(Easing.quad) })), -1));
  }, [reduceMotion, delay, y]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }, { rotate: shape === 'square' ? '14deg' : '0deg' }] }));
  return (
    <Animated.View style={[{ position: 'absolute', top, left, width: shape === 'pill' ? size * 2 : size, height: size, backgroundColor: color, borderRadius: shape === 'square' ? 10 : size }, style]} />
  );
}

export default function Welcome() {
  const { t, reduceMotion } = useTheme();
  const { width } = useWindowDimensions();
  const { revoked } = useSession();
  const enter = (i: number) => (reduceMotion ? undefined : FadeInDown.delay(150 + i * 120).duration(600));
  return (
    <Screen scroll={false} bg={t.bg} dark>
      <View style={{ position: 'absolute', inset: 0 }} pointerEvents="none">
        <Drift size={120} color={t.accent2} top={90} left={width - 110} delay={0} shape="circle" />
        <Drift size={46} color={t.accent} top={250} left={width - 170} delay={500} shape="pill" />
        <Drift size={30} color={palette.plum} top={150} left={36} delay={900} shape="square" />
        <Drift size={70} color={'#4FB3A9'} top={330} left={-20} delay={300} shape="circle" />
      </View>
      <View style={{ flex: 1, justifyContent: 'flex-end', gap: 22 }}>
        {revoked ? (
          <View style={{ padding: 14, borderRadius: 14, backgroundColor: palette.plum, gap: 4 }} accessibilityLiveRegion="assertive">
            <T v="bodyStrong" color={palette.softWhite}>This phone was signed out.</T>
            <T v="small" color={palette.softWhite}>Your account was restored on another phone, or deleted. If that wasn’t you, restore it here with your recovery key now: that signs the other phone out.</T>
          </View>
        ) : null}
        <Animated.View entering={enter(0)}><Wordmark size={112} color={palette.softWhite} dot={t.accent} /></Animated.View>
        <Animated.View entering={enter(1)}>
          <T v="h1" color={palette.softWhite} style={{ maxWidth: 330 }}>Say it.{'\n'}<T v="h1" color={t.accentText}>Let it go.</T></T>
        </Animated.View>
        <Animated.View entering={enter(2)} style={{ gap: 4, borderLeftWidth: 2, borderColor: t.accent, paddingLeft: 12 }}>
          <T color="#B9BEDD">No phone number. No email. No real name.</T>
          <T color="#B9BEDD">Messages fade in 24 hours. You start invisible.</T>
        </Animated.View>
        <Animated.View entering={enter(3)} style={{ gap: 12, marginTop: 12 }}>
          <Button label="Make my SKY" icon="chevron" full onPress={() => router.push('/onboarding/username')} />
          <Button label="I already have a SKY" variant="ghost" full colors={{ bg: 'transparent', fg: palette.softWhite }} onPress={() => router.push('/onboarding/restore')} />
          <T v="small" color="#8C93BD" align="center">Nothing is requested from your phone. No permissions, no contacts.</T>
        </Animated.View>
      </View>
    </Screen>
  );
}
