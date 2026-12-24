import React, { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import { inOut } from '../motion';
import { useTheme } from '../theme/ThemeProvider';

const STEP = 130;

/** Three dots that hop in turn, then rest: SKY's one "in progress" sign (loading and typing). Still under Reduce Motion. */
export function Dots({ color, size = 7, label = 'Loading' }: { color: string; size?: number; label?: string }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={{ flexDirection: 'row', alignItems: 'center', gap: size * 0.7, height: size * 2.2 }}>
      {[0, 1, 2].map((i) => <Dot key={i} i={i} color={color} size={size} />)}
    </View>
  );
}

function Dot({ i, color, size }: { i: number; color: string; size: number }) {
  const { reduceMotion } = useTheme();
  const y = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) { y.set(0); return; }
    y.set(withDelay(i * STEP, withRepeat(withSequence(
      withTiming(1, { duration: 200, easing: inOut }), withTiming(0, { duration: 240, easing: inOut }), withDelay(560, withTiming(0, { duration: 1 })),
    ), -1)));
    return () => cancelAnimation(y);
  }, [reduceMotion, i, y]);
  const st = useAnimatedStyle(() => ({ opacity: 0.55 + 0.45 * y.get(), transform: [{ translateY: -y.get() * size * 0.65 }] }));
  return <Animated.View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }, st]} />;
}
