import React, { useState } from 'react';
import { View } from 'react-native';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, SectionLabel, Tag } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { useActions, useAppState } from '@/state/store';
import { formatPairingCode, isPairingCodeExpired, parsePairingCode, PAIRING_CODE_TTL_MS } from '@/features/identity/codes';
import { useNow } from '@/ui/hooks';

export default function Pairing() {
  const { t } = useTheme();
  const { pairing } = useAppState();
  const a = useActions();
  const now = useNow(1000);
  const [input, setInput] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const expired = pairing ? isPairingCodeExpired(pairing, now) : false;
  const left = pairing ? Math.max(0, pairing.expiresAt - now) : 0;
  const mm = Math.floor(left / 60000), ss = Math.floor((left % 60000) / 1000);

  return (
    <Screen>
      <TopBar kicker="Pairing code" />
      <T v="h1">Meet IRL?{'\n'}Swap a code.</T>
      <T muted style={{ marginTop: 8 }}>Short-lived, one-time codes for connecting in person. Both of you still approve.</T>

      <View style={{ marginTop: 24, padding: 22, borderRadius: radius.l, backgroundColor: t.text, gap: 12 }}>
        <T v="label" color={t.bg}>Your code</T>
        {pairing && !expired ? (
          <>
            <T v="mega" color={t.bg} style={{ fontSize: 50, lineHeight: 54, letterSpacing: 2 }} selectable accessibilityLabel={`Pairing code ${pairing.code.split('').join(' ')}`}>{formatPairingCode(pairing.code)}</T>
            <View style={{ height: 4, backgroundColor: t.bg + '33', borderRadius: 2 }}>
              <View style={{ height: 4, width: `${(left / PAIRING_CODE_TTL_MS) * 100}%`, backgroundColor: t.accent, borderRadius: 2 }} />
            </View>
            <T v="mono" color={t.bg}>expires in {mm}:{String(ss).padStart(2, '0')}</T>
          </>
        ) : (
          <T v="h3" color={t.bg}>{expired ? 'That code expired.' : 'No active code.'}</T>
        )}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button label={pairing && !expired ? 'New code' : 'Generate'} size="m" onPress={a.newPairingCode} />
          {pairing ? <Button label="Revoke" size="m" variant="danger" onPress={a.revokePairingCode} colors={{ bg: 'transparent', fg: t.danger }} /> : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, alignItems: 'center' }}>
        <Tag kind="live" text="Real" /><T v="small" muted style={{ flex: 1 }}>40-bit code from your phone's secure random generator.</T>
      </View>

      <SectionLabel n="01">Enter their code</SectionLabel>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <Field value={input} onChangeText={(v) => { setInput(v.toUpperCase()); setMsg(null); }} placeholder="XXXX-XXXX" autoCapitalize="characters" maxLength={9} style={{ flex: 1, letterSpacing: 2 }} accessibilityLabel="Their pairing code" />
        <Button label="Connect" size="m" variant="ink" disabled={input.length < 8} onPress={() => {
          const code = parsePairingCode(input);
          if (!code) return setMsg({ ok: false, text: 'That doesn’t look like a SKY code (8 letters/numbers).' });
          if (pairing && code === pairing.code) return setMsg({ ok: false, text: 'That’s your own code.' });
          setMsg({ ok: true, text: 'Valid format. Redeeming codes needs the SKY server (Phase 2): it checks expiry, one-time use, and locks after repeated wrong guesses.' });
        }} />
      </View>
      {msg ? <T v="small" color={msg.ok ? t.text : t.danger} style={{ marginTop: 10 }}>{msg.text}</T> : null}
    </Screen>
  );
}
