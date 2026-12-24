import React, { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { vibeLengthMs, waveLevels } from '@/features/vibe/wave';
import { useTheme } from '@/ui/theme/ThemeProvider';

/**
 * A VIBE drawn as bars from its real timings: tall = buzz, dot = pause. It plays once,
 * in real time, each time `play` goes up; then it rests. It never loops.
 */
export function VibeWave({ timings, color, height = 34, bars = 22, bar = 4, play = 0 }: { timings: number[]; color: string; height?: number; bars?: number; bar?: number; play?: number }) {
  const { reduceMotion } = useTheme();
  const head = useSharedValue(2); // where the playhead is, 0 to 1; past 1 = at rest
  const length = vibeLengthMs(timings);
  useEffect(() => {
    if (!play || reduceMotion) return;
    head.set(0);
    head.set(withTiming(1.35, { duration: length * 1.35, easing: Easing.linear }, (done) => { if (done) head.set(2); }));
    return () => { cancelAnimation(head); head.set(2); };
  }, [play, length, reduceMotion, head]);
  return (
    <View aria-hidden style={{ flexDirection: 'row', alignItems: 'center', gap: Math.max(3, bar * 0.6), height }}>
      {waveLevels(timings, bars).map((l, i) => <Bar key={i} level={l} at={i / bars} head={head} color={color} height={height} width={bar} />)}
    </View>
  );
}

function Bar({ level, at, head, color, height, width }: { level: number; at: number; head: SharedValue<number>; color: string; height: number; width: number }) {
  // A bar jumps as the playhead reaches it, then settles over the next third of the wave.
  const st = useAnimatedStyle(() => {
    const h = head.get();
    if (h >= 1.35) return { opacity: 1, transform: [{ scaleY: 1 }] };
    const since = h - at;
    if (since < 0) return { opacity: 0.35, transform: [{ scaleY: 0.55 }] };
    const kick = Math.max(0, 1 - since / 0.3);
    return { opacity: 1, transform: [{ scaleY: 1 + 0.3 * kick * level }] };
  }, [at, level]);
  const h = Math.max(4, height * (level > 0 ? 0.3 + 0.45 * level : 0));
  return <Animated.View style={[{ width, height: h, borderRadius: width / 2, backgroundColor: color }, st]} />;
}
