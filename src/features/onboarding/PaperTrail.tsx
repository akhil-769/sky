import React, { useEffect } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { usePathname } from 'expo-router';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette } from '@/ui/theme/tokens';

/** Where a shape sits: x and y as a share of the screen (its centre), turn in degrees, and size. */
type Place = [x: number, y: number, turn: number, scale: number];
type Shape = { size: [number, number]; round: number; color: 'accent' | 'accent2' | 'pink' | 'lavender'; at: Record<string, Place> };

const REST = 'rest';
/**
 * Four pieces of cut paper that travel with you through sign-up. They sit big on the
 * welcome screen, then shuffle to a new corner on each step, always clear of the words.
 */
const SHAPES: Shape[] = [
  { size: [150, 150], round: 75, color: 'accent2', at: { index: [0.86, 0.17, 0, 1], username: [0.99, 0.2, 0, 0.62], identity: [1.02, 0.15, 0, 0.5], self: [1.04, 0.14, 0, 0.46], recovery: [1.0, 0.155, 0, 0.42], pin: [0.94, 0.19, 0, 0.6], theme: [0.98, 0.17, 0, 0.55], rest: [1.1, 0.1, 0, 0.5] } },
  { size: [112, 52], round: 26, color: 'accent', at: { index: [0.62, 0.3, -14, 1], username: [0.88, 0.235, -24, 0.45], identity: [0.92, 0.205, 18, 0.45], self: [0.93, 0.2, -30, 0.42], recovery: [0.93, 0.2, 40, 0.38], pin: [0.86, 0.23, 12, 0.45], theme: [0.86, 0.225, -10, 0.5], rest: [1.2, 0.2, 0, 0.5] } },
  { size: [64, 64], round: 10, color: 'pink', at: { index: [0.2, 0.15, 14, 1], username: [0.78, 0.17, 38, 0.42], identity: [0.86, 0.13, -20, 0.36], self: [0.85, 0.135, 62, 0.34], recovery: [0.9, 0.125, 80, 0.32], pin: [0.76, 0.16, -14, 0.42], theme: [0.8, 0.14, 30, 0.4], rest: [1.2, 0.1, 0, 0.5] } },
  { size: [96, 96], round: 0, color: 'lavender', at: { index: [0.02, 0.285, -12, 1], username: [1.0, 0.94, 20, 0.0], identity: [1.0, 0.94, 40, 0], self: [1.0, 0.94, 60, 0], recovery: [1.0, 0.94, 80, 0], pin: [1.0, 0.94, 100, 0], theme: [1.0, 0.94, 120, 0], rest: [-0.2, 0.3, 0, 0] } },
];

export function PaperTrail() {
  const path = usePathname().split('/').pop() || 'index';
  const step = path === 'onboarding' ? 'index' : path;
  return (
    <View pointerEvents="none" aria-hidden style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, overflow: 'hidden' }}>
      {SHAPES.map((s) => <Piece key={s.color} s={s} place={s.at[step] ?? s.at[REST]!} />)}
    </View>
  );
}

function Piece({ s, place }: { s: Shape; place: Place }) {
  const { t, reduceMotion } = useTheme();
  const { width, height } = useWindowDimensions();
  const [px, py, turn, size] = place;
  const x = useSharedValue(px), y = useSharedValue(py), r = useSharedValue(turn), k = useSharedValue(size);
  useEffect(() => {
    const go = (to: number) => (reduceMotion ? to : withSpring(to, { damping: 19, stiffness: 110, mass: 1 }));
    x.set(go(px)); y.set(go(py)); r.set(go(turn)); k.set(go(size));
  }, [px, py, turn, size, reduceMotion, x, y, r, k]);
  const [w, h] = s.size;
  const st = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() * width - w / 2 }, { translateY: y.get() * height - h / 2 }, { rotate: `${r.get()}deg` }, { scale: k.get() }] }), [width, height, w, h]);
  const color = s.color === 'accent' ? t.accent : s.color === 'accent2' ? t.accent2 : s.color === 'pink' ? palette.pink : palette.lavender;
  const paper = { position: 'absolute', width: w, height: h, borderRadius: s.round } as const;
  return (
    <Animated.View style={[{ position: 'absolute', width: w, height: h }, st]}>
      <View style={[paper, { left: 6, top: 6, backgroundColor: '#000000' }]} />
      <View style={[paper, { backgroundColor: color }]} />
    </Animated.View>
  );
}
