import React from 'react';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { StepHeader } from '@/ui/components/StepHeader';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { ThemeCards } from '@/ui/components/ThemeCards';
import { useActions, useAppState } from '@/state/store';
import { useDraft, STEPS } from '@/features/onboarding/draft';

export default function ThemeStep() {
  const { draft } = useDraft();
  const { settings } = useAppState();
  const { completeOnboarding } = useActions();
  return (
    <Screen>
      <StepHeader step={7} total={STEPS.length} />
      <T v="label" muted>Look & feel</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 20 }}>Pick your{'\n'}mood.</T>
      <ThemeCards />
      <T v="small" muted style={{ marginTop: 14 }}>Every chat can also have its own personality. Change both any time.</T>
      <Button label="Enter SKY" icon="chevron" full style={{ marginTop: 28 }} onPress={() => {
        completeOnboarding({ username: draft.username, displayName: draft.displayName, skyId: draft.skyId, avatar: draft.avatar }, settings.theme);
        router.replace('/chats');
      }} />
    </Screen>
  );
}
