import React, { useEffect } from 'react';
import { useScreenProtection } from '@/features/media/screen';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { palette } from '@/ui/theme/tokens';
import { T } from '@/ui/components/T';
import { useRawAppState } from '@/state/store';
import { purgeOpened } from '@/features/media/files';
import { purgeVideos } from '@/features/media/video';
import { useLock } from './LockProvider';
import { UnlockPanel } from './UnlockPanel';

/**
 * "Lock SKY itself": a full-screen cover over everything until the PIN (or
 * biometrics) is given. The real PIN opens SKY as usual; the decoy PIN opens the
 * decoy view. The cover looks the same either way.
 */
export function AppLockGate() {
  const state = useRawAppState();
  const lock = useLock();
  const insets = useSafeAreaInsets();
  useScreenProtection('applock', state.lock.appLocked || !lock.ready);
  useEffect(() => { purgeOpened(); purgeVideos(); }, []); // leftover temporary copies from last time
  if (!lock.ready) return <View style={cover} />; // never flash content before we know
  if (!state.lock.appLocked) return null;
  return (
    <View style={[cover, { paddingTop: insets.top + 60, paddingHorizontal: 24, alignItems: 'center' }]} accessibilityViewIsModal>
      <StatusBar style="light" />
      <T v="mega" color="#F4F2EC" style={{ fontSize: 64, lineHeight: 64 }}>SKY</T>
      <T color="#A3A9CC" style={{ marginBottom: 28 }}>Enter your PIN</T>
      <UnlockPanel color="#F4F2EC" muted="#A3A9CC" />
    </View>
  );
}

const cover = { position: 'absolute' as const, top: 0, left: 0, right: 0, bottom: 0, backgroundColor: palette.navy900, zIndex: 1000 };
