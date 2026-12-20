import React, { useId } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, Path, Pattern, Rect } from 'react-native-svg';
import type { Personality, WallpaperId } from '../theme/themes';

/**
 * Chat wallpapers, drawn as SVG patterns: crisp at any size, tiny, no image assets.
 * Symbols are filled in the personality's low-contrast pattern colour so text
 * on top always stays readable.
 */
type SymbolId = 'heart' | 'star' | 'sparkle' | 'moon' | 'flower' | 'cloud' | 'bolt' | 'note' | 'ghost' | 'smiley';

const PATHS: Partial<Record<SymbolId, string>> = {
  heart: 'M12 21s-7.5-4.6-9.5-9.2C1.2 8.6 3.3 5 6.8 5c2.1 0 3.7 1.2 5.2 3 1.5-1.8 3.1-3 5.2-3 3.5 0 5.6 3.6 4.3 6.8C19.5 16.4 12 21 12 21z',
  star: 'M12 2.5l2.9 6.2 6.6.7-5 4.5 1.4 6.6L12 17.1l-5.9 3.4 1.4-6.6-5-4.5 6.6-.7z',
  sparkle: 'M12 2c.8 5.2 4.8 9.2 10 10-5.2.8-9.2 4.8-10 10-.8-5.2-4.8-9.2-10-10 5.2-.8 9.2-4.8 10-10z',
  moon: 'M15.5 3a9 9 0 1 0 5.5 15.6A7.5 7.5 0 0 1 15.5 3z',
  cloud: 'M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.4 9.1 4.5 4.5 0 0 0 7 18z',
  bolt: 'M13 2L4 14h6l-1 8 9-12h-6z',
  note: 'M9 18.5a3 3 0 1 1-2-2.8V5l11-2v12.5a3 3 0 1 1-2-2.8V7.3L9 8.6z',
  ghost: 'M5 21V11a7 7 0 0 1 14 0v10l-2.3-1.8L14.3 21 12 19.2 9.7 21l-2.4-1.8z',
};

function Sym({ id, color, bg }: { id: SymbolId; color: string; bg: string }) {
  if (id === 'flower') {
    return (
      <G>
        {[0, 72, 144, 216, 288].map((a) => <Circle key={a} cx={12 + 5.2 * Math.cos((a * Math.PI) / 180)} cy={12 + 5.2 * Math.sin((a * Math.PI) / 180)} r={4.2} fill={color} />)}
        <Circle cx={12} cy={12} r={2.6} fill={bg} />
      </G>
    );
  }
  if (id === 'smiley') {
    return (
      <G>
        <Circle cx={12} cy={12} r={9.5} fill={color} />
        <Circle cx={8.8} cy={10} r={1.4} fill={bg} /><Circle cx={15.2} cy={10} r={1.4} fill={bg} />
        <Path d="M7.8 14a5 5 0 0 0 8.4 0" stroke={bg} strokeWidth={1.8} fill="none" strokeLinecap="round" />
      </G>
    );
  }
  if (id === 'ghost') {
    return <G><Path d={PATHS.ghost!} fill={color} /><Circle cx={9.5} cy={11} r={1.3} fill={bg} /><Circle cx={14.5} cy={11} r={1.3} fill={bg} /></G>;
  }
  return <Path d={PATHS[id]!} fill={color} />;
}

/** [main symbol, accent symbol] for each symbol wallpaper. */
const COMBOS: Partial<Record<WallpaperId, [SymbolId, SymbolId]>> = {
  hearts: ['heart', 'sparkle'], stars: ['star', 'sparkle'], moons: ['moon', 'star'], sparkles: ['sparkle', 'sparkle'],
  flowers: ['flower', 'flower'], clouds: ['cloud', 'star'], bolts: ['bolt', 'sparkle'], notes: ['note', 'note'],
  ghosts: ['ghost', 'sparkle'], smileys: ['smiley', 'heart'],
};

export function Backdrop({ p, wallpaper }: { p: Personality; wallpaper?: WallpaperId | 'default' }) {
  const id = `pt${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const kind: WallpaperId = !wallpaper || wallpaper === 'default' ? p.pattern : wallpaper;
  const c = p.patternColor;
  const combo = COMBOS[kind];
  const pat = (() => {
    if (combo) {
      const [a, b] = combo;
      // Two symbols per 84px tile, different sizes and angles, so the repeat feels hand-placed.
      return (
        <Pattern id={id} width={84} height={84} patternUnits="userSpaceOnUse">
          <G transform="translate(8 8) rotate(-14 12 12) scale(1.15)"><Sym id={a} color={c} bg={p.bg} /></G>
          <G transform="translate(50 46) rotate(16 12 12) scale(0.8)"><Sym id={b} color={c} bg={p.bg} /></G>
          <G transform="translate(56 6) scale(0.42)"><Sym id="sparkle" color={c} bg={p.bg} /></G>
        </Pattern>
      );
    }
    switch (kind) {
      case 'dots': return <Pattern id={id} width={22} height={22} patternUnits="userSpaceOnUse"><Circle cx={3} cy={3} r={1.6} fill={c} /></Pattern>;
      case 'grid': return <Pattern id={id} width={28} height={28} patternUnits="userSpaceOnUse"><Line x1={0} y1={0} x2={28} y2={0} stroke={c} strokeWidth={1} /><Line x1={0} y1={0} x2={0} y2={28} stroke={c} strokeWidth={1} /></Pattern>;
      case 'stripes': return <Pattern id={id} width={18} height={18} patternUnits="userSpaceOnUse" patternTransform="rotate(-30)"><Rect width={7} height={18} fill={c} /></Pattern>;
      case 'rings': return <Pattern id={id} width={60} height={60} patternUnits="userSpaceOnUse"><Circle cx={30} cy={30} r={18} stroke={c} strokeWidth={6} fill="none" /></Pattern>;
      default: return null;
    }
  })();
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width="100%" height="100%">
        <Rect width="100%" height="100%" fill={p.bg} />
        {pat ? <><Defs>{pat}</Defs><Rect width="100%" height="100%" fill={`url(#${id})`} /></> : null}
      </Svg>
    </View>
  );
}
