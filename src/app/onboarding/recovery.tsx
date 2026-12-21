import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { StepHeader } from '@/ui/components/StepHeader';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Tag, Toggle } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { generateRecoveryKey, RECOVERY_KEY_ENTROPY_BITS } from '@/features/identity/codes';
import { recoveryVerifier } from '@/features/identity/secrets';
import { secureRandomBytes } from '@/lib/random';
import { STEPS, useDraft } from '@/features/onboarding/draft';

export default function Recovery() {
  const { t } = useTheme();
  const { set } = useDraft();
  // Generated once for this screen and never put in app state, storage or logs.
  // Only its one-way verifier goes to the server.
  const key = useMemo(() => generateRecoveryKey(secureRandomBytes), []);
  const [ack, setAck] = useState(false);
  const groups = key.split(' ');
  return (
    <Screen>
      <StepHeader step={4} total={STEPS.length} />
      <T v="label" muted>Recovery key · {RECOVERY_KEY_ENTROPY_BITS}-bit</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 12 }}>Write this{'\n'}down. On paper.</T>
      <T muted style={{ marginBottom: 20 }}>With no phone number or email, this key is the only way back into your account on a new phone.</T>

      <View style={{ backgroundColor: t.accent, borderRadius: radius.l, padding: 20, flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {groups.map((g, i) => (
          <View key={i} style={{ width: '22%', flexGrow: 1, paddingVertical: 10, alignItems: 'center', borderRadius: 10, backgroundColor: '#00000014' }}>
            <T v="label" color={t.onAccent} style={{ opacity: 0.6, fontSize: 9 }}>{String(i + 1).padStart(2, '0')}</T>
            <T v="h3" color={t.onAccent} selectable style={{ letterSpacing: 1.5 }}>{g}</T>
          </View>
        ))}
      </View>

      <View style={{ marginTop: 18, borderLeftWidth: 3, borderColor: t.danger, paddingLeft: 14, gap: 6 }}>
        <T v="bodyStrong">If you lose your phone and this key, your account is gone for good.</T>
        <T v="small" muted>SKY can’t reset it for you. We never hold a copy, so there’s nothing to recover from us.</T>
      </View>

      <View style={{ marginTop: 18, padding: 16, borderRadius: 14, backgroundColor: t.surface, gap: 8 }}>
        <Tag kind="live" />
        <T v="small" muted>SKY keeps only a one-way fingerprint of this key, so it can recognise the key without being able to recreate it. On a new phone, choose “I already have a SKY”.</T>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 26, gap: 16 }}>
        <T v="bodyStrong" style={{ flex: 1 }}>I wrote it down somewhere safe</T>
        <Toggle value={ack} onChange={setAck} label="I wrote down my recovery key" />
      </View>
      <Button label="Continue" icon="chevron" full disabled={!ack} onPress={() => { set({ recoveryVerifier: recoveryVerifier(key) }); router.push('/onboarding/pin'); }} style={{ marginTop: 24 }} />
    </Screen>
  );
}
