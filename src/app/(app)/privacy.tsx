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
    { what: 'Messages in real chats (for now)', where: 'App memory only, decrypted', kept: 'Until they expire or SKY closes, whichever is first. Moves to the encrypted database in Phase 4', status: 'live' },
    { what: 'Demo chats', where: 'App memory only', kept: 'Until SKY closes', status: 'prototype' },
    { what: 'Signal identity key (private half)', where: 'OS keystore, this device only', kept: 'Until you sign out, restore elsewhere or delete the account', status: 'live' },
    { what: 'Signal prekeys and session state', where: 'Encrypted database (SQLCipher, key in the OS keystore), this device only', kept: 'One-time keys are deleted as soon as they are used; old signed keys after rotation', status: 'live' },
    { what: 'Who you verified (safety numbers)', where: 'Encrypted database, this device only', kept: 'Until you sign out or forget them', status: 'live' },
    { what: 'Device identity key (private half)', where: 'OS keystore (Keychain / Android Keystore), this device only', kept: 'Until you sign out, restore elsewhere or delete the account', status: 'live' },
    { what: 'Session token', where: 'OS keystore; short-lived access token in memory only', kept: 'Rotated on every refresh', status: 'live' },
    { what: 'Aliases, themes, avatar, filters', where: 'On-device; synced end-to-end to your devices', kept: 'Until you change them', status: 'prototype' },
    { what: 'Vault', where: 'Separate encrypted store', kept: 'Until you delete items', status: 'planned', phase: 7 },
  ] },
  { n: '02', title: 'On SKY servers', intro: 'The server relays encrypted data it can’t read. It is built on the assumption it could be compromised.', items: [
    { what: 'Encrypted messages waiting for delivery', where: 'Relay queue (PostgreSQL), with sender, recipient and times', kept: 'Deleted when your phone confirms delivery, or at expiry, whichever comes first', status: 'live' },
    { what: 'Encrypted voice notes', where: 'Relay storage, readable only by sender and recipient accounts', kept: 'Until the chat timer expires them. The key travels only inside the encrypted message', status: 'live' },
    { what: 'Your Ghost Mode choices per connection', where: 'Relay (receipts, typing, Close Circle on/off only)', kept: 'Until you change them or the connection ends', status: 'live' },
    { what: 'Username, SKY ID, public device key', where: 'Identity server (PostgreSQL, row-level security)', kept: 'While your account exists. Deleting the account erases it', status: 'live' },
    { what: 'Profile you chose to share', where: 'Identity server', kept: 'Display name, bio and avatar settings. Strangers see only what you allow', status: 'live' },
    { what: 'Connections, requests and blocks', where: 'Identity server', kept: 'Until you remove them or delete the account', status: 'live' },
    { what: 'Recovery key and PIN', where: 'Identity server holds one-way fingerprints only', kept: 'Never the key or PIN themselves', status: 'live' },
    { what: 'Your Signal public keys (identity, signed and one-time prekeys)', where: 'Key directory, shown only to your connections', kept: 'One-time keys are deleted when handed out; the rest while this device is signed in', status: 'live' },
    { what: 'Key transparency log', where: 'Directory', kept: 'While your account exists', status: 'planned', phase: 4 },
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
    { what: 'Who messages whom, when, and roughly how much', where: 'Server relay', kept: 'Only on queued messages until delivery or expiry; not logged. Sealed sender (Phase 4) will hide the sender', status: 'live' },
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
        <T v="small" muted>This page describes SKY’s design. The tags show what is actually built today. SKY is in Phase 4: 1:1 chats use the Signal protocol (Signal’s own libsignal, with post-quantum PQXDH, forward secrecy and safety numbers). The Android build is tested; the iPhone build hasn’t been tested yet. Nothing here is claimed before it’s built and tested.</T>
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
