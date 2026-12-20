import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { SectionLabel, Tag } from '@/ui/components/Controls';
import { Button } from '@/ui/components/Button';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';

type Item = { what: string; where: string; kept: string; status: 'live' | 'prototype' | 'planned'; phase?: number };

const SECTIONS: { n: string; title: string; intro: string; items: Item[] }[] = [
  { n: '01', title: 'On this phone', intro: 'Readable only here, protected by keys in your phone’s secure hardware.', items: [
    { what: 'Your messages, decrypted', where: 'Encrypted database (SQLCipher)', kept: 'Until they expire. 24 h by default', status: 'planned', phase: 4 },
    { what: 'Prototype messages', where: 'App memory only', kept: 'Until SKY closes', status: 'prototype' },
    { what: 'Identity private keys', where: 'Keystore / Secure Enclave', kept: 'Until you delete the account', status: 'planned', phase: 2 },
    { what: 'Aliases, themes, avatar, filters', where: 'On-device; synced end-to-end to your devices', kept: 'Until you change them', status: 'prototype' },
    { what: 'Vault', where: 'Separate encrypted store', kept: 'Until you delete items', status: 'planned', phase: 7 },
  ] },
  { n: '02', title: 'On SKY servers', intro: 'The server relays encrypted data it can’t read. It is built on the assumption it could be compromised.', items: [
    { what: 'Encrypted messages waiting for delivery', where: 'Relay queue', kept: 'Deleted on delivery or at expiry, whichever comes first', status: 'planned', phase: 3 },
    { what: 'Username, public keys, prekeys', where: 'Directory + key transparency log', kept: 'While your account exists', status: 'planned', phase: 2 },
    { what: 'Encrypted media & files', where: 'Encrypted object storage, signed short-lived links', kept: 'Until expiry or view limit', status: 'planned', phase: 5 },
    { what: 'Push tokens', where: 'Push service', kept: 'While the device is linked', status: 'planned', phase: 8 },
    { what: 'Presence, last seen, read history', where: 'Nowhere', kept: 'Never stored', status: 'live' },
  ] },
  { n: '03', title: 'Third parties', intro: 'Kept to the minimum needed to work. No ad trackers, no analytics SDKs.', items: [
    { what: 'Apple / Google push', where: 'APNs, FCM', kept: 'A content-free wake-up signal. No names, no text.', status: 'planned', phase: 8 },
    { what: 'GIF provider', where: 'Licensed GIF API', kept: 'Your search words, sent through SKY’s proxy so the provider doesn’t get your IP address', status: 'planned', phase: 6 },
  ] },
  { n: '04', title: 'What we can’t hide', intro: 'Honest limits. No messenger can fully hide these.', items: [
    { what: 'That your device talks to SKY', where: 'Your network / ISP', kept: 'Network Protection (Tor or proxy) can mask this; off by default', status: 'planned', phase: 7 },
    { what: 'Approximate message timing and size', where: 'Server relay', kept: 'Not logged beyond delivery', status: 'planned', phase: 3 },
    { what: 'Screenshots and photos of your screen', where: 'Their device', kept: 'Out of SKY’s control. Alerts where the phone supports them', status: 'planned', phase: 5 },
  ] },
];

export default function PrivacyDashboard() {
  const { t } = useTheme();
  return (
    <Screen>
      <TopBar kicker="Privacy dashboard" />
      <T v="mega" style={{ fontSize: 56, lineHeight: 54 }}>Where your{'\n'}stuff lives.</T>
      <View style={{ marginTop: 16, padding: 16, borderRadius: radius.m, backgroundColor: t.surface, gap: 10 }}>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}><Tag kind="live" /><Tag kind="prototype" /><Tag kind="planned" /></View>
        <T v="small" muted>This page describes SKY's design. The tags show what is actually built today. SKY is in Phase 1: the interface is real, while encryption and servers come in later phases. Nothing here is claimed before it's built and tested.</T>
      </View>
      {SECTIONS.map((s) => (
        <View key={s.n}>
          <SectionLabel n={s.n}>{s.title}</SectionLabel>
          <T v="small" muted style={{ marginTop: 6, marginBottom: 4 }}>{s.intro}</T>
          {s.items.map((it) => (
            <View key={it.what} style={{ paddingVertical: 12, borderBottomWidth: 1, borderColor: t.line, gap: 4 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 10 }}>
                <T v="bodyStrong" style={{ flex: 1 }}>{it.what}</T>
                <Tag kind={it.status} text={it.status === 'planned' ? `Phase ${it.phase}` : undefined} />
              </View>
              <T v="small"><T v="small" muted>Where · </T>{it.where}</T>
              <T v="small"><T v="small" muted>Kept · </T>{it.kept}</T>
            </View>
          ))}
        </View>
      ))}
      <SectionLabel n="05">Permissions</SectionLabel>
      <T v="small" muted style={{ marginTop: 6 }}>Camera and mic only when you choose. Never contacts, location or your whole photo library.</T>
      <Button label="See every permission" variant="ghost" icon="chevron" full onPress={() => router.push('/permissions')} style={{ marginTop: 12 }} />
    </Screen>
  );
}
