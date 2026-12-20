import React from 'react';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Row, SectionLabel, Segmented, Toggle } from '@/ui/components/Controls';
import { ThemeCards } from '@/ui/components/ThemeCards';
import { Text, View } from 'react-native';
import { Press } from '@/ui/components/Press';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { DISPLAY_FONTS, radius, type DisplayFontId } from '@/ui/theme/tokens';
import { useActions, useAppState } from '@/state/store';

export default function Appearance() {
  const { settings } = useAppState();
  const a = useActions();
  const { t } = useTheme();
  return (
    <Screen>
      <TopBar kicker="Appearance" />
      <T v="h1" style={{ marginBottom: 20 }}>Make it{'\n'}yours.</T>
      <ThemeCards />
      <SectionLabel n="01">Headline style</SectionLabel>
      <View style={{ gap: 8, marginTop: 10 }}>
        {(Object.keys(DISPLAY_FONTS) as DisplayFontId[]).map((k) => {
          const f = DISPLAY_FONTS[k];
          const on = settings.displayFont === k;
          return (
            <Press key={k} onPress={() => a.updateSettings({ displayFont: k })} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${f.label} headlines`}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, height: 74, borderRadius: radius.m, backgroundColor: on ? t.accent : t.surfaceAlt }}>
              <Text style={{ fontFamily: f.family, fontSize: 32 * f.size, color: on ? t.onAccent : t.text, letterSpacing: -0.5 * f.tracking }} numberOfLines={1}>Say it.</Text>
              <T v="label" color={on ? t.onAccent : t.textMuted}>{f.label}</T>
            </Press>
          );
        })}
      </View>
      <Row label="Cursive everywhere" detail="Handwritten fonts for buttons, labels, messages and typing. Turn off for plain, extra-readable text." right={<Toggle label="Cursive everywhere" value={settings.cursive} onChange={(cursive) => a.updateSettings({ cursive })} />} />
      <T v="small" muted style={{ marginTop: 8 }}>Pick a chat’s own font in its personality.</T>
      <SectionLabel n="02">Text size</SectionLabel>
      <View style={{ marginTop: 10 }}>
        <Segmented label="Text size" value={settings.textScale} onChange={(textScale) => a.updateSettings({ textScale })} options={[{ value: 0, label: 'Small' }, { value: 1, label: 'Default' }, { value: 2, label: 'Large' }, { value: 3, label: 'Huge' }]} />
      </View>
      <T v="small" muted style={{ marginTop: 8 }}>Your phone’s own text size is also respected.</T>
      <SectionLabel n="03">Motion</SectionLabel>
      <View style={{ marginTop: 10 }}>
        <Segmented label="Reduce motion" value={settings.reduceMotion} onChange={(reduceMotion) => a.updateSettings({ reduceMotion })} options={[{ value: 'system', label: 'Follow phone' }, { value: 'on', label: 'Reduce' }, { value: 'off', label: 'Full motion' }]} />
      </View>
      <Row label="Chat effects" detail="Pop and bounce animations, floating reactions" right={<Toggle label="Chat effects" value={settings.effects} onChange={(effects) => a.updateSettings({ effects })} />} />
      <T v="small" muted style={{ marginTop: 10 }}>Chat fonts and colours are set per chat: open a chat, then ••• → Chat personality.</T>
    </Screen>
  );
}
