import React from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';
import { arrive, stamp } from '../motion';
import { useTheme } from '../theme/ThemeProvider';
import { palette } from '../theme/tokens';
import { Button } from './Button';
import { T } from './T';

export type Scene = 'quiet' | 'search' | 'people' | 'faded' | 'locked';

/** One cut-out shape on its hard shadow. */
function Cut({ d, fill, shadow, dx = 5, dy = 5 }: { d: string; fill: string; shadow: string; dx?: number; dy?: number }) {
  return <><Path d={d} fill={shadow} transform={`translate(${dx} ${dy})`} /><Path d={d} fill={fill} /></>;
}

/** Cut-paper drawings for empty places. Flat colour, hard shadows, drawn here: no image files. */
export function PaperScene({ scene, a, b, shadow, width = 168 }: { scene: Scene; a: string; b: string; shadow: string; width?: number }) {
  const ink = palette.ink, paper = palette.softWhite;
  return (
    <Svg width={width} height={width * 0.7} viewBox="0 0 168 118" aria-hidden>
      {scene === 'quiet' ? (
        <>
          <G transform="rotate(-6 58 44)"><Cut d="M14 18 H100 V64 H36 L20 80 V64 H14 Z" fill={a} shadow={shadow} /><Path d="M28 34 H82 M28 48 H62" stroke={ink} strokeWidth={4} strokeLinecap="round" opacity={0.75} /></G>
          <G transform="rotate(5 118 78)"><Cut d="M78 58 H154 V94 H148 V108 L132 94 H78 Z" fill={b} shadow={shadow} /></G>
          <Cut d="M138 14 A15 15 0 1 0 152 34 A12 12 0 0 1 138 14 Z" fill={paper} shadow={shadow} dx={3} dy={3} />
        </>
      ) : scene === 'search' ? (
        <>
          <G transform="rotate(-5 84 60)"><Cut d="M30 16 H112 V100 H30 Z" fill={paper} shadow={shadow} /><Path d="M44 36 H96 M44 52 H84 M44 68 H92" stroke={ink} strokeWidth={4} strokeLinecap="round" opacity={0.18} /></G>
          <Path d="M124 84 L146 106" stroke={shadow} strokeWidth={13} strokeLinecap="round" transform="translate(4 4)" />
          <Path d="M124 84 L146 106" stroke={b} strokeWidth={13} strokeLinecap="round" />
          <Circle cx={108} cy={66} r={25} fill="none" stroke={shadow} strokeWidth={9} transform="translate(4 4)" /><Circle cx={108} cy={66} r={25} fill="none" stroke={a} strokeWidth={9} />
        </>
      ) : scene === 'people' ? (
        <>
          <G transform="rotate(-7 60 62)"><Cut d="M22 104 V60 C22 34 36 20 58 20 C80 20 94 34 94 60 V104 L82 96 L70 106 L58 96 L46 106 L34 96 Z" fill={a} shadow={shadow} /><Circle cx={48} cy={54} r={4.5} fill={ink} /><Circle cx={68} cy={54} r={4.5} fill={ink} /></G>
          <G transform="rotate(6 118 70)"><Path d="M88 106 V68 C88 46 100 34 118 34 C136 34 148 46 148 68 V106 L138 99 L128 107 L118 99 L108 107 L98 99 Z" fill="none" stroke={b} strokeWidth={3.5} strokeDasharray="7 6" strokeLinejoin="round" /><Path d="M118 62 V82 M108 72 H128" stroke={b} strokeWidth={5} strokeLinecap="round" /></G>
        </>
      ) : scene === 'faded' ? (
        <>
          <Path d="M22 26 H112 V76 H44 L28 92 V76 H22 Z" fill="none" stroke={a} strokeWidth={3.5} strokeDasharray="8 7" strokeLinejoin="round" />
          <G transform="rotate(12 118 40)"><Cut d="M104 28 L122 24 L128 40 L110 46 Z" fill={a} shadow={shadow} dx={3} dy={3} /></G>
          <G transform="rotate(-14 138 64)"><Cut d="M130 56 L146 54 L144 70 L132 68 Z" fill={b} shadow={shadow} dx={3} dy={3} /></G>
          <Cut d="M148 18 L158 16 L157 27 Z" fill={a} shadow={shadow} dx={2} dy={2} />
        </>
      ) : (
        <G transform="rotate(-4 84 60)">
          <Path d="M62 52 V38 C62 24 71 15 84 15 C97 15 106 24 106 38 V52" stroke={shadow} strokeWidth={10} fill="none" transform="translate(4 4)" /><Path d="M62 52 V38 C62 24 71 15 84 15 C97 15 106 24 106 38 V52" stroke={paper} strokeWidth={10} fill="none" />
          <Cut d="M46 50 H122 V106 H46 Z" fill={a} shadow={shadow} />
          <Rect x={80} y={70} width={8} height={18} rx={4} fill={ink} />
        </G>
      )}
    </Svg>
  );
}

/** An empty place: a drawing, one plain sentence, and at most one useful thing to do next. */
export function EmptyState({ scene, title, body, action, colors }: {
  scene: Scene; title: string; body?: string; action?: { label: string; onPress: () => void }; colors?: { a: string; b: string; shadow: string; text: string; muted: string };
}) {
  const { t, reduceMotion } = useTheme();
  const c = colors ?? { a: t.accent, b: t.accent2, shadow: t.dark ? '#000000' : t.text, text: t.text, muted: t.textMuted };
  return (
    <View style={{ paddingVertical: 28, gap: 8, alignItems: 'flex-start' }}>
      <Animated.View entering={stamp(!reduceMotion)}><PaperScene scene={scene} a={c.a} b={c.b} shadow={c.shadow} /></Animated.View>
      <Animated.View entering={arrive(!reduceMotion, 2)} style={{ gap: 6, alignSelf: 'stretch' }}>
        <T v="h2" color={c.text}>{title}</T>
        {body ? <T color={c.muted} style={{ maxWidth: 320 }}>{body}</T> : null}
        {action ? <Button label={action.label} size="m" icon="chevron" onPress={action.onPress} style={{ marginTop: 12 }} /> : null}
      </Animated.View>
    </View>
  );
}
