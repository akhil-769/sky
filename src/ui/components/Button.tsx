import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { radius } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { Dots } from './Dots';
import { Icon, type IconName } from './Icon';
import { PaperPress, Press } from './Press';
import { T } from './T';

type Variant = 'accent' | 'accent2' | 'outline' | 'ghost' | 'danger' | 'ink';

/**
 * Solid buttons are cut paper on a hard shadow, and press down onto it. Quiet ones
 * (outline, ghost, danger, small) stay flat, so one action stands out per screen.
 */

export function Button({
  label, onPress, variant = 'accent', size = 'l', icon, disabled, loading, style, full, accessibilityHint, colors: override,
}: {
  label: string; onPress: () => void; variant?: Variant; size?: 'l' | 'm' | 's'; icon?: IconName;
  disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>; full?: boolean; accessibilityHint?: string; colors?: { bg: string; fg: string; shadow?: string };
}) {
  const { t } = useTheme();
  const colors: Record<Variant, { bg: string; fg: string; border?: string; shadow?: string }> = {
    accent: { bg: t.accent, fg: t.onAccent, shadow: t.accent2 },
    accent2: { bg: t.accent2, fg: t.onAccent2, shadow: t.accent },
    outline: { bg: 'transparent', fg: t.text, border: t.text },
    ghost: { bg: t.surfaceAlt, fg: t.text },
    danger: { bg: 'transparent', fg: t.danger, border: t.danger },
    ink: { bg: t.text, fg: t.bg, shadow: t.accent2 },
  };
  const c: { bg: string; fg: string; border?: string; shadow?: string } = override ?? colors[variant];
  const h = size === 'l' ? 58 : size === 'm' ? 46 : 36;
  const face: ViewStyle = {
    height: h, paddingHorizontal: size === 's' ? 14 : 20, borderRadius: size === 's' ? radius.pill : radius.m, backgroundColor: c.bg,
    borderWidth: c.border ? 1.5 : 0, borderColor: c.border, flexDirection: 'row', alignItems: 'center',
    justifyContent: full && !loading ? 'space-between' : 'center', gap: 10,
  };
  const place: ViewStyle = { opacity: disabled ? 0.45 : 1, alignSelf: full ? 'stretch' : 'flex-start' };
  const a11y = { onPress, disabled: disabled || loading, accessibilityLabel: label, accessibilityHint, accessibilityState: { disabled: !!disabled, busy: !!loading } };
  const inside = loading ? <Dots color={c.fg} /> : (
    <>
      <T v={size === 's' ? 'label' : 'h3'} color={c.fg} style={[{ flexShrink: 1 }, size === 'm' ? { fontSize: 17 } : null]}>{label}</T>
      {icon ? <View><Icon name={icon} color={c.fg} size={size === 's' ? 16 : 22} /></View> : null}
    </>
  );
  return c.shadow && size !== 's'
    ? <PaperPress {...a11y} face={face} shadow={c.shadow} drop={size === 'l' ? 5 : 4} style={[place, style]}>{inside}</PaperPress>
    : <Press {...a11y} style={[face, place, style]}>{inside}</Press>;
}

export function IconButton({ name, onPress, label, color, bg, size = 44 }: { name: IconName; onPress: () => void; label: string; color?: string; bg?: string; size?: number }) {
  const { t } = useTheme();
  return (
    <Press onPress={onPress} accessibilityLabel={label} hitSlop={8}
      style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: bg ?? 'transparent' }}>
      <Icon name={name} color={color ?? t.text} />
    </Press>
  );
}
