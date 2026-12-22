import React from 'react';
import { Linking, Platform, View } from 'react-native';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { SectionLabel, Tag } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';

const ASKED = [
  { name: 'Notifications', when: 'Only when you turn on notifications or Remote Vibe', why: 'Content-free wake-ups so SKY can fetch and decrypt new messages' },
  { name: 'Camera', when: 'Only when you tap “Scan with camera” or take a photo in SKY Camera', why: 'Scanning a friend’s SKY QR, or a photo you’re about to edit. Never in the background. Pasting a link or picking a photo works without it' },
  { name: 'Microphone', when: 'Only when you tap record on a voice note', why: 'Recording voice notes. Never in the background' },
];
const NEVER = ['Contacts', 'Location', 'Your whole photo library or storage', 'Phone number or SIM', 'Advertising ID'];

export default function Permissions() {
  const { t } = useTheme();
  return (
    <Screen>
      <TopBar kicker="Permissions" />
      <T v="h1">Camera and mic{'\n'}only when you{'\n'}choose.</T>
      <T muted style={{ marginTop: 10 }}>SKY asked for nothing when you installed or set it up. Before any system prompt, SKY explains why first. If you say no, everything else keeps working, and SKY never asks again on its own.</T>
      <SectionLabel n="01">Asked only on demand</SectionLabel>
      {ASKED.map((p) => (
        <View key={p.name} style={{ paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line, gap: 4 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <T v="h3">{p.name}</T>
            <Tag kind="live" text="Only on tap" />
          </View>
          <T v="small"><T v="small" muted>When · </T>{p.when}</T>
          <T v="small"><T v="small" muted>Why · </T>{p.why}</T>
        </View>
      ))}
      <SectionLabel n="02">Never requested</SectionLabel>
      {NEVER.map((n) => (
        <View key={n} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 12, borderBottomWidth: 1, borderColor: t.line }}>
          <T v="bodyStrong" style={{ textDecorationLine: 'line-through' }}>{n}</T>
          <T v="label" muted>Never</T>
        </View>
      ))}
      {Platform.OS !== 'web' ? <Button label="Open system settings" variant="ghost" full icon="chevron" style={{ marginTop: 20 }} onPress={() => { Linking.openSettings().catch(() => {}); }} /> : null}
      <T v="small" muted style={{ marginTop: 14 }}>Sending a photo uses your phone’s own photo picker: SKY gets only the photo you pick, so it needs no access to your library.</T>
      <T v="small" muted style={{ marginTop: 10 }}>On Android SKY asks for only two things, Camera and Microphone, each on first tap. The libraries it uses also declare a few that never show a prompt and open none of your data: internet and network state, vibration, keeping the phone awake while working, the fingerprint/face hardware for the keystore, and screenshot detection (Android 14+, which tells SKY a screenshot happened but can’t see it). Contacts, location, storage and media access are blocked in the build, and CI checks the built app for them. Android backups are disabled.</T>
    </Screen>
  );
}
