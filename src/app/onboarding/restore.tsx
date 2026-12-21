import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Tag } from '@/ui/components/Controls';
import { PinPad } from '@/ui/components/PinPad';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useSession } from '@/features/identity/session';
import { validateUsername } from '@/features/identity/username';
import { parseRecoveryKey } from '@/features/identity/secrets';
import { describeError } from '@/net/api';

/**
 * Restore an account on a new phone with the recovery key (and the
 * Registration Lock PIN if one is set). The new phone gets a fresh device key.
 * Every old device and session is signed out.
 */
export default function Restore() {
  const { t } = useTheme();
  const session = useSession();
  const [username, setUsername] = useState('');
  const [key, setKey] = useState('');
  const [needPin, setNeedPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const u = validateUsername(username);
  const k = parseRecoveryKey(key);

  const go = async (pin?: string) => {
    if (!u.ok || !k) return;
    setBusy(true);
    setError(null);
    try {
      const r = await session.recover({ username: u.normalized, recoveryKey: k, pin });
      if (!r.ok) { setNeedPin(true); setBusy(false); return; }
      router.replace('/chats');
    } catch (e) {
      setBusy(false);
      setError(describeError(e));
    }
  };

  return (
    <Screen>
      <TopBar kicker="New phone" />
      <T v="h1">Back again?</T>
      <T muted style={{ marginTop: 8 }}>Bring your SKY to this phone with the recovery key you wrote down.</T>
      <View style={{ marginTop: 14, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: t.line, gap: 8 }}>
        <T v="bodyStrong">Still have your other device?</T>
        <T v="small" muted>Link this one to it instead: both keep working, and your chats come along.</T>
        <Button label="Link to my SKY" size="m" variant="ghost" onPress={() => router.push('/onboarding/link')} />
      </View>

      {needPin ? (
        <View style={{ marginTop: 24, gap: 12 }}>
          <T v="bodyStrong">@{u.ok ? u.normalized : ''} has Registration Lock. Enter the 6-digit PIN.</T>
          {busy ? <T muted>Checking. Stretching the PIN takes a moment on purpose.</T> : <PinPad length={6} error={error ?? undefined} onComplete={(pin) => go(pin)} />}
        </View>
      ) : (
        <>
          <T v="label" muted style={{ marginTop: 26, marginBottom: 6 }}>Username</T>
          <Field value={username} onChangeText={(v) => setUsername(v.replace(/\s/g, '').toLowerCase())} placeholder="yourname" autoCapitalize="none" accessibilityLabel="Username" autoComplete="off" />
          <T v="label" muted style={{ marginTop: 18, marginBottom: 6 }}>Recovery key · 32 characters</T>
          <Field value={key} onChangeText={setKey} placeholder="XXXX XXXX XXXX XXXX XXXX XXXX XXXX XXXX" autoCapitalize="characters" autoCorrect={false}
            accessibilityLabel="Recovery key" autoComplete="off" multiline style={{ minHeight: 64 }} />
          <T v="small" muted style={{ marginTop: 6 }}>Spaces and dashes don’t matter. O and 0, I and 1 are treated the same.</T>
          {error ? <T v="small" color={t.danger} style={{ marginTop: 14 }} accessibilityLiveRegion="assertive">{error}</T> : null}
          <Button label={busy ? 'Checking…' : 'Restore'} icon="chevron" full disabled={!u.ok || !k || busy} onPress={() => go()} style={{ marginTop: 24 }} />
        </>
      )}

      <View style={{ marginTop: 24, padding: 16, borderRadius: 14, backgroundColor: t.surface, gap: 8 }}>
        <Tag kind="live" />
        <T v="small" muted>Restoring signs out every other phone on this account. Your old chats don’t come along: they were only on the old phone, and most have faded by now anyway.</T>
      </View>
    </Screen>
  );
}
