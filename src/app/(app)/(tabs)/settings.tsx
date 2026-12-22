import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Row, SectionLabel, Segmented, Tag, Toggle } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { useSheet } from '@/ui/components/PhaseSheet';
import { SkySelf } from '@/features/avatar/SkySelf';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { APP_THEMES } from '@/ui/theme/themes';
import { radius } from '@/ui/theme/tokens';
import { useActions, useAppState } from '@/state/store';
import type { AutoDelete } from '@/state/types';
import { AUTO_DELETE_DAYS } from '@/features/identity/types';
import { useSkyApi } from '@/features/identity/api';
import { useLock } from '@/features/lock/LockProvider';
import { useMessenger } from '@/features/messaging/MessengerProvider';
import { BlockedSheet, LeaveSheet, RegistrationLockSheet } from '@/features/identity/AccountSheets';

export default function Settings() {
  const { t } = useTheme();
  const s = useAppState();
  const a = useActions();
  const sheet = useSheet();
  const api = useSkyApi();
  const alerts = useMessenger().securityAlerts.length;
  const setDiscoverable = (discoverable: boolean) => {
    a.updateSettings({ discoverable });
    api.updateMe({ discoverable }).catch(() => a.updateSettings({ discoverable: !discoverable }));
  };
  const setAutoDelete = (autoDelete: AutoDelete) => {
    const before = s.settings.autoDelete;
    a.updateSettings({ autoDelete });
    api.updateMe({ auto_delete_days: AUTO_DELETE_DAYS[autoDelete] }).catch(() => {
      a.updateSettings({ autoDelete: before });
      sheet.show({ title: 'Not changed', phase: 7, body: 'SKY couldn’t reach its server, so the setting wasn’t saved. Try again when you’re online.' });
    });
  };
  const planned = (title: string, phase: number, body: string, points?: string[]) => () => sheet.show({ title, phase, body, points });
  const lock = useLock();

  // Decoy view: only harmless settings. No account, security or sign-out controls.
  if (s.lock.mode === 'decoy') {
    return (
      <Screen bottomInset={90}>
        <T v="mega" style={{ marginTop: 8 }}>Settings</T>
        <SectionLabel n="01">Appearance</SectionLabel>
        <Row label="Theme, text size, motion" detail={APP_THEMES[s.settings.theme].name} onPress={() => router.push('/appearance')} />
        <SectionLabel n="02">Storage</SectionLabel>
        <Row label="SKY Vault" detail="Notes, images, documents" onPress={() => router.push('/vault')} />
        <SectionLabel n="03">Permissions</SectionLabel>
        <Row label="Every permission, explained" detail="Nothing granted. Nothing requested." onPress={() => router.push('/permissions')} />
        <SectionLabel n="04">Lock</SectionLabel>
        <Row label="Lock SKY now" onPress={() => { lock.close().catch(() => {}); a.setAppLocked(true); }} />
      </Screen>
    );
  }

  return (
    <Screen bottomInset={90}>
      <T v="mega" style={{ marginTop: 8 }}>Settings</T>

      <Press onPress={() => router.push('/qr')} accessibilityLabel="Your profile and QR" scaleTo={0.98}
        style={{ marginTop: 18, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: radius.l, backgroundColor: t.accent2 }}>
        <View style={{ width: 74, height: 74, borderRadius: 24, backgroundColor: t.accent, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
          <SkySelf config={s.me.avatar} size={84} framing="head" shadow="transparent" />
        </View>
        <View style={{ flex: 1 }}>
          <T v="h2" color={t.onAccent2} numberOfLines={1}>@{s.me.username}</T>
          <T v="mono" color={t.onAccent2} style={{ opacity: 0.8 }}>{s.me.skyId}</T>
          <T v="small" color={t.onAccent2} style={{ opacity: 0.8 }}>Profile · QR · what strangers see</T>
        </View>
      </Press>

      <SectionLabel n="01">Account</SectionLabel>
      <Row label="SKY Self" detail="Your avatar, stickers, saved looks" onPress={() => router.push('/self')} />
      <Row label="Recovery key" detail="The paper copy you wrote down" onPress={() => sheet.sheet({ title: 'Recovery key', render: () => (
        <View style={{ gap: 10 }}>
          <T>Your recovery key was shown once, when you joined. SKY never stored it, only a one-way fingerprint, so it can’t be shown again.</T>
          <T v="small" muted>Lost it? While this phone works your account is fine, and a second linked device (Linked devices) keeps it reachable if this one is lost. Rotating the recovery key itself is planned.</T>
        </View>
      ) })} />
      <Row label="Registration Lock" detail={s.me.registrationLock ? 'On · PIN needed to restore' : 'Off'} tag={s.me.registrationLock ? <Tag kind="live" text="On" /> : undefined}
        onPress={() => sheet.sheet({ title: 'Registration Lock', render: (close) => <RegistrationLockSheet close={close} /> })} />
      <Row label="Linked devices" detail="Up to five · link a tablet, laptop or new phone" tag={<Tag kind="live" />} onPress={() => router.push('/devices')} />
      <View style={{ paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line, gap: 10 }}>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}><T v="bodyStrong">Delete account if inactive</T><Tag kind="live" text={s.settings.autoDelete === 'off' ? 'Off' : 'On'} /></View>
        <Segmented<AutoDelete> label="Auto-delete after inactivity" value={s.settings.autoDelete} onChange={setAutoDelete}
          options={[{ value: 'off', label: 'Off' }, { value: '30d', label: '30 d' }, { value: '90d', label: '90 d' }, { value: '6m', label: '6 mo' }, { value: '1y', label: '1 yr' }]} />
        <T v="small" muted>{s.settings.autoDelete === 'off'
          ? 'Off: your account stays until you delete it.'
          : 'If you don’t open SKY on any of your devices for this long, SKY’s server deletes your account and everything it holds for you. Opening SKY resets the clock.'}</T>
        <T v="small" muted>The server keeps only the date, not when you were online, and only while this is on. Contacts only ever see “deleted”, never why. Reminders 7 days and 1 day before need notifications (Phase 8), so for now there are none.</T>
      </View>

      <SectionLabel n="02">Privacy</SectionLabel>
      <Row label="Ghost Mode" detail="Active by default. Read receipts, typing, Close Circle" tag={<Tag kind="live" text="On" />} onPress={() => router.push('/ghost')} />
      <Row label="Privacy dashboard" detail="What’s stored, where and for how long" onPress={() => router.push('/privacy')} />
      <Row label="Discoverable by username" detail="Exact-match search only" right={<Toggle label="Discoverable by username" value={s.settings.discoverable} onChange={setDiscoverable} />} />
      <Row label="Message requests & filters" detail={`${s.settings.requestFilters.length} filters`} onPress={() => router.push('/requests')} />
      <Row label="Group invites from non-friends" right={<Toggle label="Group invites from non-friends" value={s.settings.groupInvitesFromStrangers} onChange={(groupInvitesFromStrangers) => a.updateSettings({ groupInvitesFromStrangers })} />} />
      <View style={{ paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line, gap: 10 }}>
        <T v="bodyStrong">Who can send you Vibes</T>
        <Segmented label="Who can send you Vibes" value={s.settings.vibeAudience} onChange={(vibeAudience) => a.updateSettings({ vibeAudience })}
          options={[{ value: 'everyone', label: 'Everyone' }, { value: 'friends', label: 'Friends only' }, { value: 'nobody', label: 'Nobody' }]} />
        <T v="small" muted>Even then, both of you must allow Vibes for each other.</T>
      </View>
      <Row label="Blocked" detail="People who can’t find or request you" onPress={() => sheet.sheet({ title: 'Blocked', render: () => <BlockedSheet /> })} />
      <Row label="Network Protection" detail="Tor via Orbot or your own proxy · off by default" onPress={() => router.push('/network')} />

      <SectionLabel n="03">Security</SectionLabel>
      <Row label="Chat lock, app lock & Vault PIN" detail={lock.hasPin ? `On${lock.settings.appLock ? ' · SKY locks itself' : ''}${lock.settings.biometric ? ' · biometrics' : ''}` : 'Off · set a PIN'} tag={lock.hasPin ? <Tag kind="live" text="On" /> : undefined} onPress={() => router.push('/lock-settings')} />
      <Row label="Locked chats" detail="Sealed with your PIN, hidden from the inbox" onPress={() => router.push('/locked')} />
      <Row label="Decoy PIN" detail={lock.hasPin ? 'Opens a harmless decoy Vault and inbox' : 'Set a PIN first'} onPress={() => router.push('/lock-settings')} />
      <Row label="Safety numbers" detail="In each chat’s ••• menu: compare 60 digits or scan" onPress={planned('Safety numbers', 4, 'Open a chat, tap ••• and choose “Verify safety number”. Compare 60 digits or scan each other’s code. A key change shows a warning you can’t dismiss without looking. A key transparency log comes in Phase 10.')} />
      <Row label="Security alerts" detail={alerts ? `${alerts} new · devices added or removed, restores` : 'New device, removal, restore'} tag={<Tag kind="live" text={alerts ? `${alerts} new` : undefined} />} onPress={() => router.push('/devices')} />

      <SectionLabel n="04">Appearance</SectionLabel>
      <Row label="Theme, text size, motion" detail={`${APP_THEMES[s.settings.theme].name} · ${s.settings.reduceMotion === 'system' ? 'motion follows phone' : s.settings.reduceMotion === 'on' ? 'reduced motion' : 'full motion'}`} onPress={() => router.push('/appearance')} />

      <SectionLabel n="05">Storage</SectionLabel>
      <Row label="SKY Vault" detail="Notes, images, documents" onPress={() => router.push('/vault')} />
      <Row label="Notifications" detail="Off. Asked only when you turn them on" onPress={planned('Notifications', 8, 'Push notifications contain no message text or sender names. They only wake SKY to fetch and decrypt on your phone. Previews are hidden for locked chats.')} />

      <SectionLabel n="06">Permissions</SectionLabel>
      <Row label="Every permission, explained" detail="Nothing granted. Nothing requested." onPress={() => router.push('/permissions')} />

      <SectionLabel n="07">Leave</SectionLabel>
      <Row label="Sign out of this phone" onPress={() => sheet.sheet({ title: 'Sign out?', render: (close) => <LeaveSheet kind="signout" close={close} /> })} />
      <Row label="Delete account" detail="Erase everything on SKY’s server" onPress={() => sheet.sheet({ title: 'Delete your account?', render: (close) => <LeaveSheet kind="delete" close={close} /> })} />

      <View style={{ marginTop: 30, gap: 4 }}>
        <T v="label" muted>SKY · v0.7.0 · Phase 7</T>
        <T v="small" muted>Real chats with your connections are end-to-end encrypted with the Signal protocol. Demo chats are marked “Prototype”. See docs/PHASES.md.</T>
      </View>
    </Screen>
  );
}
