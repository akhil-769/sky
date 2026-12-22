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
    { what: 'Your messages, decrypted', where: 'Encrypted database (SQLCipher, AES-256; key in the OS keystore, this device only)', kept: 'Until they expire. 24 h by default. Deleted rows are overwritten', status: 'live' },
    { what: 'Demo chats', where: 'App memory only', kept: 'Until SKY closes', status: 'prototype' },
    { what: 'Signal identity key (private half)', where: 'OS keystore, this device only', kept: 'Until you sign out, restore elsewhere or delete the account', status: 'live' },
    { what: 'Signal prekeys and session state', where: 'Encrypted database (SQLCipher, key in the OS keystore), this device only', kept: 'One-time keys are deleted as soon as they are used; old signed keys after rotation', status: 'live' },
    { what: 'Who you verified (safety numbers)', where: 'Encrypted database, this device only', kept: 'Until you sign out or forget them', status: 'live' },
    { what: 'Device identity key (private half)', where: 'OS keystore (Keychain / Android Keystore), this device only', kept: 'Until you sign out, restore elsewhere or delete the account', status: 'live' },
    { what: 'Session token', where: 'OS keystore; short-lived access token in memory only', kept: 'Rotated on every refresh', status: 'live' },
    { what: 'Aliases, chat styles, mute, duo-sticker choices', where: 'Encrypted database on this phone; copied end to end to your own devices only', kept: 'Until you change them. The people they’re about never see them', status: 'live' },
    { what: 'Private contact pictures', where: 'Encrypted database, this phone only (not synced)', kept: 'Until you remove them', status: 'live' },
    { what: 'Sticker favourites and recents', where: 'Encrypted database, this phone only', kept: 'Until you change them', status: 'live' },
    { what: 'Selfies for “Build from a selfie”', where: 'Memory only, shrunk to 96 pixels', kept: 'Deleted as soon as the colours are read. Never uploaded; no face data', status: 'live' },
    { what: 'SKY Camera edits', where: 'Flattened in memory, then sent like any photo', kept: 'Camera and edit files deleted at once; only the encrypted result is sent', status: 'live' },
    { what: 'Vault', where: 'Separate encrypted store', kept: 'Until you delete items', status: 'planned', phase: 7 },
  ] },
  { n: '02', title: 'On SKY servers', intro: 'The server relays encrypted data it can’t read. It is built on the assumption it could be compromised.', items: [
    { what: 'Encrypted messages waiting for delivery', where: 'Relay queue (PostgreSQL), with recipient and times. Sealed messages carry no sender', kept: 'Deleted when every one of your devices confirms delivery, or at expiry, whichever comes first', status: 'live' },
    { what: 'Your access key (for sealed messages)', where: 'Relay holds a one-way fingerprint; the key itself goes only to your connections, end to end', kept: 'Replaced when someone who had it is no longer a connection', status: 'live' },
    { what: 'Your linked devices and security alerts', where: 'Identity server: device name, when it was linked or removed, account restores', kept: 'Devices while linked; alerts 90 days', status: 'live' },
    { what: 'Your Ghost Mode choices per connection', where: 'Relay (receipts, typing, Close Circle on/off only)', kept: 'Until you change them or the connection ends', status: 'live' },
    { what: 'Username, SKY ID, public device key', where: 'Identity server (PostgreSQL, row-level security)', kept: 'While your account exists. Deleting the account erases it', status: 'live' },
    { what: 'Profile you chose to share', where: 'Identity server', kept: 'Display name, bio and avatar settings. Strangers see only what you allow', status: 'live' },
    { what: 'Connections, requests and blocks', where: 'Identity server', kept: 'Until you remove them or delete the account', status: 'live' },
    { what: 'Recovery key and PIN', where: 'Identity server holds one-way fingerprints only', kept: 'Never the key or PIN themselves', status: 'live' },
    { what: 'Your Signal public keys (identity, signed and one-time prekeys)', where: 'Key directory, shown only to your connections', kept: 'One-time keys are deleted when handed out; the rest while this device is signed in', status: 'live' },
    { what: 'Key transparency log', where: 'Directory', kept: 'While your account exists', status: 'planned', phase: 10 },
    { what: 'Encrypted photos and voice notes', where: 'Relay storage, readable only by sender and recipient accounts, and only with a ticket that lasts a minute', kept: 'Until the chat timer expires them, the view limit is used up, or the sender deletes the message. Each has its own key, which travels only inside the encrypted message. Location and camera details are removed before sending', status: 'live' },
    { what: 'How many times a photo was opened', where: 'Relay, next to the encrypted photo', kept: 'Deleted with it', status: 'live' },
    { what: 'Encrypted files', where: 'Relay storage, one-time or expiring access', kept: 'Until expiry', status: 'planned', phase: 7 },
    { what: 'Push tokens', where: 'Push service', kept: 'While the device is linked', status: 'planned', phase: 8 },
    { what: 'Presence, last seen, read history', where: 'Nowhere', kept: 'Never stored', status: 'live' },
  ] },
  { n: '03', title: 'Third parties', intro: 'Kept to the minimum needed to work. No ad trackers, no analytics SDKs.', items: [
    { what: 'Apple / Google push', where: 'APNs, FCM', kept: 'A content-free wake-up signal. No names, no text.', status: 'planned', phase: 8 },
    { what: 'GIF provider (GIPHY)', where: 'Through SKY’s proxy', kept: 'Gets your search words, SKY’s address and SKY’s key: not your IP address or who you are. SKY doesn’t log the words. The GIF you send is end-to-end encrypted. Only on servers where it’s set up', status: 'live' },
  ] },
  { n: '04', title: 'What we can’t hide', intro: 'Honest limits. No messenger can fully hide these.', items: [
    { what: 'That your device talks to SKY', where: 'Your network / ISP', kept: 'Network Protection (Tor or proxy) can mask this; off by default', status: 'planned', phase: 7 },
    { what: 'Who messages whom, when, and roughly how much', where: 'Server relay', kept: 'The relay sees recipients, times and sizes on queued messages, and your IP address. Sealed sender hides who sent a message once you’ve both swapped access keys; receipts and typing still show who sent them. Not logged', status: 'live' },
    { what: 'Screenshots and photos of your screen', where: 'Their device', kept: 'Out of SKY’s control. The chat is told when an iPhone or Android 14+ phone takes a screenshot. Android blocks screenshots of an open photo; iPhones can’t. Nobody can stop another camera', status: 'live' },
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
        <T v="small" muted>This page describes SKY’s design. The tags show what is actually built today. SKY is in Phase 6: 1:1 chats use the Signal protocol (Signal’s own libsignal, with post-quantum PQXDH, forward secrecy, safety numbers and sealed sender), on up to five linked devices, with view-limited photos and voice notes, SKY Camera, GIFs and Alias Mode synced across your devices. The Android build is tested; the iPhone build hasn’t been tested yet. Nothing here is claimed before it’s built and tested.</T>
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
