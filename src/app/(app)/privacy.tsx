import React, { useEffect, useState } from 'react';
import { checkIntegrity, type Integrity } from '@/features/device/integrity';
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
    { what: 'Your messages, decrypted', where: 'Encrypted database (SQLCipher, AES-256; key in the OS keystore, this device only). Never in Google backups; on iPhone also excluded from iCloud and Finder backups', kept: 'Until they expire. 24 h by default. Deleted rows are overwritten', status: 'live' },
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
    { what: 'Locked chats and the Vault', where: 'Sealed inside the encrypted database with a key that only your PIN (Argon2id) or biometric unlock opens. While closed, new messages are sealed on arrival', kept: 'Until you delete them. Locked chats still expire on their timers, even while locked', status: 'live' },
    { what: 'Your PIN', where: 'Nowhere. Only a random salt; the PIN unwraps a key and is never stored', kept: 'Wrong tries are counted on this phone for the lockout', status: 'live' },
    { what: 'Decoy space', where: 'A second sealed space with its own key, opened by the decoy PIN', kept: 'Until you remove it. It protects socially, not against forensic analysis of the phone', status: 'live' },
    { what: 'Files you open', where: 'A temporary copy in SKY’s private cache, for the viewer', kept: 'Deleted when you come back to SKY, or at its next launch. Text opens inside SKY with no copy', status: 'live' },
    { what: 'Network Protection choice', where: 'OS keystore, this phone only', kept: 'Until you change it', status: 'live' },
    { what: 'Push key, VIBE names and mutes', where: 'OS keystore, this phone only (so a notification can show the name you saved)', kept: 'Until you sign out. Locked chats are saved as “Someone”', status: 'live' },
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
    { what: 'Your identity public key in the public key log', where: 'Key transparency log (AKD): username → identity key, append-only, with a signed head per update. Proofs show only the entry asked for', kept: 'Permanently, by design: every key ever published for your username, and a tombstone if you delete the account. Your phone checks it every few hours', status: 'live' },
    { what: 'Your group devices’ public keys in the public key log', where: 'Key transparency log, under a second entry for your username: the group-encryption key of each device you use. Only you, your connections and people in a group with you can look it up', kept: 'Permanently, by design: every set of device keys ever published, so a device added behind your back would stay visible. Groups only add devices whose key is logged', status: 'live' },
    { what: 'What you type', where: 'Your keyboard app. SKY asks every keyboard not to learn from its fields (incognito keyboard): no personal dictionary or suggestions built from your messages, PINs or recovery key', kept: 'Not kept by keyboards that honour it, as Gboard and the major keyboards do. A keyboard can ignore the request; SKY can’t force it', status: 'live' },
    { what: 'Videos you send', where: 'Server, as encrypted bytes only; the key is inside the message. Location, device and time details are removed on your phone before sending', kept: 'Until the chat timer runs out, or after one play with watch once; deleted when you delete it for everyone', status: 'live' },
    { what: 'Photos, voice notes, files and videos in groups', where: 'Server, as encrypted bytes only; the key goes to members inside MLS. Only current members can fetch them', kept: 'Until the group timer runs out; view limits are counted per member', status: 'live' },
    { what: 'Signed approvals to join groups', where: 'Server, readable by the group’s admins: which admin device approved whom (an invite or a request), or your proof that you joined with an invite link, with the time', kept: 'The four newest per person per group; deleted with the group or your account. They let admins’ phones check the member list, so the server can’t add people by itself', status: 'live' },
    { what: 'Encrypted photos and voice notes', where: 'Relay storage, readable only by sender and recipient accounts, and only with a ticket that lasts a minute', kept: 'Until the chat timer expires them, the view limit is used up, or the sender deletes the message. Each has its own key, which travels only inside the encrypted message. Location and camera details are removed before sending', status: 'live' },
    { what: 'How many times a photo was opened', where: 'Relay, next to the encrypted photo', kept: 'Deleted with it', status: 'live' },
    { what: 'Encrypted files (PDFs, documents)', where: 'Relay storage, like photos: own key per file, ticket per download, up to 200 MB per account', kept: 'Until opened once, or the chat timer expires them, or the sender deletes the message. Anyone who opens a file can keep a copy', status: 'live' },
    { what: 'Auto-delete date (only if you turn it on)', where: 'Identity server, readable only by your account', kept: 'Just a date, moved forward when you use SKY, and the date a reminder was sent for (one push, 7 days before). When it passes, the account is deleted', status: 'live' },
    { what: 'Push token (only if you turn notifications on)', where: 'Identity server, with a key this phone made to encrypt its pushes', kept: 'Until you turn notifications off, remove the device, or Google/Apple say it’s gone', status: 'live' },
    { what: 'VIBEs', where: 'Relay: who sent one to whom, the pattern, when, and whether it was delivered', kept: 'One day (for cooldowns and the “Delivered” status). No content', status: 'live' },
    { what: 'Your VIBE settings', where: 'Relay: all connections / people you pick / nobody, who you picked, your cooldown', kept: 'Until you change them. Picks end with the connection', status: 'live' },
    { what: 'Presence, last seen, read history', where: 'Nowhere', kept: 'Never stored', status: 'live' },
  ] },
  { n: '03', title: 'Third parties', intro: 'Kept to the minimum needed to work. No ad trackers, no analytics SDKs.', items: [
    { what: 'Apple / Google push', where: 'APNs, FCM (only if you turn notifications on)', kept: 'An encrypted payload only this phone can open, plus the time. iPhones also show a generic “New VIBE” / “New message”. No names, no text', status: 'live' },
    { what: 'GIF provider (GIPHY)', where: 'Through SKY’s proxy', kept: 'Gets your search words, SKY’s address and SKY’s key: not your IP address or who you are. SKY doesn’t log the words. The GIF you send is end-to-end encrypted. Only on servers where it’s set up', status: 'live' },
  ] },
  { n: '04', title: 'What we can’t hide', intro: 'Honest limits. No messenger can fully hide these.', items: [
    { what: 'That your device talks to SKY', where: 'Your network / ISP', kept: 'Network Protection (Tor via Orbot, Android) can mask this and your IP address; off by default. Your own proxy hides your IP address from SKY, not that you use SKY from that proxy. Not anonymity', status: 'live' },
    { what: 'Who messages whom, when, and roughly how much', where: 'Server relay', kept: 'The relay sees recipients, times and sizes on queued messages, and your IP address. Sealed sender hides who sent a message once you’ve both swapped access keys; receipts and typing still show who sent them. Not logged', status: 'live' },
    { what: 'Screenshots and photos of your screen', where: 'Their device', kept: 'Out of SKY’s control. The chat is told when an iPhone or Android 14+ phone takes a screenshot. Android blocks screenshots of an open photo; iPhones can’t. Nobody can stop another camera', status: 'live' },
  ] },
];

