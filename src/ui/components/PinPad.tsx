import React, { useState } from 'react';
import { View } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { Press } from './Press';
import { T } from './T';

/** Numeric PIN pad. It never stores the PIN; it only hands it to onComplete. */
export function PinPad({ length = 4, onComplete, color, error }: { length?: number; onComplete: (pin: string) => void; color?: string; error?: string }) {
  const { t } = useTheme();
  const ink = color ?? t.text;
  const [pin, setPin] = useState('');
  const press = (d: string) => {
    if (d === '⌫') return setPin((p) => p.slice(0, -1));
    const next = (pin + d).slice(0, length);
    setPin(next);
    if (next.length === length) { setTimeout(() => { onComplete(next); setPin(''); }, 120); }
  };
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'];
  return (
    <View style={{ alignItems: 'center', gap: 28 }}>
      <View style={{ flexDirection: 'row', gap: 16 }} accessibilityLabel={`${pin.length} of ${length} digits entered`}>
        {Array.from({ length }).map((_, i) => (
          <View key={i} style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: ink, backgroundColor: i < pin.length ? ink : 'transparent' }} />
        ))}
      </View>
      {error ? <T v="small" color={t.danger}>{error}</T> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', width: 276, gap: 12, justifyContent: 'center' }}>
        {keys.map((k, i) => k === '' ? <View key={i} style={{ width: 80, height: 64 }} /> : (
          <Press key={i} onPress={() => press(k)} accessibilityLabel={k === '⌫' ? 'Delete' : k}
            style={{ width: 80, height: 64, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: ink + '33' }}>
            <T v="h2" color={ink}>{k}</T>
          </Press>
        ))}
      </View>
    </View>
  );
}
