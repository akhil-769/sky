import React, { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { Share, View } from 'react-native';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { QR } from '@/ui/components/QR';
import { Field, SectionLabel, Tag, Toggle } from '@/ui/components/Controls';
import { SkySelf } from '@/features/avatar/SkySelf';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette, radius } from '@/ui/theme/tokens';
import { useActions, useAppState } from '@/state/store';
import { useSkyApi } from '@/features/identity/api';
import { KEYS, getSecure, setSecure } from '@/storage/secure';
import { describeError } from '@/net/api';

export default function QrProfile() {
  const { t } = useTheme();
  const { me, settings } = useAppState();
  const a = useActions();
  const api = useSkyApi();
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The QR carries a revocable server token, not the username. Only its hash is on
  // the server; the token itself is kept in the keystore so the code stays stable
  // between launches until you regenerate it.
  const rotate = async () => {
    setError(null);
    try {
      const r = await api.rotateQr();
      await setSecure(KEYS.qrToken, r.link);
      setLink(r.link);
    } catch (e) {
      setError(describeError(e));
    }
  };
  useEffect(() => {
    let live = true;
    getSecure(KEYS.qrToken).then((saved) => {
      if (!live) return;
      if (saved) setLink(saved);
      else rotate();
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per visit
  }, []);

  const toggle = (k: keyof typeof settings.strangersSee) => (v: boolean) => {
    const strangersSee = { ...settings.strangersSee, [k]: v };
    a.updateSettings({ strangersSee });
    api.updateMe({ strangers_see: strangersSee }).catch(() => a.updateSettings({ strangersSee: settings.strangersSee }));
  };

  return (
    <Screen>
      <TopBar kicker="SKY QR profile" />
      <View style={{ backgroundColor: t.accent, borderRadius: radius.l, padding: 20, overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <View style={{ flex: 1 }}>
            <T v="label" color={t.onAccent}>{me.skyId}</T>
            <T v="h1" color={t.onAccent} style={{ marginTop: 6, fontSize: me.username.length > 9 ? 30 : 42 }} numberOfLines={1} adjustsFontSizeToFit>@{me.username}</T>
            {me.displayName ? <T color={t.onAccent}>{me.displayName}</T> : null}
            {me.status ? <View style={{ marginTop: 8, alignSelf: 'flex-start', backgroundColor: t.onAccent, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}><T v="small" color={t.accent}>{me.status}</T></View> : null}
          </View>
          <View style={{ marginTop: -10, marginRight: -14 }}><SkySelf config={me.avatar} size={110} framing="head" /></View>
        </View>
        {me.bio ? <T color={t.onAccent} style={{ marginTop: 8 }}>{me.bio}</T> : null}
        <View style={{ alignItems: 'center', marginTop: 16, padding: 12, backgroundColor: palette.softWhite, borderRadius: radius.m, borderWidth: 3, borderColor: palette.ink }}>
          {link ? <QR value={link} size={220} bg={palette.softWhite} /> : <View style={{ width: 220, height: 220, alignItems: 'center', justifyContent: 'center' }}><T v="small" color={palette.ink}>{error ?? 'Making your code…'}</T></View>}
        </View>
        <T v="small" color={t.onAccent} align="center" style={{ marginTop: 10 }}>Scanning sends a request. You approve before anything connects.</T>
      </View>

      <View style={{ flexDirection: 'row', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
        <Button label="Share" size="m" icon="share" disabled={!link} onPress={() => { if (link) Share.share({ message: `Add me on SKY: ${link}` }).catch(() => {}); }} />
        <Button label="Regenerate" size="m" variant="ghost" onPress={rotate} accessibilityHint="Old QR codes and links stop working" />
        <Button label="Scan a code" size="m" variant="outline" onPress={() => router.push('/scan')} />
      </View>
      <T v="small" muted style={{ marginTop: 8 }}>Regenerating kills your old code and every link you shared, straight away.</T>

      <SectionLabel n="01">Profile</SectionLabel>
      <T v="label" muted style={{ marginTop: 10, marginBottom: 6 }}>Bio</T>
      <Field value={me.bio} onChangeText={(bio) => a.updateMe({ bio: bio.slice(0, 120) })} onEndEditing={() => { api.updateMe({ bio: me.bio }).catch(() => {}); }} placeholder="optional" accessibilityLabel="Bio" />
      <T v="label" muted style={{ marginTop: 14, marginBottom: 6 }}>Temporary status · on this phone only for now</T>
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
