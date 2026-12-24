import React from 'react';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { StepHeader } from '@/ui/components/StepHeader';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { AvatarCreator } from '@/features/avatar/AvatarCreator';
import { useDraft, STEPS } from '@/features/onboarding/draft';

export default function SelfStep() {
  const { draft, set } = useDraft();
  const next = () => router.push('/onboarding/recovery');
  return (
    <Screen bg="transparent" footer={
      <Button label="Looks like me" icon="chevron" full onPress={next} />
    }>
      <StepHeader step={3} total={STEPS.length} onSkip={next} />
      <T v="label" muted>SKY Self · optional</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 8 }}>Make your{'\n'}little you.</T>
      <T muted style={{ marginBottom: 20 }}>Your avatar is a tiny settings file drawn on your phone. No photo of your face is needed or kept.</T>
      <AvatarCreator value={draft.avatar} onChange={(avatar) => set({ avatar })} />
      <T v="small" muted style={{ marginTop: 16 }}>You can change everything later in Settings → SKY Self.</T>
    </Screen>
  );
}
