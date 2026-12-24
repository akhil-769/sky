import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { springs } from '../motion';
import { useTheme } from '../theme/ThemeProvider';
import { Press } from './Press';
import { T } from './T';

/**
 * Numeric PIN pad. It never stores the PIN; it only hands it to onComplete.
 * `attempt` goes up with each refused PIN and shakes the dots once; `busy` keeps the pad
 * in place while a PIN is checked. Neither says anything about which PIN was typed.
 */
export function PinPad({ length = 4, onComplete, color, error, attempt = 0, busy = false, busyText }: {
  length?: number; onComplete: (pin: string) => void; color?: string; error?: string; attempt?: number; busy?: boolean; busyText?: string;
}) {
  const { t, reduceMotion } = useTheme();
  const x = useSharedValue(0);
  useEffect(() => {
    if (!attempt || reduceMotion) return;
    x.set(withSequence(withTiming(-9, { duration: 55 }), withTiming(8, { duration: 70 }), withTiming(-5, { duration: 70 }), withTiming(0, { duration: 60 })));
  }, [attempt, reduceMotion, x]);
  const shake = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }] }));
  const ink = color ?? t.text;
  const [pin, setPin] = useState('');
  const press = (d: string) => {
    if (busy) return;
    if (d === '⌫') return setPin((p) => p.slice(0, -1));
    const next = (pin + d).slice(0, length);
    setPin(next);
    if (next.length === length) { setTimeout(() => { onComplete(next); setPin(''); }, 120); }
  };
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'];
  return (
    <View style={{ alignItems: 'center', gap: 14 }}>
      <Animated.View style={[{ flexDirection: 'row', gap: 16 }, shake]} accessible accessibilityLabel={busy ? 'Checking' : `${pin.length} of ${length} digits entered`}>
        {Array.from({ length }).map((_, i) => <PinDot key={i} on={busy || i < pin.length} color={ink} />)}
      </Animated.View>
      <View style={{ minHeight: 36, justifyContent: 'center', maxWidth: 290 }} accessibilityLiveRegion="polite">
        {busy ? <T v="small" color={ink} align="center" style={{ opacity: 0.8 }}>{busyText ?? 'Checking…'}</T>
          : error ? <T v="small" color={ink} align="center">{error}</T> : null}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', width: 276, gap: 12, justifyContent: 'center', opacity: busy ? 0.35 : 1 }}>
        {keys.map((k, i) => k === '' ? <View key={i} style={{ width: 80, height: 64 }} /> : (
          <Press key={i} onPress={() => press(k)} disabled={busy} accessibilityLabel={k === '⌫' ? 'Delete' : k}
            style={{ width: 80, height: 64, borderRadius: 16, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: ink + '33' }}>
            <T v="h2" color={ink}>{k}</T>
          </Press>
        ))}
      </View>
    </View>
  );
}

function PinDot({ on, color }: { on: boolean; color: string }) {
  const { reduceMotion } = useTheme();
  const s = useSharedValue(on ? 1 : 0);
  useEffect(() => { s.set(reduceMotion ? (on ? 1 : 0) : withSpring(on ? 1 : 0, springs.release)); }, [on, reduceMotion, s]);
  const st = useAnimatedStyle(() => ({ opacity: Math.min(1, s.get() * 2), transform: [{ scale: 0.3 + 0.7 * s.get() }] }));
  return (
    <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: color, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View style={[{ width: 14, height: 14, borderRadius: 7, backgroundColor: color }, st]} />
    </View>
  );
}
