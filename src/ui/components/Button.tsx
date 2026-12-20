import React from 'react';
import { ActivityIndicator, View, type StyleProp, type ViewStyle } from 'react-native';
import { radius } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { Icon, type IconName } from './Icon';
import { Press } from './Press';
import { T } from './T';

type Variant = 'accent' | 'accent2' | 'outline' | 'ghost' | 'danger' | 'ink';

export function Button({
  label, onPress, variant = 'accent', size = 'l', icon, disabled, loading, style, full, accessibilityHint, colors: override,
}: {
  label: string; onPress: () => void; variant?: Variant; size?: 'l' | 'm' | 's'; icon?: IconName;
  disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>; full?: boolean; accessibilityHint?: string; colors?: { bg: string; fg: string };
}) {
  const { t } = useTheme();
  const colors: Record<Variant, { bg: string; fg: string; border?: string }> = {
    accent: { bg: t.accent, fg: t.onAccent },
    accent2: { bg: t.accent2, fg: t.onAccent2 },
    outline: { bg: 'transparent', fg: t.text, border: t.text },
    ghost: { bg: t.surfaceAlt, fg: t.text },
    danger: { bg: 'transparent', fg: t.danger, border: t.danger },
    ink: { bg: t.text, fg: t.bg },
  };
  const c: { bg: string; fg: string; border?: string } = override ?? colors[variant];
  const h = size === 'l' ? 58 : size === 'm' ? 46 : 36;
  return (
    <Press
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled }}
      style={[{
        height: h, paddingHorizontal: size === 's' ? 14 : 22, borderRadius: radius.pill, backgroundColor: c.bg,
        borderWidth: c.border ? 1.5 : 0, borderColor: c.border, flexDirection: 'row', alignItems: 'center',
        justifyContent: full ? 'space-between' : 'center', gap: 10, opacity: disabled ? 0.4 : 1, alignSelf: full ? 'stretch' : 'flex-start',
      }, style]}
    >
      {loading ? <ActivityIndicator color={c.fg} /> : (
        <>
          <T v={size === 's' ? 'label' : 'h3'} color={c.fg} style={size === 'm' ? { fontSize: 17 } : undefined}>{label}</T>
          {icon ? <View><Icon name={icon} color={c.fg} size={size === 's' ? 16 : 22} /></View> : null}
        </>
      )}
    </Press>
  );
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
