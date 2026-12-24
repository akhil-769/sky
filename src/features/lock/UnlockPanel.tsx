import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Dots } from '@/ui/components/Dots';
import { PinPad } from '@/ui/components/PinPad';
import { Button } from '@/ui/components/Button';
import { T } from '@/ui/components/T';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { formatDuration } from '@/lib/time';
import { useNow } from '@/ui/hooks';
import { useLock } from './LockProvider';
import type { Space } from './lockKeys';

/**
 * The one unlock screen (locked chats, Vault, app lock). Its wording and behaviour
 * are the same whichever PIN is typed, so nothing on screen tells the two apart.
 */
export function UnlockPanel({ color, muted, onUnlocked, autoBiometric = true }: { color?: string; muted?: string; onUnlocked?: (s: Space) => void; autoBiometric?: boolean }) {
  const { t } = useTheme();
  const lock = useLock();
  const now = useNow(1000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [, setTick] = useState(0);
  const wait = lock.waitMs();
  void now; // re-render each second while waiting

  const bio = lock.settings.biometric && lock.biometricsAvailable;
  useEffect(() => {
    if (!bio || !autoBiometric) return;
    let live = true;
    lock.unlockBiometric().then((ok) => { if (ok && live) onUnlocked?.('real'); }).catch(() => {});
    return () => { live = false; };
  // Only once, when the panel appears.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tryPin = async (pin: string) => {
    if (lock.waitMs()) return;
    setBusy(true); setError(undefined);
    try {
      const r = await lock.unlock(pin);
      if (r.ok) { onUnlocked?.(r.space); return; }
      if (r.wiped) return;
      setError(r.waitMs ? `Wrong PIN. Try again in ${formatDuration(r.waitMs)}.` : 'Wrong PIN.');
      setTick((x) => x + 1);
    } finally { setBusy(false); }
  };

  return (
    <View style={{ gap: 14, alignItems: 'center' }}>
      {busy ? (
        <View style={{ height: 380, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <Dots color={color ?? t.text} />
          <T v="small" color={muted} align="center">Checking. This takes a moment on purpose: it makes guessing slow.</T>
        </View>
      ) : wait ? (
        <View style={{ height: 380, alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          <T v="h3" color={color}>Too many wrong PINs</T>
          <T color={muted} align="center">Try again in {formatDuration(wait)}. Each wrong PIN makes the wait longer.</T>
        </View>
      ) : (
        <PinPad length={6} color={color} error={error} onComplete={tryPin} />
      )}
      {bio && !busy ? <Button label="Use biometrics" variant="ghost" icon="lock" onPress={() => { lock.unlockBiometric().then((ok) => { if (ok) onUnlocked?.('real'); }).catch(() => {}); }} /> : null}
    </View>
  );
}
