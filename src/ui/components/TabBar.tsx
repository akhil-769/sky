import React, { useEffect, useState } from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppState } from '@/state/store';
import { useTheme } from '../theme/ThemeProvider';
import { Press } from './Press';
import { T } from './T';

/**
 * Floating, word-based navigation. No icons: SKY leans on type.
 * An accent slab springs under the active word (instant under reduced motion).
 */
export function TabBar({ state, emitter, navigateToTab, descriptors }: BottomTabBarProps) {
  const { t, reduceMotion } = useTheme();
  const { requests } = useAppState();
  const insets = useSafeAreaInsets();
  const [layouts, setLayouts] = useState<Record<number, { x: number; w: number }>>({});
  const x = useSharedValue(0);
  const w = useSharedValue(0);

  useEffect(() => {
    const l = layouts[state.index];
    if (!l) return;
    if (reduceMotion || w.value === 0) { x.value = withTiming(l.x, { duration: 0 }); w.value = withTiming(l.w, { duration: 0 }); }
    else { x.value = withSpring(l.x, { damping: 18, stiffness: 220 }); w.value = withSpring(l.w, { damping: 18, stiffness: 220 }); }
  }, [state.index, layouts, reduceMotion, x, w]);

  const slab = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }], width: w.value }));

  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: Math.max(insets.bottom, 12) + 4, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 10 }}>
      <View accessibilityRole="tablist" style={{ flexDirection: 'row', backgroundColor: t.dark ? '#000000CC' : t.text, borderRadius: 999, padding: 5, flex: 1, maxWidth: 420,
        shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 10 }}>
        <Animated.View style={[{ position: 'absolute', top: 5, bottom: 5, left: 0, borderRadius: 999, backgroundColor: t.accent }, slab]} />
        {state.routes.map((route, i) => {
          const focused = state.index === i;
          const label = String(descriptors[route.key]?.options.title ?? route.name);
          const badge = route.name === 'people' && requests.length > 0 ? requests.length : 0;
          return (
            <Press key={route.key} scaleTo={0.92}
              accessibilityRole="tab" accessibilityState={{ selected: focused }} accessibilityLabel={badge ? `${label}, ${badge} requests` : label}
              onLayout={(e: LayoutChangeEvent) => { const { x: lx, width } = e.nativeEvent.layout; setLayouts((p) => (p[i]?.x === lx && p[i]?.w === width ? p : { ...p, [i]: { x: lx, w: width } })); }}
              onPress={() => {
                const ev = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
                if (!focused && !ev.defaultPrevented) navigateToTab(route.key);
              }}
              style={{ flex: 1, height: 46, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 3 }}>
              <T v="h3" style={{ fontSize: 14.5, letterSpacing: -0.2 }} color={focused ? t.onAccent : (t.dark ? '#FFFFFFB3' : t.bg + 'CC')}>{label}</T>
              {badge ? <View style={{ minWidth: 15, height: 15, borderRadius: 8, backgroundColor: t.accent2, alignItems: 'center', justifyContent: 'center', marginTop: -10 }}><T v="label" color={t.onAccent2} style={{ fontSize: 9, letterSpacing: 0 }}>{badge}</T></View> : null}
            </Press>
          );
        })}
      </View>
    </View>
  );
}
