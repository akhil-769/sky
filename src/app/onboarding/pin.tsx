import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { StepHeader } from '@/ui/components/StepHeader';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Tag } from '@/ui/components/Controls';
import { PinPad } from '@/ui/components/PinPad';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useDraft, STEPS } from '@/features/onboarding/draft';
import { pinVerifier } from '@/features/identity/secrets';
import { secureRandomBytes } from '@/lib/random';

export default function Pin() {
  const { t } = useTheme();
  const { draft, set } = useDraft();
  const [mode, setMode] = useState<'ask' | 'enter' | 'confirm' | 'working' | 'done'>('ask');
  const [first, setFirst] = useState('');
  const [error, setError] = useState<string | undefined>();
  const next = () => router.push('/onboarding/ghost');
  const skip = () => { set({ regLock: null }); next(); };

  return (
    <Screen>
      <StepHeader step={5} total={STEPS.length} onSkip={skip} />
      <T v="label" muted>Registration Lock · optional</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 12 }}>{mode === 'confirm' ? 'Once more.' : mode === 'done' ? 'Locked in.' : mode === 'working' ? 'Sealing it…' : 'Guard your\nusername.'}</T>
      {mode === 'ask' ? (
        <>
          <T muted>With a PIN, nobody can take over @{draft.username} on a new phone, even if they get your recovery key, unless they also know the PIN.</T>
          <View style={{ marginTop: 18, padding: 16, borderRadius: 14, backgroundColor: t.surface, gap: 8 }}>
            <Tag kind="live" />
            <T v="small" muted>Your phone stretches the PIN with Argon2id and sends only the result. SKY never sees the PIN. Each wrong recovery attempt doubles the wait before the next one, up to a day.</T>
          </View>
          <View style={{ gap: 10, marginTop: 28 }}>
            <Button label="Set a 6-digit PIN" full icon="lock" onPress={() => setMode('enter')} />
            <Button label="Not now" variant="ghost" full onPress={skip} />
          </View>
        </>
      ) : mode === 'working' ? (
        <T muted>Stretching your PIN on this phone. This takes a moment on purpose: it makes guessing slow.</T>
      ) : mode === 'done' ? (
        <>
          <T muted>Registration Lock will be on for @{draft.username}.</T>
          <Button label="Continue" icon="chevron" full onPress={next} style={{ marginTop: 28 }} />
        </>
      ) : (
        <View style={{ marginTop: 24 }}>
          <PinPad length={6} error={error} onComplete={(pin) => {
            if (mode === 'enter') { setFirst(pin); setError(undefined); setMode('confirm'); return; }
            if (pin !== first) { setError('Didn’t match. Start again.'); setFirst(''); setMode('enter'); return; }
            setFirst(''); setMode('working');
            const salt = secureRandomBytes(16);
            pinVerifier(pin, salt)
              .then((verifier) => { set({ regLock: { salt, verifier } }); setMode('done'); })
              .catch(() => { setError('Couldn’t set the PIN. Try again.'); setMode('enter'); });
          }} />
        </View>
      )}
    </Screen>
  );
}
