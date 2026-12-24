import React, { useState } from 'react';
import { Linking, Platform, View } from 'react-native';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Row, SectionLabel, Segmented, Tag, Toggle } from '@/ui/components/Controls';
import { useSheet } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useActions, useAppState, peerId } from '@/state/store';
import { COOLDOWN_CHOICES, useVibes } from '@/features/vibe/VibeProvider';
import type { VibeAudience } from '@/features/vibe/patterns';

const COOLDOWN_LABEL: Record<number, string> = { 10: '10 s', 30: '30 s', 60: '1 min', 300: '5 min', 900: '15 min' };

/** Notifications for this phone, and who may send you VIBEs. */
export default function NotificationsScreen() {
  const { t } = useTheme();
  const s = useAppState();
  const a = useActions();
  const sheet = useSheet();
  const vibes = useVibes();
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!vibes || s.lock.mode === 'decoy') {
    return (
      <Screen>
        <TopBar kicker="Settings" />
        <T v="h1">Notifications</T>
        <T muted style={{ marginTop: 8 }}>Sign in with a real account to use notifications and VIBEs.</T>
      </Screen>
    );
  }
  const push = vibes.push;
  const ios = Platform.OS === 'ios';

  const turnOn = () => sheet.sheet({
    title: 'Turn on notifications?',
    render: (close) => (
      <View style={{ gap: 12 }}>
        <T muted>Next, your phone asks if SKY may send notifications. Here’s what that means:</T>
        <T v="small">• A new message shows only “New message”. Never who sent it or what it says.</T>
        <T v="small">• A VIBE shows the sender’s name as you saved it, and the pattern. Locked chats show “Someone”.</T>
        <T v="small">• Google or Apple deliver the push, but only see that one arrived: what’s inside is encrypted for this phone.</T>
        <T v="small">• {ios ? 'iPhones show a short “New VIBE” or “New message” alert with the normal sound, and iOS decides whether it buzzes.' : 'Each VIBE pattern has its own notification channel you can change in Android’s settings.'} Do Not Disturb and silent mode always win.</T>
        <Button label="Continue" full onPress={async () => {
          close();
          setBusy(true);
          const r = await vibes.enablePush();
          setBusy(false);
          if (r.ok) setNote(r.delivering ? 'On for this phone.' : 'On for this phone, but this SKY server isn’t set up to send pushes yet. VIBEs and messages still arrive while SKY is open.');
          else if (r.reason === 'blocked') setNote('Notifications are turned off for SKY in your phone’s settings. You can turn them on there.');
          else if (r.reason === 'denied') setNote('Not turned on. SKY won’t ask again by itself; everything else keeps working.');
          else if (r.reason === 'offline') setNote('Couldn’t reach SKY’s server. Try again when you’re online.');
          else setNote('This build of SKY has no push service set up, so it can’t receive notifications. Everything works while SKY is open.');
        }} />
      </View>
    ),
  });

  const people = Object.entries(vibes.people).sort(([x], [y]) => x.localeCompare(y));
  const nameOf = (u: string) => { const c = s.contacts[peerId(u)]; return c?.alias ?? c?.displayName ?? `@${u}`; };
  const fail = () => setNote('Couldn’t save that. Check your connection.');

  return (
    <Screen>
      <TopBar kicker="Settings" />
      <T v="h1">Notifications &amp; VIBE</T>
      <T muted style={{ marginTop: 6 }}>Off until you turn it on. SKY never asks at install.</T>

      <SectionLabel n="01">This phone</SectionLabel>
      <View style={{ paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <T v="bodyStrong" style={{ flex: 1 }}>Notifications</T>
          <Tag kind={push.on ? 'live' : 'planned'} text={push.on ? 'On' : 'Off'} />
        </View>
        {push.on ? (
          <>
            {push.delivering === false ? <T v="small" color={t.danger}>This SKY server isn’t set up to send pushes yet.</T> : null}
            <Button label="Turn off for this phone" variant="ghost" onPress={() => { vibes.disablePush().then(() => setNote('Off. SKY no longer gets pushes on this phone.')); }} />
          </>
        ) : push.permission === 'blocked' ? (
          <>
            <T v="small" muted>Notifications are off for SKY in your phone’s settings.</T>
            <Button label="Open phone settings" variant="ghost" onPress={() => { Linking.openSettings().catch(() => {}); }} />
          </>
        ) : (
          <Button label={busy ? 'Turning on…' : 'Turn on notifications'} disabled={busy} onPress={turnOn} />
        )}
        {note ? <T v="small" color={t.accentText}>{note}</T> : null}
        {!ios ? (
          <T v="small" muted>If your phone limits SKY in the background (battery saver), VIBEs can arrive late. After a force-stop, Android delivers nothing until you open SKY again.</T>
        ) : null}
      </View>

      <SectionLabel n="02">Who can send you VIBEs</SectionLabel>
      <View style={{ paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line, gap: 10 }}>
        <Segmented<VibeAudience> label="Who can send you VIBEs" value={vibes.policy}
          onChange={(p) => { a.updateSettings({ vibeAudience: p }); vibes.setPolicy(p).catch(fail); }}
          options={[{ value: 'everyone', label: 'All connections' }, { value: 'friends', label: 'People I pick' }, { value: 'nobody', label: 'Nobody' }]} />
        <T v="small" muted>Either way, both of you have to allow it: you can send a VIBE only to someone who allows you, and only while you allow them.</T>
      </View>
      <View style={{ paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line, gap: 10 }}>
        <T v="bodyStrong">Cooldown</T>
        <Segmented<number> label="Time between two VIBEs from the same person" value={vibes.cooldownS}
          onChange={(c) => { vibes.setCooldown(c).catch(fail); }}
          options={COOLDOWN_CHOICES.map((c) => ({ value: c, label: COOLDOWN_LABEL[c]! }))} />
        <T v="small" muted>The shortest time between two VIBEs from the same person. SKY’s server also caps everyone at 20 an hour to you, and 60 an hour in total.</T>
      </View>

      <SectionLabel n="03">People</SectionLabel>
      {!vibes.ready ? <T v="small" muted style={{ marginTop: 8 }}>Connecting to SKY…</T> : null}
      {vibes.ready && !people.length ? <T v="small" muted style={{ marginTop: 8 }}>No connections yet.</T> : null}
      {people.map(([u, p]) => {
        const mine = vibes.policy === 'everyone' || (vibes.policy === 'friends' && p.picked);
        const both = mine && p.theyAllow;
        const muted = vibes.muted.includes(u);
        return (
          <View key={u} style={{ paddingVertical: 12, borderBottomWidth: 1, borderColor: t.line, gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <T v="bodyStrong">{nameOf(u)}</T>
                <T v="small" muted>{both ? (muted ? 'VIBEs on · muted on this phone' : 'VIBEs on, both ways') : !mine ? 'You haven’t allowed them' : 'Waiting for them to allow you'}</T>
              </View>
              {vibes.policy === 'friends' ? <Toggle label={`Allow VIBEs from ${nameOf(u)}`} value={p.picked} onChange={(v) => { vibes.setPicked(u, v).catch(fail); }} /> : null}
            </View>
            {both ? (
              <Row label="Mute their VIBEs" detail="Still delivered, but silent. They can’t tell." right={<Toggle label={`Mute VIBEs from ${nameOf(u)}`} value={muted} onChange={(m) => vibes.setMuted(u, m)} />} />
            ) : null}
          </View>
        );
      })}

      <SectionLabel n="04">What SKY never does</SectionLabel>
      <T v="small" muted>• Put message text or a sender’s name in a push. Only this phone can read what’s inside.</T>
      <T v="small" muted>• Get around Do Not Disturb or silent mode.</T>
      <T v="small" muted>• Show “vibrated”. The status is “Sent”, then “Delivered to device”.</T>
      <T v="small" muted>• Let blocked people send VIBEs, or show anyone that you’re online.</T>
    </Screen>
  );
}
