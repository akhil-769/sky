import React, { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedProps, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { glide, ms } from '../motion';
import { useTheme } from '../theme/ThemeProvider';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
/** Only the last minute drains continuously; before that the ring steps with the label. */
const DRAIN_MS = 60_000;

/** Shrinking arc: how much of a message's life is left. */
export function ExpiryRing({ fraction, endsAt, ttlMs, size = 14, color, track, width = 2 }: {
  fraction: number; endsAt: number; ttlMs: number; size?: number; color: string; track: string; width?: number;
}) {
  const { reduceMotion } = useTheme();
  const r = size / 2 - width / 2 - 0.5;
  const c = 2 * Math.PI * r;
  const left = useSharedValue(fraction);
  const draining = !reduceMotion && fraction * ttlMs <= DRAIN_MS;
  const stepped = draining ? 0 : fraction;
  useEffect(() => {
    if (draining) {
      const remaining = Math.max(0, endsAt - Date.now());
      left.set(remaining / ttlMs);
      left.set(withTiming(0, { duration: remaining, easing: Easing.linear }));
    } else left.set(reduceMotion ? stepped : glide(stepped, ms.slow));
    return () => cancelAnimation(left);
  }, [draining, stepped, endsAt, ttlMs, reduceMotion, left]);
  const props = useAnimatedProps(() => ({ strokeDashoffset: c * (1 - left.get()) }), [c]);
  return (
    <View aria-hidden><Svg width={size} height={size}>
      <Circle cx={size / 2} cy={size / 2} r={r} stroke={track} strokeWidth={width} fill="none" />
      <AnimatedCircle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth={width} fill="none"
        strokeDasharray={[c, c]} strokeLinecap="butt" transform={`rotate(-90 ${size / 2} ${size / 2})`} animatedProps={props} />
    </Svg></View>
  );
}
