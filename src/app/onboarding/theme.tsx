import React, { useState } from 'react';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { StepHeader } from '@/ui/components/StepHeader';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { ThemeCards } from '@/ui/components/ThemeCards';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useActions, useAppState } from '@/state/store';
import { useDraft, STEPS } from '@/features/onboarding/draft';
import { useSession } from '@/features/identity/session';
import { useSkyApi } from '@/features/identity/api';
import { skyIdFromPublicKey } from '@/features/identity/skyId';
import { ApiError, describeError } from '@/net/api';

export default function ThemeStep() {
  const { t } = useTheme();
  const { draft } = useDraft();
  const { settings } = useAppState();
  const { completeOnboarding } = useActions();
  const session = useSession();
  const api = useSkyApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finish = async () => {
    if (!draft.key || !draft.recoveryVerifier) {
      setError('Something was skipped. Go back a few steps.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await session.register({ username: draft.username, key: draft.key, recoveryVerifier: draft.recoveryVerifier, regLock: draft.regLock ?? undefined });
      completeOnboarding({ username: draft.username, displayName: draft.displayName, skyId: skyIdFromPublicKey(draft.key.publicKey), avatar: draft.avatar }, settings.theme);
      // Profile extras are best-effort: the account exists even if this call fails.
      api.updateMe({ display_name: draft.displayName, avatar: draft.avatar, discoverable: settings.discoverable, strangers_see: settings.strangersSee }).catch(() => {});
      router.replace('/chats');
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.code === 'username_taken') {
        setError(describeError(e));
        router.navigate('/onboarding/username');
        return;
      }
      setError(describeError(e));
    }
  };

  return (
    <Screen bg="transparent" footer={
      <Button label={busy ? 'Creating your SKY…' : 'Enter SKY'} icon="chevron" full disabled={busy} onPress={finish} />
    }>
      <StepHeader step={7} total={STEPS.length} />
      <T v="label" muted>Look & feel</T>
      <T v="h1" style={{ marginTop: 8, marginBottom: 20 }}>Pick your{'\n'}mood.</T>
      <ThemeCards />
      <T v="small" muted style={{ marginTop: 14 }}>Every chat can also have its own personality. Change both any time.</T>
      {error ? <T v="small" color={t.danger} style={{ marginTop: 14 }} accessibilityLiveRegion="assertive">{error}</T> : null}
    </Screen>
  );
}
