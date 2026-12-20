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

export default function Pin() {
  const { t } = useTheme();
  const { draft, set } = useDraft();
  const [mode, setMode] = useState<'ask' | 'enter' | 'confirm' | 'done'>('ask');
  const [first, setFirst] = useState('');
  const [error, setError] = useState<string | undefined>();
  const next = () => router.push('/onboarding/ghost');

  return (
    <Screen>
      <StepHeader step={5} total={STEPS.length} onSkip={next} />
      <T v="label" muted>Registration Lock · optional</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 12 }}>{mode === 'confirm' ? 'Once more.' : mode === 'done' ? 'Locked in.' : 'Guard your\nusername.'}</T>
      {mode === 'ask' ? (
        <>
          <T muted>With a PIN, nobody can take over @{draft.username} on a new phone, even if they get your recovery key, unless they also know the PIN.</T>
          <View style={{ marginTop: 18, padding: 16, borderRadius: 14, backgroundColor: t.surface, gap: 8 }}>
            <Tag kind="prototype" />
            <T v="small" muted>In this prototype the PIN is not saved anywhere. From Phase 2 SKY stores only an Argon2id-derived verifier, never the PIN, and wrong guesses trigger longer and longer lockouts.</T>
          </View>
          <View style={{ gap: 10, marginTop: 28 }}>
            <Button label="Set a 6-digit PIN" full icon="lock" onPress={() => setMode('enter')} />
            <Button label="Not now" variant="ghost" full onPress={next} />
          </View>
        </>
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
            setFirst(''); set({ regLock: true }); setMode('done');
          }} />
        </View>
      )}
    </Screen>
  );
}
