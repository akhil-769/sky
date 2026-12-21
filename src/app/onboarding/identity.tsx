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
import { createDeviceKey } from '@/features/identity/deviceKey';
import { skyIdFromPublicKey } from '@/features/identity/skyId';
import { useDraft, STEPS } from '@/features/onboarding/draft';

export default function Identity() {
  const { t, reduceMotion } = useTheme();
  const { draft, set } = useDraft();
  const sheet = useSheet();
  // The device identity key is born here, from the OS random generator. It stays in
  // memory until registration, then moves to the OS keystore. It never leaves the phone.
  useEffect(() => { if (!draft.key) set({ key: createDeviceKey() }); }, [draft.key, set]);
  const skyId = draft.key ? skyIdFromPublicKey(draft.key.publicKey) : '';

  return (
    <Screen>
      <StepHeader step={2} total={STEPS.length} />
      <T v="label" muted>Identity</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 20 }}>This is{'\n'}you, on SKY.</T>

      <Animated.View entering={reduceMotion ? undefined : FadeIn.duration(500)} style={{ backgroundColor: t.text, borderRadius: radius.l, padding: 22, gap: 14 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <T v="label" color={t.bg}>SKY ID</T>
          <View style={{ backgroundColor: t.accent, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}><T v="label" color={t.onAccent} style={{ fontSize: 9.5 }}>Your key</T></View>
        </View>
        <T v="h2" color={t.bg} selectable>{skyId || '…'}</T>
        <T v="mono" color={t.bg + 'AA'}>@{draft.username}</T>
      </Animated.View>

      <View style={{ marginTop: 14, padding: 16, borderRadius: 14, backgroundColor: t.surface, gap: 8 }}>
        <Tag kind="live" />
        <T v="small" muted>Your phone just made an identity key. Your SKY ID is that key’s fingerprint, and it stays with your account if you ever restore on a new phone. The private half is kept in the phone’s secure keystore and never leaves it. The server only sees the public half and your signatures.</T>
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
