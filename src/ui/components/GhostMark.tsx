import React, { useEffect } from 'react';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';
import { useTheme } from '../theme/ThemeProvider';

/** The SKY ghost: a sheet with a cut hem. Floats unless reduced motion is on. */
export function GhostMark({ size = 160, color, eye }: { size?: number; color: string; eye: string }) {
  const { reduceMotion } = useTheme();
  const y = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) return;
    y.value = withRepeat(withSequence(withTiming(-10, { duration: 1800, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: 1800, easing: Easing.inOut(Easing.sin) })), -1);
  }, [reduceMotion, y]);
  const s = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }, { rotate: '-6deg' }] }));
  return (
    <Animated.View style={s} aria-hidden>
      <Svg width={size} height={size * 1.1} viewBox="0 0 100 110">
        <Path d="M10 104 V48 C10 22 28 6 50 6 C72 6 90 22 90 48 V104 L76 94 L63 106 L50 94 L37 106 L24 94 Z" fill={color} stroke="#0B0D17" strokeWidth={3.5} strokeLinejoin="round" />
        <Circle cx={37} cy={46} r={6} fill={eye} />
        <Circle cx={63} cy={46} r={6} fill={eye} />
        <Path d="M44 62 Q50 66 56 62" stroke={eye} strokeWidth={3} fill="none" strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}
