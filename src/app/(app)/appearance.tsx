import React from 'react';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Row, SectionLabel, Segmented, Toggle } from '@/ui/components/Controls';
import { ThemeCards } from '@/ui/components/ThemeCards';
import { View } from 'react-native';
import { useActions, useAppState } from '@/state/store';

export default function Appearance() {
  const { settings } = useAppState();
  const a = useActions();
  return (
    <Screen>
      <TopBar kicker="Appearance" />
      <T v="h1" style={{ marginBottom: 20 }}>Make it{'\n'}yours.</T>
      <ThemeCards />
      <SectionLabel n="01">Text size</SectionLabel>
      <View style={{ marginTop: 10 }}>
        <Segmented label="Text size" value={settings.textScale} onChange={(textScale) => a.updateSettings({ textScale })} options={[{ value: 0, label: 'Small' }, { value: 1, label: 'Default' }, { value: 2, label: 'Large' }, { value: 3, label: 'Huge' }]} />
      </View>
      <T v="small" muted style={{ marginTop: 8 }}>Your phone’s own text size is also respected.</T>
      <SectionLabel n="02">Motion</SectionLabel>
      <View style={{ marginTop: 10 }}>
        <Segmented label="Reduce motion" value={settings.reduceMotion} onChange={(reduceMotion) => a.updateSettings({ reduceMotion })} options={[{ value: 'system', label: 'Follow phone' }, { value: 'on', label: 'Reduce' }, { value: 'off', label: 'Full motion' }]} />
      </View>
      <Row label="Chat effects" detail="Pop and bounce animations, floating reactions" right={<Toggle label="Chat effects" value={settings.effects} onChange={(effects) => a.updateSettings({ effects })} />} />
      <T v="small" muted style={{ marginTop: 10 }}>Chat fonts and colours are set per chat: open a chat, then ••• → Chat personality.</T>
    </Screen>
  );
}
