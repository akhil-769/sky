import React from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { router } from 'expo-router';
import { space } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { IconButton } from './Button';
import { T } from './T';

export function Screen({ children, scroll = true, bg, dark, pad = true, bottomInset = 0, style, footer }: {
  children: React.ReactNode; scroll?: boolean; bg?: string; dark?: boolean; pad?: boolean; bottomInset?: number; style?: ViewStyle;
  /** Stays put under the scrolling part (the main button of a step). */
  footer?: React.ReactNode;
}) {
  const { t } = useTheme();
  const insets = useSafeAreaInsets();
  const isDark = dark ?? t.dark;
  const inner: ViewStyle = { paddingTop: insets.top + space.s, paddingBottom: (footer ? space.l : insets.bottom + space.xxl) + bottomInset, paddingHorizontal: pad ? space.xl : 0 };
  return (
    <View style={{ flex: 1, backgroundColor: bg ?? t.bg }}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {scroll ? (
          <ScrollView contentContainerStyle={[inner, style]} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>{children}</ScrollView>
        ) : (
          <View style={[{ flex: 1 }, inner, style]}>{children}</View>
        )}
        {footer ? <View style={{ paddingHorizontal: space.xl, paddingTop: space.s, paddingBottom: insets.bottom + space.l }}>{footer}</View> : null}
      </KeyboardAvoidingView>
    </View>
  );
}

/** Editorial top bar: back on the left, a small uppercase kicker, optional right slot. */
export function TopBar({ kicker, right, onBack, color }: { kicker?: string; right?: React.ReactNode; onBack?: () => void; color?: string }) {
  const { t } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginLeft: -10, marginBottom: space.l, minHeight: 44 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <IconButton name="back" label="Back" color={color ?? t.text} onPress={onBack ?? (() => (router.canGoBack() ? router.back() : router.replace('/chats')))} />
        {kicker ? <T v="label" color={color ?? t.textMuted}>{kicker}</T> : null}
      </View>
      {right}
    </View>
  );
}
