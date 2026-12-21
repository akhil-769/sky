import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { StepHeader } from '@/ui/components/StepHeader';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Tag } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { validateUsername, USERNAME_MAX } from '@/features/identity/username';
import { checkAvailability } from '@/features/identity/api';
import { describeError } from '@/net/api';
import { useDraft, STEPS } from '@/features/onboarding/draft';

type Check = { name: string; state: 'checking' | 'free' | 'taken' | 'error'; note?: string };

export default function Username() {
  const { t } = useTheme();
  const { draft, set } = useDraft();
  const [value, setValue] = useState(draft.username);
  const [check, setCheck] = useState<Check | null>(null);
  const res = validateUsername(value);
  const touched = value.length > 0;
  const name = res.ok ? res.normalized : '';

  // Ask the server once typing pauses. Format rules run locally first, so only
  // well-formed names are ever sent.
  useEffect(() => {
    if (!name) return;
    let live = true;
    const timer = setTimeout(() => {
      setCheck({ name, state: 'checking' });
      checkAvailability(name)
        .then((r) => { if (live) setCheck({ name, state: r.available ? 'free' : 'taken', note: r.reason }); })
        .catch((e) => { if (live) setCheck({ name, state: 'error', note: describeError(e) }); });
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [name]);

  const current = check?.name === name ? check : null;
  const free = current?.state === 'free';
  const status = !touched ? null
    : !res.ok ? { color: t.danger, text: res.reason }
    : !current || current.state === 'checking' ? { color: t.textMuted, text: `Checking @${name}…` }
    : current.state === 'free' ? { color: t.text, text: `@${name} is yours if you want it` }
    : current.state === 'taken' ? { color: t.danger, text: current.note === 'reserved' ? 'That name is reserved' : `@${name} is taken` }
    : { color: t.danger, text: current.note ?? 'Couldn’t check' };

  return (
    <Screen>
      <StepHeader step={1} total={STEPS.length} />
      <T v="label" muted>Your handle</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 28 }}>Pick a{'\n'}username.</T>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 4 }}>
        <T v="h1" color={t.accent} style={{ marginBottom: 10 }}>@</T>
        <Field big value={value} onChangeText={(v) => setValue(v.replace(/\s/g, '').toLowerCase())} placeholder="yourname" autoCapitalize="none"
          autoFocus maxLength={USERNAME_MAX + 1} style={{ flex: 1 }} accessibilityLabel="Username" textContentType="none" autoComplete="off" />
      </View>
      <View style={{ minHeight: 26, marginTop: 10 }} accessibilityLiveRegion="polite">
        {status ? <T v="small" color={status.color}>{status.text}</T> : <T v="small" muted>3–20 characters · letters, numbers, dot, underscore</T>}
      </View>
      <View style={{ marginTop: 24, padding: 16, borderRadius: 14, backgroundColor: t.surface, gap: 8 }}>
        <Tag kind="live" />
        <T v="small" muted>The SKY server checks that the name is free and applies the same rules again. People can find you only by typing your exact username, and you can turn that off.</T>
      </View>
      <View style={{ marginTop: 32 }}>
        <Button label="Continue" icon="chevron" full disabled={!res.ok || !free} onPress={() => { set({ username: name }); router.push('/onboarding/identity'); }} />
      </View>
    </Screen>
  );
}
