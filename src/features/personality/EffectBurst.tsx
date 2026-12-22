import React, { useEffect, useMemo } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { palette } from '@/ui/theme/tokens';

const COUNT = 22;
const DURATION = 2200;
const COLOURS = [palette.lime, palette.pink, palette.electric, palette.sunset, palette.lavender, palette.bloom];

type Particle = { x: number; drift: number; delay: number; spin: number; size: number; colour: string };

/**
 * A one-off arrival animation over the chat. Drawn with plain views on the UI
 * thread (Reanimated): ~22 particles, ~2 s, no touch handling, then it removes
 * itself. The caller skips it when effects are off or Reduce Motion is on.
 */
export function EffectBurst({ kind, seed, onDone }: { kind: 'confetti' | 'hearts'; seed: string; onDone: () => void }) {
  const { width, height } = useWindowDimensions();
  const parts = useMemo<Particle[]>(() => {
    const rnd = seeded(seed);
    return Array.from({ length: COUNT }, () => ({
      x: rnd() * width, drift: (rnd() - 0.5) * 120, delay: rnd() * 500, spin: (rnd() - 0.5) * 720,
      size: kind === 'hearts' ? 18 + rnd() * 16 : 7 + rnd() * 7, colour: COLOURS[Math.floor(rnd() * COLOURS.length)]!,
    }));
  }, [seed, width, kind]);
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withTiming(1, { duration: DURATION + 500, easing: Easing.linear }, (fin) => { if (fin) runOnJS(onDone)(); });
  }, [progress, onDone]);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {parts.map((p, i) => <Bit key={i} p={p} kind={kind} height={height} />)}
    </View>
  );
}

function Bit({ p, kind, height }: { p: Particle; kind: 'confetti' | 'hearts'; height: number }) {
  const t = useSharedValue(0);
  useEffect(() => { t.value = withDelay(p.delay, withTiming(1, { duration: DURATION, easing: Easing.out(Easing.quad) })); }, [t, p.delay]);
  const style = useAnimatedStyle(() => {
    const rise = kind === 'hearts';
    return {
      opacity: t.value < 0.85 ? 1 : (1 - t.value) / 0.15,
      transform: [
        { translateX: p.x + p.drift * t.value },
        { translateY: rise ? height - t.value * height * 0.9 : -40 + t.value * (height + 40) },
        { rotate: `${p.spin * t.value}deg` },
        { scale: rise ? 0.6 + t.value * 0.6 : 1 },
      ],
    };
  });
  return (
    <Animated.View style={[{ position: 'absolute', left: 0, top: 0 }, style]}>
      {kind === 'hearts'
        ? <Animated.Text style={{ fontSize: p.size, color: p.colour }}>♥</Animated.Text>
        : <View style={{ width: p.size, height: p.size * 0.5, borderRadius: 1.5, backgroundColor: p.colour }} />}
    </Animated.View>
  );
}

/** Same seed, same pattern (so both phones see the same burst shape). */
function seeded(seed: string): () => number {
  const st = { h: 0 };
  for (const ch of seed) st.h = (st.h * 31 + ch.charCodeAt(0)) >>> 0;
  return () => { st.h = (st.h * 1664525 + 1013904223) >>> 0; return st.h / 2 ** 32; };
}
