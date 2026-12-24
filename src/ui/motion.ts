/**
 * How SKY moves. Every animation in the app takes its timing from here, so the whole
 * app feels like one hand made it. Two rules:
 * - only `transform` and `opacity` are animated (cheap on slow phones);
 * - callers pass `on` (effects/Reduce Motion), and "off" always means "already in place".
 */
import { Easing, FadeIn, FadeInDown, FadeOut, Keyframe, ZoomIn, withSpring, withTiming } from 'react-native-reanimated';

export const ms = { tap: 90, fast: 160, base: 240, slow: 420 } as const;

export const springs = {
  /** A finger pushing paper down. */
  press: { damping: 24, stiffness: 520, mass: 0.7 },
  /** Paper coming back up: a little overshoot. */
  release: { damping: 14, stiffness: 320, mass: 0.7 },
  /** Things that land: messages, stamps, badges. */
  land: { damping: 17, stiffness: 240, mass: 0.8 },
  /** Things that slide along an edge and must not overshoot. */
  slide: { damping: 24, stiffness: 300, overshootClamping: true },
} as const;

export const out = Easing.out(Easing.cubic);
export const inOut = Easing.inOut(Easing.cubic);

export const pressDown = (to: number) => {
  'worklet';
  return withSpring(to, springs.press);
};
export const letGo = (to: number) => {
  'worklet';
  return withSpring(to, springs.release);
};
export const glide = (to: number, duration: number = ms.base) => {
  'worklet';
  return withTiming(to, { duration, easing: out });
};

/** Never more than this many rows are staggered: a long list must not make anyone wait. */
export const STAGGER_ROWS = 6;
export const staggerDelay = (i: number) => Math.min(Math.max(0, i), STAGGER_ROWS) * 35;

/** List rows and blocks arriving. `undefined` when motion is off, so they are simply there. */
export const arrive = (on: boolean, i = 0) => (on ? FadeInDown.delay(staggerDelay(i)).duration(ms.base).easing(out) : undefined);
export const appear = (on: boolean, i = 0) => (on ? FadeIn.delay(staggerDelay(i)).duration(ms.base) : undefined);
export const stamp = (on: boolean, delay = 0) => (on ? ZoomIn.delay(delay).springify().damping(13).stiffness(260) : undefined);
export const leave = (on: boolean) => (on ? FadeOut.duration(ms.fast) : undefined);

/**
 * A new message. Mine rises out of the composer; theirs comes in from their side.
 * The chat's own "message animation" setting decides how much it bounces.
 */
const from = (mine: boolean, scale: number) => ({ opacity: 0, transform: [{ translateX: mine ? 0 : -28 }, { translateY: mine ? 30 : 8 }, { scale }] });
const at = (scale: number) => ({ opacity: 1, transform: [{ translateX: 0 }, { translateY: 0 }, { scale }] });
const enters = [false, true].map((mine) => ({
  none: new Keyframe({ 0: from(mine, 1), 100: { ...at(1), easing: out } }).duration(ms.base),
  pop: new Keyframe({ 0: from(mine, 0.8), 65: { ...at(1.03), easing: out }, 100: { ...at(1), easing: inOut } }).duration(300),
  bounce: new Keyframe({ 0: from(mine, 0.6), 45: { ...at(1.08), easing: out }, 70: { ...at(0.97), easing: inOut }, 100: { ...at(1), easing: inOut } }).duration(440),
}));
export const messageIn = (mine: boolean, effect: 'none' | 'pop' | 'bounce') => enters[mine ? 1 : 0]![effect];
