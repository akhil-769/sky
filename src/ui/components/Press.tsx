import React from 'react';
import { Pressable, StyleSheet, View, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { glide, letGo, ms, pressDown } from '../motion';
import { useTheme } from '../theme/ThemeProvider';

const AP = Animated.createAnimatedComponent(Pressable);
type Turn = { rotate: string } | { scale: number };
const NONE: Turn[] = [];

type Props = PressableProps & { style?: StyleProp<ViewStyle>; scaleTo?: number; /** Degrees it turns while held (a sticker peeling off its sheet). */ tilt?: number };

/**
 * Pressable with a small squash. Under Reduce Motion it dims instead of moving.
 * The style's own opacity and transforms are kept: the animation is added on top.
 */
export function Press({ style, children, scaleTo = 0.96, tilt = 0, onPressIn, onPressOut, accessibilityRole = 'button', ...rest }: Props) {
  const { reduceMotion } = useTheme();
  const s = useSharedValue(1);
  const turn = useSharedValue(0);
  const dim = useSharedValue(1);
  const flat = StyleSheet.flatten(style) as ViewStyle | undefined;
  const baseOpacity = typeof flat?.opacity === 'number' ? flat.opacity : 1;
  const baseTransform = Array.isArray(flat?.transform) ? (flat.transform as Turn[]) : NONE;
  const anim = useAnimatedStyle(() => ({ transform: [...baseTransform, { rotate: `${turn.get()}deg` }, { scale: s.get() }], opacity: baseOpacity * dim.get() }), [baseOpacity, baseTransform]);
  return (
    <AP
      {...rest}
      accessibilityRole={accessibilityRole}
      onPressIn={(e) => {
        if (reduceMotion) dim.set(glide(0.7, ms.tap));
        else { s.set(pressDown(scaleTo)); if (tilt) turn.set(pressDown(tilt)); }
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        s.set(letGo(1));
        if (tilt) turn.set(letGo(0));
        dim.set(glide(1, ms.fast));
        onPressOut?.(e);
      }}
      style={[style, anim]}
    >
      {children as React.ReactNode}
    </AP>
  );
}

/**
 * A piece of cut paper lying on its hard shadow. Pressing pushes it down onto the
 * shadow; letting go lifts it back. `style` places it, `face` is the paper itself.
 */
export function PaperPress({ style, face, shadow, drop = 4, children, onPressIn, onPressOut, disabled, accessibilityRole = 'button', ...rest }: PressableProps & {
  style?: StyleProp<ViewStyle>; face: ViewStyle; shadow: string; drop?: number;
}) {
  const { reduceMotion } = useTheme();
  const down = useSharedValue(0);
  const dim = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ translateX: down.get() * drop }, { translateY: down.get() * drop }], opacity: dim.get() }), [drop]);
  return (
    <Pressable
      {...rest}
      disabled={disabled}
      accessibilityRole={accessibilityRole}
      onPressIn={(e) => {
        if (reduceMotion) dim.set(glide(0.75, ms.tap));
        else down.set(pressDown(1));
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        down.set(letGo(0));
        dim.set(glide(1, ms.fast));
        onPressOut?.(e);
      }}
      style={[{ paddingRight: drop, paddingBottom: drop }, style]}
    >
      {disabled ? null : (
        <View style={{ position: 'absolute', top: drop, left: drop, right: 0, bottom: 0, borderRadius: face.borderRadius, backgroundColor: shadow }} />
      )}
      <Animated.View style={[face, anim]}>{children as React.ReactNode}</Animated.View>
    </Pressable>
  );
}
