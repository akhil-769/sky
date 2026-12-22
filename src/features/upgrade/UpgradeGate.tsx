import React, { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { setUpgradeListener } from '@/net/api';
import { APP_VERSION } from '@/lib/version';

const STORE = 'market://details?id=app.sky.messenger';

/**
 * Covers the app when the server says this version is too old (426). Used for
 * critical fixes (SECURITY.md); nothing is deleted, and updating brings everything back.
 */
export function UpgradeGate() {
  const { t } = useTheme();
  const [min, setMin] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    setUpgradeListener((m) => setMin(m));
    return () => setUpgradeListener(null);
  }, []);
  if (min === undefined) return null;
  return (
    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: t.bg, padding: 28, justifyContent: 'center', gap: 14 }}
      accessibilityViewIsModal accessibilityLiveRegion="assertive">
      <T v="h1">Update SKY</T>
      <T>This version ({APP_VERSION}) has a problem that a newer one fixes{min ? ` (${min} or later)` : ''}. Your chats and keys stay on this phone; they’re all there after the update.</T>
      <Button label="Open the store" full onPress={() => { Linking.openURL(STORE).catch(() => {}); }} />
    </View>
  );
}
