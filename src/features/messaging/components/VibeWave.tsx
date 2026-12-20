import React, { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming, cancelAnimation } from 'react-native-reanimated';
import { useTheme } from '@/ui/theme/ThemeProvider';

/** Waveform drawn from a vibration timing pattern: tall bars = buzz, gaps = wait. */
export function VibeWave({ timings, color, height = 34, animate = true, bars = 22 }: { timings: number[]; color: string; height?: number; animate?: boolean; bars?: number }) {
  const total = Math.max(1, timings.reduce((a, b) => a + b, 0));
  const levels = Array.from({ length: bars }, (_, i) => {
    const t = (i / bars) * total;
    let acc = 0;
    for (let j = 0; j < timings.length; j++) {
      acc += timings[j]!;
      if (t < acc) return j % 2 === 1 ? 1 : 0.18;
    }
    return 0.18;
  });
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, height }}>
      {levels.map((l, i) => <Bar key={i} level={l} i={i} color={color} height={height} animate={animate} />)}
    </View>
  );
}

function Bar({ level, i, color, height, animate }: { level: number; i: number; color: string; height: number; animate: boolean }) {
  const { reduceMotion } = useTheme();
  const s = useSharedValue(level);
  useEffect(() => {
    if (!animate || reduceMotion || level < 0.5) { cancelAnimation(s); s.value = level; return; }
    s.value = withDelay(i * 40, withRepeat(withSequence(withTiming(level * 0.45, { duration: 260 }), withTiming(level, { duration: 260 })), -1, true));
    return () => cancelAnimation(s);
  }, [animate, reduceMotion, level, i, s]);
  const st = useAnimatedStyle(() => ({ height: Math.max(4, s.value * height) }));
  return <Animated.View style={[{ width: 4, borderRadius: 2, backgroundColor: color }, st]} />;
}
