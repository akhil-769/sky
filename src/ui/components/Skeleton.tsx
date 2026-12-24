import React, { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from 'react-native-reanimated';
import { inOut } from '../motion';
import { useTheme } from '../theme/ThemeProvider';

/** Rows of blank paper, shaped like the list that's coming. Waits a moment first, so a fast load never flashes. */
export function ListSkeleton({ rows = 5, avatar = 54 }: { rows?: number; avatar?: number }) {
  const { t, reduceMotion } = useTheme();
  const o = useSharedValue(0);
  useEffect(() => {
    o.set(withDelay(180, reduceMotion ? withTiming(0.8, { duration: 1 }) : withRepeat(withTiming(0.9, { duration: 760, easing: inOut }), -1, true)));
    return () => cancelAnimation(o);
  }, [o, reduceMotion]);
  const st = useAnimatedStyle(() => ({ opacity: o.get() }));
  return (
    <Animated.View style={st} accessible accessibilityRole="progressbar" accessibilityLabel="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 14, paddingVertical: 14, alignItems: 'center' }}>
          <View style={{ width: avatar, height: avatar, borderRadius: avatar * 0.36, backgroundColor: t.surfaceAlt }} />
          <View style={{ flex: 1, gap: 9 }}>
            <View style={{ height: 14, borderRadius: 4, width: `${[46, 34, 52, 40, 30][i % 5]!}%`, backgroundColor: t.surfaceAlt }} />
            <View style={{ height: 11, borderRadius: 4, width: `${[78, 62, 70, 84, 56][i % 5]!}%`, backgroundColor: t.surface }} />
          </View>
        </View>
      ))}
    </Animated.View>
  );
}