/** Heuristic root/jailbreak/hooking hints (ADR-027). Shown only when something fired. */
function PhoneIntegrity() {
  const { t } = useTheme();
  const [r, setR] = useState<Integrity | null>(null);
  useEffect(() => {
    let live = true;
    checkIntegrity().then((x) => { if (live) setR(x); });
    return () => { live = false; };
  }, []);
  if (r?.state !== 'warning') return null;
  return (
    <View accessibilityRole="alert" style={{ marginTop: 16, padding: 16, borderRadius: radius.m, backgroundColor: t.surface, borderWidth: 1, borderColor: t.danger, gap: 6 }}>
      <T v="bodyStrong" color={t.danger}>{r.title}</T>
      <T v="small">{r.body}</T>
    </View>
  );
}

export default function PrivacyDashboard() {
  const { t } = useTheme();
  return (
    <Screen>
      <TopBar kicker="Privacy dashboard" />
      <T v="mega" style={{ fontSize: 56, lineHeight: 54 }}>Where your{'\n'}stuff lives.</T>
      <PhoneIntegrity />
      <View style={{ marginTop: 16, padding: 16, borderRadius: radius.m, backgroundColor: t.surface, gap: 10 }}>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}><Tag kind="live" /><Tag kind="prototype" /><Tag kind="planned" /></View>
        <T v="small" muted>This page describes SKY’s design. The tags show what is actually built today. SKY is in Phase 12: 1:1 chats use the Signal protocol (Signal’s own libsignal, with post-quantum PQXDH, forward secrecy, safety numbers and sealed sender), on up to five linked devices, with view-limited photos, voice notes and files, locked chats, a sealed Vault, decoy PIN, optional Tor routing on Android, opt-in auto-delete, notifications and Remote VIBEs over encrypted push, group chats encrypted with MLS (RFC 9420, via the audited OpenMLS library) where removed members can’t read anything new, and a public key log (key transparency, Meta’s audited AKD) that your phone checks, so the server can’t quietly swap keys. The Android build is tested. SKY’s iPhone code compiles, but the iPhone app doesn’t build completely yet and hasn’t run on a phone. Nothing here is claimed before it’s built and tested.</T>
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
