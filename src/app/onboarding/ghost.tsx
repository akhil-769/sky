import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { StepHeader } from '@/ui/components/StepHeader';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { GhostMark } from '@/ui/components/GhostMark';
import { palette } from '@/ui/theme/tokens';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { GHOST_GUARANTEES } from '@/features/ghost/policy';
import { STEPS } from '@/features/onboarding/draft';

export default function GhostStep() {
  const { t } = useTheme();
  return (
    <Screen bg={t.accent} dark={false}>
      <StepHeader step={6} total={STEPS.length} color={t.onAccent} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <View style={{ flex: 1 }}>
          <T v="label" color={t.onAccent}>Ghost Mode · on</T>
          <T v="mega" color={t.onAccent} style={{ marginTop: 10 }}>You start{'\n'}invisible.</T>
        </View>
      </View>
      <View style={{ alignItems: 'flex-end', marginTop: -10, marginBottom: 6 }}>
        <GhostMark size={120} color={palette.softWhite} eye={palette.ink} />
      </View>
      <T color={t.onAccent} style={{ marginBottom: 18 }}>Ghost Mode is on for every account, always. No online dots, no last seen, no typing bubbles, no read receipts.</T>
      <View style={{ borderTopWidth: 2, borderColor: t.onAccent }}>
        {GHOST_GUARANTEES.map((g, i) => (
          <View key={g} style={{ flexDirection: 'row', gap: 14, paddingVertical: 11, borderBottomWidth: 1, borderColor: t.onAccent + '33' }}>
            <T v="mono" color={t.onAccent} style={{ width: 22 }}>{String(i + 1).padStart(2, '0')}</T>
            <T v="bodyStrong" color={t.onAccent}>{g}</T>
          </View>
        ))}
      </View>
      <T v="small" color={t.onAccent} style={{ marginTop: 16, opacity: 0.75 }}>Want a friend to see when you’ve read something? Turn it on for them. They see it only if they turn it on for you too. Nothing changes unless you choose it.</T>
      <Button label="Stay invisible" icon="chevron" full colors={{ bg: t.onAccent, fg: t.accent }} onPress={() => router.push('/onboarding/theme')} style={{ marginTop: 26 }} />
    </Screen>
  );
}
