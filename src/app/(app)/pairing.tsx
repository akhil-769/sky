import React, { useState } from 'react';
import { View } from 'react-native';
import { Screen, TopBar } from '@/ui/components/Screen';
import { Code, T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, SectionLabel, Tag } from '@/ui/components/Controls';
import { ContactAvatar } from '@/ui/components/People';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { fonts, radius } from '@/ui/theme/tokens';
import { PAIRING_CODE_TTL_MS, parsePairingCode } from '@/features/identity/codes';
import { useSkyApi } from '@/features/identity/api';
import type { Profile } from '@/features/identity/types';
import { DEFAULT_AVATAR, sanitizeAvatar } from '@/features/avatar/config';
import { ApiError, describeError } from '@/net/api';
import { useNow } from '@/ui/hooks';

type Mine = { code: string; expiresAt: number };

export default function Pairing() {
  const { t } = useTheme();
  const api = useSkyApi();
  const now = useNow(1000);
  const [mine, setMine] = useState<Mine | null>(null);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [joined, setJoined] = useState<Profile | null>(null);
  const expired = mine ? now >= mine.expiresAt : false;
  const left = mine ? Math.max(0, mine.expiresAt - now) : 0;
  const mm = Math.floor(left / 60000), ss = Math.floor((left % 60000) / 1000);

  const generate = async () => {
    setBusy(true);
    try {
      const r = await api.createPairing();
      setMine({ code: r.code, expiresAt: Date.now() + r.expires_in * 1000 });
    } catch (e) {
      setMsg({ ok: false, text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };
  const revoke = async () => {
    setMine(null);
    await api.cancelPairing().catch(() => {});
  };
  const redeem = async () => {
    const code = parsePairingCode(input);
    if (!code) return setMsg({ ok: false, text: 'That doesn’t look like a SKY code (8 letters/numbers).' });
    setBusy(true);
    setMsg(null);
    try {
      const p = await api.redeemPairing(code);
      setJoined(p);
      setInput('');
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError && e.status === 404 ? 'That code isn’t valid. It may have expired or already been used.' : describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar kicker="Pairing code" />
      <T v="h1">Meet IRL?{'\n'}Swap a code.</T>
      <T muted style={{ marginTop: 8 }}>Short-lived, one-time codes for connecting in person. Typing someone’s code connects you both straight away, so share yours only with the person in front of you.</T>

      <View style={{ marginTop: 24, padding: 22, borderRadius: radius.l, backgroundColor: t.text, gap: 12 }}>
        <T v="label" color={t.bg}>Your code</T>
        {mine && !expired ? (
          <>
            <T v="code" color={t.bg} style={{ fontFamily: fonts.display, fontSize: 46, lineHeight: 54, letterSpacing: 2 }} selectable accessibilityLabel={`Pairing code ${mine.code.replace('-', '').split('').join(' ')}`}>{mine.code}</T>
            <View style={{ height: 4, backgroundColor: t.bg + '33', borderRadius: 2 }}>
              <View style={{ height: 4, width: `${(left / PAIRING_CODE_TTL_MS) * 100}%`, backgroundColor: t.accent, borderRadius: 2 }} />
            </View>
            <T v="mono" color={t.bg}>expires in {mm}:{String(ss).padStart(2, '0')} · works once</T>
          </>
        ) : (
          <T v="h3" color={t.bg}>{expired ? 'That code expired.' : 'No active code.'}</T>
        )}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button label={mine && !expired ? 'New code' : 'Generate'} size="m" onPress={generate} disabled={busy} />
          {mine && !expired ? <Button label="Revoke" size="m" variant="danger" onPress={revoke} colors={{ bg: 'transparent', fg: t.danger }} /> : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, alignItems: 'center' }}>
        <T v="small" muted style={{ flex: 1 }}>Made by the SKY server. It lasts 5 minutes and works once. After 5 wrong guesses a phone has to wait.</T>
      </View>

      <SectionLabel n="01">Enter their code</SectionLabel>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <Field code value={input} onChangeText={(v) => { setInput(v.toUpperCase()); setMsg(null); }} placeholder="XXXX-XXXX" autoCapitalize="characters" maxLength={9} style={{ flex: 1, letterSpacing: 2 }} accessibilityLabel="Their pairing code" autoCorrect={false} />
        <Button label="Connect" size="m" variant="ink" disabled={input.replace(/[\s-]/g, '').length < 8 || busy} onPress={redeem} />
      </View>
      {msg ? <T v="small" color={msg.ok ? t.text : t.danger} style={{ marginTop: 10 }} accessibilityLiveRegion="polite">{msg.text}</T> : null}
      {joined ? (
        <View style={{ marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.m, backgroundColor: t.surface }} accessibilityLiveRegion="polite">
          <ContactAvatar avatar={joined.avatar ? sanitizeAvatar(joined.avatar) : DEFAULT_AVATAR} size={48} />
          <View style={{ flex: 1 }}>
            <T v="bodyStrong">@{joined.username}</T>
            <T v="small" muted><Code>{joined.sky_id}</Code> · connected</T>
          </View>
          <Tag kind="live" text="Connected" />
        </View>
      ) : null}
    </Screen>
  );
}
