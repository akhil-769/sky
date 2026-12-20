import React, { useEffect } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeIn } from 'react-native-reanimated';
import { Screen } from '@/ui/components/Screen';
import { StepHeader } from '@/ui/components/StepHeader';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Tag } from '@/ui/components/Controls';
import { useSheet } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { generateSkyIdPreview } from '@/features/identity/codes';
import { secureRandomBytes } from '@/lib/random';
import { useDraft, STEPS } from '@/features/onboarding/draft';

export default function Identity() {
  const { t, reduceMotion } = useTheme();
  const { draft, set } = useDraft();
  const sheet = useSheet();
  useEffect(() => { if (!draft.skyId) set({ skyId: generateSkyIdPreview(secureRandomBytes) }); }, [draft.skyId, set]);

  return (
    <Screen>
      <StepHeader step={2} total={STEPS.length} />
      <T v="label" muted>Identity</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 20 }}>This is{'\n'}you, on SKY.</T>

      <Animated.View entering={reduceMotion ? undefined : FadeIn.duration(500)} style={{ backgroundColor: t.text, borderRadius: radius.l, padding: 22, gap: 14 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <T v="label" color={t.bg}>SKY ID</T>
          <View style={{ backgroundColor: t.accent, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}><T v="label" color={t.onAccent} style={{ fontSize: 9.5 }}>Preview</T></View>
        </View>
        <T v="h2" color={t.bg} selectable>{draft.skyId || '…'}</T>
        <T v="mono" color={t.bg + 'AA'}>@{draft.username}</T>
      </Animated.View>

      <View style={{ marginTop: 14, padding: 16, borderRadius: 14, backgroundColor: t.surface, gap: 8 }}>
        <Tag kind="prototype" />
        <T v="small" muted>From Phase 2, your phone creates an identity key pair in its secure hardware right here, and your SKY ID becomes that key’s fingerprint. For now the ID is random, made with your phone’s secure random generator, and no keys exist yet.</T>
      </View>

      <T v="label" muted style={{ marginTop: 32, marginBottom: 6 }}>Display name · optional</T>
      <Field value={draft.displayName} onChangeText={(v) => set({ displayName: v.slice(0, 32) })} placeholder="Anything. Or nothing." accessibilityLabel="Display name" />
      <T v="small" muted style={{ marginTop: 6 }}>Doesn’t have to be your real name. Strangers don’t see it unless you allow it.</T>

      <T v="label" muted style={{ marginTop: 28, marginBottom: 8 }}>Profile picture · optional</T>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button label="Use SKY Self" size="m" variant="ghost" onPress={() => router.push('/onboarding/self')} />
        <Button label="Choose photo" size="m" variant="outline" onPress={() => sheet.show({
          title: 'Photo picker', phase: 6,
          body: 'SKY will open the system photo picker. It needs no permission: you hand over one photo, not your library.',
          points: ['EXIF data (location, device, time) is removed before upload', 'Encrypted before it leaves your phone'],
        })} />
      </View>

      <View style={{ marginTop: 36 }}>
        <Button label="Continue" icon="chevron" full onPress={() => router.push('/onboarding/self')} />
      </View>
    </Screen>
  );
}
