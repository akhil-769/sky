import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Line, Pattern, Rect } from 'react-native-svg';
import type { Personality } from '../theme/themes';

/** Chat wallpaper patterns: drawn, not images, so they stay crisp and tiny. */
export function Backdrop({ p }: { p: Personality }) {
  const c = p.patternColor;
  const pat = (() => {
    switch (p.pattern) {
      case 'dots': return <Pattern id="pt" width={22} height={22} patternUnits="userSpaceOnUse"><Circle cx={3} cy={3} r={1.6} fill={c} /></Pattern>;
      case 'grid': return <Pattern id="pt" width={28} height={28} patternUnits="userSpaceOnUse"><Line x1={0} y1={0} x2={28} y2={0} stroke={c} strokeWidth={1} /><Line x1={0} y1={0} x2={0} y2={28} stroke={c} strokeWidth={1} /></Pattern>;
      case 'stripes': return <Pattern id="pt" width={18} height={18} patternUnits="userSpaceOnUse" patternTransform="rotate(-30)"><Rect width={7} height={18} fill={c} /></Pattern>;
      case 'rings': return <Pattern id="pt" width={60} height={60} patternUnits="userSpaceOnUse"><Circle cx={30} cy={30} r={18} stroke={c} strokeWidth={6} fill="none" /></Pattern>;
      default: return null;
    }
  })();
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
    <Svg width="100%" height="100%">
      <Rect width="100%" height="100%" fill={p.bg} />
      {pat ? <><Defs>{pat}</Defs><Rect width="100%" height="100%" fill="url(#pt)" /></> : null}
    </Svg>
    </View>
  );
}
