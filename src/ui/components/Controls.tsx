import React, { useEffect, useState } from 'react';
import { Pressable, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { springs } from '../motion';
import { CURSIVE_INPUT, DISPLAY_FONTS, fonts, radius } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { Icon } from './Icon';
import { Press } from './Press';
import { T } from './T';

export function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label: string }) {
  const { t, reduceMotion } = useTheme();
  const x = useSharedValue(value ? 1 : 0);
  useEffect(() => { x.value = reduceMotion ? withTiming(value ? 1 : 0, { duration: 0 }) : withSpring(value ? 1 : 0, springs.land); }, [value, reduceMotion, x]);
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: x.value * 22 }] }));
  return (
    <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value }} aria-checked={value} onPress={() => onChange(!value)} hitSlop={10}
      style={{ width: 52, height: 30, borderRadius: 15, padding: 3, backgroundColor: value ? t.accent : t.surfaceAlt, borderWidth: 1, borderColor: value ? t.accent : t.line }}>
      <Animated.View style={[{ width: 22, height: 22, borderRadius: 11, backgroundColor: value ? t.onAccent : t.textMuted }, knob]} />
    </Pressable>
  );
}

export function Segmented<V extends string | number>({ options, value, onChange, label }: { options: { value: V; label: string }[]; value: V; onChange: (v: V) => void; label: string }) {
  const { t } = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Press key={String(o.value)} onPress={() => onChange(o.value)} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={o.label}
            style={{ paddingHorizontal: 14, height: 36, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: on ? t.text : 'transparent', borderWidth: 1, borderColor: on ? t.text : t.line }}>
            <T v="mono" color={on ? t.bg : t.text}>{o.label}</T>
          </Press>
        );
      })}
    </View>
  );
}

/** `code`: for typing in keys and codes; always the protected code lettering. */
export function Field(props: TextInputProps & { big?: boolean; code?: boolean }) {
  const { t, textScale, cursive, displayFont } = useTheme();
  const { big, code, style, ...rest } = props;
  const bodyFont = code ? fonts.displayMedium : cursive ? CURSIVE_INPUT.fontFamily : fonts.body;
  const bodySize = 16 * textScale * (cursive && !code ? CURSIVE_INPUT.scale : 1);
  return (
    <TextInput
      placeholderTextColor={t.textMuted}
      selectionColor={t.accent}
      autoCorrect={false}
      style={[{
        minWidth: 0, fontVariant: ['no-contextual'],
        color: t.text, fontFamily: big ? DISPLAY_FONTS[displayFont].family : bodyFont, fontSize: big ? 34 * DISPLAY_FONTS[displayFont].size : bodySize,
        letterSpacing: code ? 1 : big && displayFont === 'grotesk' ? -1 : 0, paddingVertical: big ? 8 : 12, paddingHorizontal: big ? 0 : 16,
        borderBottomWidth: big ? 2 : 0, borderColor: t.text, backgroundColor: big ? 'transparent' : t.surfaceAlt, borderRadius: big ? 0 : radius.m,
      }, style]}
      {...rest}
    />
  );
}

/** A small status stamp. Use it only when the status can differ: something that is always so needs no tag. */
export function Tag({ kind, text }: { kind: 'live' | 'prototype' | 'planned'; text: string }) {
  const { t } = useTheme();
  const c = kind === 'live' ? { bg: t.accent, fg: t.onAccent } : kind === 'prototype' ? { bg: 'transparent', fg: t.text } : { bg: t.surfaceAlt, fg: t.textMuted };
  return (
    <View style={{ alignSelf: 'flex-start', paddingHorizontal: 7, paddingVertical: 3, borderRadius: radius.s, backgroundColor: c.bg, borderWidth: kind === 'prototype' ? 1 : 0, borderColor: t.textMuted, borderStyle: 'dashed' }}>
      <T v="label" color={c.fg} style={{ fontSize: 9.5, letterSpacing: 1.2 }}>{text}</T>
    </View>
  );
}

export function Row({ label, detail, onPress, right, tag, danger, index }: {
  label: string; detail?: string; onPress?: () => void; right?: React.ReactNode; tag?: React.ReactNode; danger?: boolean; index?: string;
}) {
  const { t } = useTheme();
  const content = (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 15, gap: 14, borderBottomWidth: 1, borderColor: t.line }}>
      {index ? <T v="mono" muted style={{ width: 24 }}>{index}</T> : null}
      <View style={{ flex: 1, gap: 3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <T v="bodyStrong" color={danger ? t.danger : undefined}>{label}</T>
          {tag}
        </View>
        {detail ? <T v="small" muted>{detail}</T> : null}
      </View>
      {right ?? (onPress ? <Icon name="chevron" color={t.textMuted} size={18} /> : null)}
    </View>
  );
  return onPress ? <Press onPress={onPress} scaleTo={0.985} accessibilityLabel={label} accessibilityHint={detail}>{content}</Press> : content;
}

/** The technical small print, folded away behind one line. Nothing is hidden: it opens in place. */
export function HowItWorks({ children, label = 'How this works', style }: { children: string; label?: string; style?: StyleProp<ViewStyle> }) {
  const { t } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={style}>
      <Press onPress={() => setOpen(!open)} scaleTo={0.985} accessibilityLabel={label} accessibilityState={{ expanded: open }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}>
        <T v="small" muted style={{ textDecorationLine: 'underline' }}>{label}</T>
        <View style={{ transform: [{ rotate: open ? '-90deg' : '90deg' }] }}><Icon name="chevron" color={t.textMuted} size={14} /></View>
      </Press>
      {open ? <T v="small" muted style={{ borderLeftWidth: 2, borderColor: t.accent, paddingLeft: 12, paddingBottom: 2 }}>{children}</T> : null}
    </View>
  );
}

export function SectionLabel({ n, children }: { n?: string; children: string }) {
  const { t } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 28, marginBottom: 4 }}>
      {n ? <T v="label" color={t.accent2 === t.onAccent ? t.text : t.textMuted}>{n}</T> : null}
      <T v="label" muted>{children}</T>
      <View style={{ flex: 1, height: 1, backgroundColor: t.line }} />
    </View>
  );
}
