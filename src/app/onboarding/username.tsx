import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { StepHeader } from '@/ui/components/StepHeader';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Tag } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { validateUsername, USERNAME_MAX } from '@/features/identity/username';
import { useDraft, STEPS } from '@/features/onboarding/draft';

export default function Username() {
  const { t } = useTheme();
  const { draft, set } = useDraft();
  const [value, setValue] = useState(draft.username);
  const res = validateUsername(value);
  const touched = value.length > 0;
  return (
    <Screen>
      <StepHeader step={1} total={STEPS.length} />
      <T v="label" muted>Your handle</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 28 }}>Pick a{'\n'}username.</T>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 4 }}>
        <T v="h1" color={t.accent2} style={{ marginBottom: 10 }}>@</T>
        <Field big value={value} onChangeText={(v) => setValue(v.replace(/\s/g, '').toLowerCase())} placeholder="yourname" autoCapitalize="none"
          autoFocus maxLength={USERNAME_MAX + 1} style={{ flex: 1 }} accessibilityLabel="Username" textContentType="none" autoComplete="off" />
      </View>
      <View style={{ minHeight: 26, marginTop: 10 }}>
        {touched ? <T v="small" color={res.ok ? t.text : t.danger}>{res.ok ? `@${res.normalized} — looks good` : res.reason}</T> : <T v="small" muted>3–20 characters · letters, numbers, dot, underscore</T>}
      </View>
      <View style={{ marginTop: 24, padding: 16, borderRadius: 14, backgroundColor: t.surface, gap: 8 }}>
        <Tag kind="prototype" />
        <T v="small" muted>Format checks run here. Whether a name is free is checked by the SKY server, which arrives in Phase 2. People can only find you by typing your exact username, and you can turn that off.</T>
      </View>
      <View style={{ marginTop: 32 }}>
        <Button label="Continue" icon="chevron" full disabled={!res.ok} onPress={() => { set({ username: res.normalized }); router.push('/onboarding/identity'); }} />
      </View>
    </Screen>
  );
}
