import React from 'react';
import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

/** Shrinking arc: how much of a message's life is left. */
export function ExpiryRing({ fraction, size = 14, color, track }: { fraction: number; size?: number; color: string; track: string }) {
  const r = size / 2 - 2;
  const c = 2 * Math.PI * r;
  return (
    <View aria-hidden><Svg width={size} height={size}>
      <Circle cx={size / 2} cy={size / 2} r={r} stroke={track} strokeWidth={2} fill="none" />
      <Circle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth={2} fill="none"
        strokeDasharray={`${c * fraction} ${c}`} strokeLinecap="round" transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </Svg></View>
  );
}
