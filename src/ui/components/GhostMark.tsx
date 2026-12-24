import React, { useEffect } from 'react';
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';
import { glide, inOut, ms, springs } from '../motion';
import { useTheme } from '../theme/ThemeProvider';

const SHEER = 0.28;
const SHEET = 'M10 104 V48 C10 22 28 6 50 6 C72 6 90 22 90 48 V104 L76 94 L63 106 L50 94 L37 106 L24 94 Z';

/** The SKY ghost: a sheet with a cut hem. It pops up as if from behind something, bobs once, and rests. `still`: no entrance.
 * `sheer`: see-through paper, for someone nobody can see; it fills in when they choose to be seen. */
export function GhostMark({ size = 160, color, eye, still, sheer = false }: { size?: number; color: string; eye: string; still?: boolean; sheer?: boolean }) {
  const { reduceMotion } = useTheme();
  const quiet = still || reduceMotion;
  const y = useSharedValue(quiet ? 0 : 1);
  useEffect(() => {
    if (quiet) { y.set(0); return; }
    y.set(withDelay(220, withSequence(withSpring(-0.06, springs.release), withTiming(0, { duration: ms.slow, easing: inOut }))));
  }, [quiet, y]);
  const s = useAnimatedStyle(() => ({ opacity: 1 - Math.max(0, y.get()) * 0.4, transform: [{ translateY: y.get() * size * 0.7 }, { rotate: `${-6 + y.get() * 14}deg` }] }));
  const fill = useSharedValue(sheer ? SHEER : 1);
  useEffect(() => { fill.set(reduceMotion ? (sheer ? SHEER : 1) : glide(sheer ? SHEER : 1, ms.slow)); }, [sheer, reduceMotion, fill]);
  const body = useAnimatedStyle(() => ({ opacity: fill.get() }));
  return (
    <Animated.View style={[{ width: size, height: size * 1.1 }, s]} aria-hidden>
      <Animated.View style={[{ position: 'absolute' }, body]}>
        <Svg width={size} height={size * 1.1} viewBox="0 0 100 110"><Path d={SHEET} fill={color} /></Svg>
      </Animated.View>
      <Svg width={size} height={size * 1.1} viewBox="0 0 100 110" style={{ position: 'absolute' }}>
        <Path d={SHEET} fill="none" stroke="#0B0D17" strokeWidth={3.5} strokeLinejoin="round" />
        <Circle cx={37} cy={46} r={6} fill={eye} />
        <Circle cx={63} cy={46} r={6} fill={eye} />
        <Path d="M44 62 Q50 66 56 62" stroke={eye} strokeWidth={3} fill="none" strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}
