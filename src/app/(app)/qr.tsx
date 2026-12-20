import React from 'react';
import { Share, View } from 'react-native';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { QR } from '@/ui/components/QR';
import { Field, SectionLabel, Tag, Toggle } from '@/ui/components/Controls';
import { useSheet } from '@/ui/components/PhaseSheet';
import { SkySelf } from '@/features/avatar/SkySelf';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette, radius } from '@/ui/theme/tokens';
import { useActions, useAppState } from '@/state/store';

export default function QrProfile() {
  const { t } = useTheme();
  const { me, settings } = useAppState();
  const a = useActions();
  const sheet = useSheet();
  // The QR carries a revocable token, not just the username: regenerating it kills old codes (server-checked in Phase 2).
  const payload = `sky://connect/v1?u=${encodeURIComponent(me.username)}&t=${me.qrToken}`;
  const toggle = (k: keyof typeof settings.strangersSee) => (v: boolean) => a.updateSettings({ strangersSee: { ...settings.strangersSee, [k]: v } });

  return (
    <Screen>
      <TopBar kicker="SKY QR profile" />
      <View style={{ backgroundColor: palette.lime, borderRadius: radius.l, padding: 20, overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <View style={{ flex: 1 }}>
            <T v="label" color={palette.ink}>{me.skyId}</T>
            <T v="h1" color={palette.ink} style={{ marginTop: 6, fontSize: me.username.length > 9 ? 30 : 42 }} numberOfLines={1} adjustsFontSizeToFit>@{me.username}</T>
            {me.displayName ? <T color={palette.ink}>{me.displayName}</T> : null}
            {me.status ? <View style={{ marginTop: 8, alignSelf: 'flex-start', backgroundColor: palette.ink, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}><T v="small" color={palette.lime}>{me.status}</T></View> : null}
          </View>
          <View style={{ marginTop: -10, marginRight: -14 }}><SkySelf config={me.avatar} size={110} framing="head" /></View>
        </View>
        {me.bio ? <T color={palette.ink} style={{ marginTop: 8 }}>{me.bio}</T> : null}
        <View style={{ alignItems: 'center', marginTop: 16, padding: 12, backgroundColor: palette.softWhite, borderRadius: radius.m, borderWidth: 3, borderColor: palette.ink }}>
          <QR value={payload} size={220} bg={palette.softWhite} />
        </View>
        <T v="small" color={palette.ink} align="center" style={{ marginTop: 10 }}>Scanning sends a request. You approve before anything connects.</T>
      </View>

      <View style={{ flexDirection: 'row', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
        <Button label="Share" size="m" icon="share" onPress={() => { Share.share({ message: `Add me on SKY: ${payload}` }).catch(() => {}); }} />
        <Button label="Regenerate" size="m" variant="ghost" onPress={a.regenerateQr} accessibilityHint="Old QR codes stop working" />
        <Button label="Scan / import" size="m" variant="outline" onPress={() => sheet.show({
          title: 'Scan a SKY QR', phase: 2,
          body: 'Import a QR screenshot through the system photo picker, which needs no permission, or scan live with SKY Camera. Camera access is asked only when you tap Scan.',
          points: ['Every QR, link and code is validated before use', 'You can also enter a SKY ID by hand'],
        })} />
      </View>
      <T v="small" muted style={{ marginTop: 8 }}>Regenerating revokes your old code. In this prototype it changes the token in the code; the server check arrives in Phase 2.</T>

      <SectionLabel n="01">Profile</SectionLabel>
      <T v="label" muted style={{ marginTop: 10, marginBottom: 6 }}>Bio</T>
      <Field value={me.bio} onChangeText={(bio) => a.updateMe({ bio: bio.slice(0, 120) })} placeholder="optional" accessibilityLabel="Bio" />
      <T v="label" muted style={{ marginTop: 14, marginBottom: 6 }}>Temporary status · clears in 24 h</T>
      <Field value={me.status} onChangeText={(status) => a.updateMe({ status: status.slice(0, 40) })} placeholder="e.g. exam week, slow replies" accessibilityLabel="Temporary status" />

      <SectionLabel n="02">What strangers see</SectionLabel>
      {([['displayName', 'Display name'], ['avatar', 'SKY Self avatar'], ['bio', 'Bio']] as const).map(([k, label]) => (
        <View key={k} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12, borderBottomWidth: 1, borderColor: t.line }}>
          <T v="bodyStrong">{label}</T>
          <Toggle label={`Strangers see ${label}`} value={settings.strangersSee[k]} onChange={toggle(k)} />
        </View>
      ))}
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 12 }}>
        <Tag kind="live" text="Always hidden" /><T v="small" muted style={{ flex: 1 }}>Online status, last seen and activity. Never shown to anyone.</T>
      </View>
    </Screen>
  );
}
