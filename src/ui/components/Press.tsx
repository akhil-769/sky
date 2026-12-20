import React from 'react';
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useTheme } from '../theme/ThemeProvider';

const AP = Animated.createAnimatedComponent(Pressable);

/** Pressable with a small squash on press. Squash is skipped under reduced motion (opacity dip instead). */
export function Press({ style, children, scaleTo = 0.96, ...rest }: PressableProps & { style?: StyleProp<ViewStyle>; scaleTo?: number }) {
  const { reduceMotion } = useTheme();
  const s = useSharedValue(1);
  const o = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: s.value }], opacity: o.value }));
  return (
    <AP
      accessibilityRole={rest.accessibilityRole ?? 'button'}
      onPressIn={(e) => {
        if (reduceMotion) o.value = withTiming(0.7, { duration: 80 });
        else s.value = withSpring(scaleTo, { damping: 20, stiffness: 400 });
        rest.onPressIn?.(e);
      }}
      onPressOut={(e) => {
        s.value = withSpring(1, { damping: 14, stiffness: 260 });
        o.value = withTiming(1, { duration: 120 });
        rest.onPressOut?.(e);
      }}
      {...rest}
      style={[style, anim]}
    >
      {children as React.ReactNode}
    </AP>
  );
}
