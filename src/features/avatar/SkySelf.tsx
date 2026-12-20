/**
 * SKY Self renderer — SKY's own "cut-paper" avatar style:
 * flat colour, a thick ink outline and a hard offset shadow.
 * Everything is drawn from the config on-device; no image assets.
 */
import React from 'react';
import Svg, { Circle, Ellipse, G, Line, Path, Rect } from 'react-native-svg';
import { HAIR_COLORS, OUTFIT_COLORS, SKIN_TONES, type AvatarConfig } from './config';

const INK = '#0B0D17';
const SW = 3;

export function shade(hex: string, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.round(Math.min(255, Math.max(0, amt < 0 ? c * (1 + amt) : c + (255 - c) * amt)));
  const r = f(n >> 16), g = f((n >> 8) & 255), b = f(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

const BODY_W = { slim: 118, mid: 140, broad: 166 } as const;

function facePath(face: AvatarConfig['face']): string {
  switch (face) {
    case 'oval': return 'M100 38 C124 38 142 60 142 92 C142 126 124 146 100 146 C76 146 58 126 58 92 C58 60 76 38 100 38 Z';
    case 'square': return 'M84 42 H116 C134 42 144 52 144 70 V114 C144 132 130 142 112 142 H88 C70 142 56 132 56 114 V70 C56 52 66 42 84 42 Z';
    case 'heart': return 'M100 40 C130 40 146 58 146 84 C146 114 124 138 100 146 C76 138 54 114 54 84 C54 58 70 40 100 40 Z';
    default: return 'M100 42 C126 42 146 62 146 92 C146 122 126 142 100 142 C74 142 54 122 54 92 C54 62 74 42 100 42 Z';
  }
}

function torsoPath(w: number): string {
  const l = 100 - w / 2, r = 100 + w / 2;
  return `M${l} 222 L${l} 184 C${l} 160 ${l + 16} 150 ${l + 34} 150 L${r - 34} 150 C${r - 16} 150 ${r} 160 ${r} 184 L${r} 222 Z`;
}

export function SkySelf({ config: c, size = 160, framing = 'bust', shadow = 'rgba(11,13,23,0.28)', expressionOverride }: {
  config: AvatarConfig; size?: number; framing?: 'bust' | 'head'; shadow?: string; expressionOverride?: AvatarConfig['expression'];
}) {
  const skin = SKIN_TONES[c.skin] ?? SKIN_TONES[4];
  const skinShade = shade(skin, -0.16);
  const hair = HAIR_COLORS[c.hairColor] ?? HAIR_COLORS[1];
  const cloth = OUTFIT_COLORS[c.outfitColor] ?? OUTFIT_COLORS[0];
  const hat = OUTFIT_COLORS[c.headwearColor] ?? OUTFIT_COLORS[1];
  const w = BODY_W[c.body];
  const expr = expressionOverride ?? c.expression;
  const covered = c.headwear === 'hijab' || c.headwear === 'turban';
  const face = facePath(c.face);
  const torso = torsoPath(w);
  const tilt = c.pose === 'tilt' ? -8 : 0;
  const vb = framing === 'head' ? '34 14 132 132' : '0 0 200 222';
  const o = { stroke: INK, strokeWidth: SW, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };

  return (
    <Svg width={size} height={framing === 'head' ? size : size * 1.11} viewBox={vb}>
      {/* hard offset shadow */}
      <G transform="translate(6 6)" opacity={1}>
        <Path d={torso} fill={shadow} />
        <G transform={`rotate(${tilt} 100 140)`}><Path d={face} fill={shadow} /></G>
      </G>

      {c.wheelchair ? <Wheelchair w={w} /> : null}

      {/* body */}
      <Path d={torso} fill={cloth} {...o} />
      <Outfit kind={c.outfit} w={w} cloth={cloth} skin={skin} />
      {c.wheelchair ? <Wheel cx={100 + w / 2 - 2} /> : null}

      <G transform={`rotate(${tilt} 100 140)`}>
        {/* neck */}
        {c.outfit !== 'turtleneck' ? <Path d="M87 126 V152 C94 158 106 158 113 152 V126 Z" fill={skin} {...o} /> : null}
        {c.outfit === 'turtleneck' ? <Rect x={82} y={130} width={36} height={24} rx={9} fill={shade(cloth, -0.1)} {...o} /> : null}

        {/* behind-head layers */}
        {c.headwear === 'hijab' ? <Path d={`M42 98 C40 46 66 26 100 26 C134 26 160 46 158 98 C158 126 ${100 + w / 2 - 10} 150 ${100 + w / 2 - 14} 164 C130 178 70 178 ${100 - w / 2 + 14} 164 C${100 - w / 2 + 10} 150 42 126 42 98 Z`} fill={hat} {...o} /> : null}
        {!covered ? <HairBack style={c.hair} color={hair} /> : null}

        {/* ears */}
        {!covered ? (
          <>
            <Ellipse cx={55} cy={96} rx={8} ry={11} fill={skin} {...o} />
            <Ellipse cx={145} cy={96} rx={8} ry={11} fill={skin} {...o} />
            {c.accessories.hearingAid ? <Path d="M150 84 C160 86 160 100 152 106" fill="none" stroke={OUTFIT_COLORS[0]} strokeWidth={5} strokeLinecap="round" /> : null}
            {c.accessories.earrings ? <><Circle cx={54} cy={112} r={4} fill="none" stroke="#F2C14E" strokeWidth={2.5} /><Circle cx={146} cy={112} r={4} fill="none" stroke="#F2C14E" strokeWidth={2.5} /></> : null}
          </>
        ) : null}

        {/* face */}
        <Path d={face} fill={skin} {...o} />
        {c.age === 'senior' ? <><Path d="M86 60 Q100 56 114 60" stroke={skinShade} strokeWidth={2} fill="none" /><Path d="M78 108 Q80 114 84 116" stroke={skinShade} strokeWidth={2} fill="none" /><Path d="M122 108 Q120 114 116 116" stroke={skinShade} strokeWidth={2} fill="none" /></> : null}
        {['happy', 'laugh', 'wink'].includes(expr) ? <><Ellipse cx={74} cy={110} rx={8} ry={5} fill="#FF5FA2" opacity={0.28} /><Ellipse cx={126} cy={110} rx={8} ry={5} fill="#FF5FA2" opacity={0.28} /></> : null}
        {c.accessories.freckles ? [70, 76, 73, 124, 130, 127].map((x, i) => <Circle key={i} cx={x} cy={i % 3 === 2 ? 108 : 103} r={1.3} fill={skinShade} />) : null}

        <FacialHair kind={c.facialHair} color={hair} />
        <Eyes kind={c.eyes} expr={expr} />
        <Brows kind={c.brows} expr={expr} color={covered ? INK : shade(hair, -0.2)} />
        <Nose kind={c.nose} skin={skinShade} />
        <Mouth expr={expr} />
        {c.accessories.bindi ? <Circle cx={100} cy={70} r={3.4} fill="#E0337E" /> : null}

        {!covered ? <HairFront style={c.hair} color={hair} /> : null}
        {c.headwear === 'hijab' ? <Path d="M46 96 C46 50 70 32 100 32 C130 32 154 50 154 96 C148 66 128 54 100 54 C72 54 52 66 46 96 Z" fill={hat} {...o} /> : null}
        <Headwear kind={c.headwear} color={hat} />
        <Glasses kind={c.glasses} />
      </G>

      {c.pose === 'peace' ? <Peace skin={skin} /> : null}
    </Svg>
  );
}

function Outfit({ kind, w, cloth, skin }: { kind: AvatarConfig['outfit']; w: number; cloth: string; skin: string }) {
  const dark = shade(cloth, -0.25);
  const o = { stroke: INK, strokeWidth: SW, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
  switch (kind) {
    case 'tee': return <Path d="M86 150 Q100 170 114 150" fill={skin} {...o} />;
    case 'hoodie': return (
      <G>
        <Path d="M78 150 Q100 182 122 150" fill="none" stroke={dark} strokeWidth={10} strokeLinecap="round" />
        <Line x1={94} y1={164} x2={92} y2={188} {...o} /><Line x1={106} y1={164} x2={108} y2={188} {...o} />
        <Path d={`M${100 - 30} 222 L${100 - 26} 200 H${100 + 26} L${100 + 30} 222`} fill={dark} opacity={0.5} />
      </G>
    );
    case 'kurta': return (
      <G>
        <Rect x={86} y={146} width={28} height={9} rx={3} fill={shade(cloth, 0.25)} {...o} />
        <Line x1={100} y1={155} x2={100} y2={200} {...o} />
        {[166, 178, 190].map((y) => <Circle key={y} cx={100} cy={y} r={2.2} fill="#F2C14E" />)}
        <Path d={`M${100 - w / 2 + 10} 206 H${100 + w / 2 - 10}`} stroke={shade(cloth, 0.3)} strokeWidth={4} />
      </G>
    );
    case 'saree': {
      const l = 100 - w / 2;
      return (
        <G>
          <Path d="M88 150 Q100 162 112 150" fill={skin} {...o} />
          <Path d={`M${l + 14} 154 L${l + 40} 150 L${100 + w / 2} 206 L${100 + w / 2} 222 L${100 + w / 2 - 20} 222 Z`} fill={shade(cloth, 0.35)} {...o} />
          <Path d={`M${l + 30} 152 L${100 + w / 2 - 6} 214`} stroke="#F2C14E" strokeWidth={3} />
        </G>
      );
    }
    case 'jacket': return (
      <G>
        <Path d="M86 150 L100 196 L114 150 Z" fill="#F4F2EC" {...o} />
        <Path d="M86 150 L100 196 L76 168 Z" fill={dark} {...o} />
        <Path d="M114 150 L100 196 L124 168 Z" fill={dark} {...o} />
      </G>
    );
    case 'turtleneck': return <>{[170, 184, 198].map((y) => <Path key={y} d={`M${100 - w / 2 + 6} ${y} H${100 + w / 2 - 6}`} stroke={dark} strokeWidth={2} opacity={0.5} />)}</>;
  }
}

function Wheelchair({ w }: { w: number }) {
  const l = 100 - w / 2 - 10;
  return (
    <G>
      <Rect x={l} y={152} width={w + 20} height={80} rx={12} fill="#2B2F45" stroke={INK} strokeWidth={SW} />
      <Line x1={l + 4} y1={154} x2={l - 6} y2={140} stroke={INK} strokeWidth={5} strokeLinecap="round" />
      <Line x1={l + w + 16} y1={154} x2={l + w + 26} y2={140} stroke={INK} strokeWidth={5} strokeLinecap="round" />
    </G>
  );
}
function Wheel({ cx }: { cx: number }) {
  return (
    <G>
      <Circle cx={cx} cy={214} r={30} fill="none" stroke={INK} strokeWidth={6} />
      <Circle cx={cx} cy={214} r={30} fill="none" stroke="#C9B8FF" strokeWidth={2.5} />
      {[0, 45, 90, 135].map((a) => <Line key={a} x1={cx} y1={214} x2={cx + 28 * Math.cos((a * Math.PI) / 180)} y2={214 + 28 * Math.sin((a * Math.PI) / 180)} stroke={INK} strokeWidth={1.5} />)}
      <Circle cx={cx} cy={214} r={4} fill={INK} />
    </G>
  );
}

function HairBack({ style, color }: { style: AvatarConfig['hair']; color: string }) {
  const o = { fill: color, stroke: INK, strokeWidth: SW, strokeLinejoin: 'round' as const };
  switch (style) {
    case 'long': return <Path d="M48 92 C46 40 70 28 100 28 C130 28 154 40 152 92 L156 168 C130 180 70 180 44 168 Z" {...o} />;
    case 'bob': return <Path d="M48 92 C46 40 70 30 100 30 C130 30 154 40 152 92 L154 134 C130 140 70 140 46 134 Z" {...o} />;
    case 'waves': return <Path d="M50 92 C48 40 72 30 100 30 C128 30 152 40 150 92 L152 122 Q140 132 128 122 Q116 132 100 124 Q84 132 72 122 Q60 132 48 122 Z" {...o} />;
    case 'afro': return <Circle cx={100} cy={78} r={64} {...o} />;
    case 'bun': return <Circle cx={100} cy={30} r={19} {...o} />;
    case 'braids': return <>{[52, 148].map((x) => <Path key={x} d={`M${x - 7} 90 L${x + 7} 90 L${x + 6} 186 Q${x} 194 ${x - 6} 186 Z`} {...o} />)}</>;
    case 'curls': return <Path d="M50 98 C42 50 66 30 100 30 C134 30 158 50 150 98 Z" {...o} />;
    default: return null;
  }
}

function HairFront({ style, color }: { style: AvatarConfig['hair']; color: string }) {
  const o = { fill: color, stroke: INK, strokeWidth: SW, strokeLinejoin: 'round' as const };
  switch (style) {
    case 'buzz': return <Path d="M55 84 C55 52 74 41 100 41 C126 41 145 52 145 84 C138 64 122 58 100 58 C78 58 62 64 55 84 Z" {...o} opacity={0.92} />;
    case 'crop': return <Path d="M52 90 C48 46 70 32 100 32 C130 32 152 46 148 90 C144 70 132 60 118 58 C110 66 92 68 80 62 C64 66 56 76 52 90 Z" {...o} />;
    case 'curls': return <G>{[[62, 66], [74, 52], [90, 44], [108, 43], [124, 50], [137, 63], [143, 78], [56, 80]].map(([x, y], i) => <Circle key={i} cx={x} cy={y} r={13} {...o} />)}</G>;
    case 'afro': return <Path d="M50 92 C44 48 70 34 100 34 C130 34 156 48 150 92 C140 64 124 60 100 62 C76 60 60 64 50 92 Z" {...o} />;
    case 'long': return <Path d="M52 100 C50 44 72 32 100 32 C128 32 150 44 148 100 C144 70 128 54 100 52 C86 62 70 72 60 90 Z" {...o} />;
    case 'bob': return <Path d="M52 92 C50 44 72 32 100 32 C128 32 150 44 148 92 L148 74 Q100 64 52 74 Z" {...o} />;
    case 'bun': return <Path d="M54 86 C56 46 76 38 100 38 C124 38 144 46 146 86 C134 60 118 54 100 54 C82 54 66 60 54 86 Z" {...o} />;
    case 'waves': return <Path d="M52 90 C48 46 70 32 100 32 C130 32 152 46 148 90 Q140 66 128 70 Q118 56 104 64 Q92 54 80 64 Q64 60 52 90 Z" {...o} />;
    case 'braids': return <G><Path d="M54 86 C56 46 76 38 100 38 C124 38 144 46 146 86 C134 60 118 54 100 54 C82 54 66 60 54 86 Z" {...o} /><Line x1={100} y1={40} x2={100} y2={54} stroke={INK} strokeWidth={2} /></G>;
    default: return null;
  }
}

function Eyes({ kind, expr }: { kind: AvatarConfig['eyes']; expr: AvatarConfig['expression'] }) {
  const one = (x: number, closed: boolean) => {
    if (closed) return <Path key={x} d={`M${x - 7} 94 Q${x} 86 ${x + 7} 94`} stroke={INK} strokeWidth={3.2} fill="none" strokeLinecap="round" />;
    const big = expr === 'shocked' ? 1.25 : 1;
    switch (kind) {
      case 'dot': return <Circle key={x} cx={x} cy={92} r={4.6 * big} fill={INK} />;
      case 'almond': return <G key={x}><Path d={`M${x - 9} 92 Q${x} 83 ${x + 9} 92 Q${x} 99 ${x - 9} 92 Z`} fill="#FFF" stroke={INK} strokeWidth={2} /><Circle cx={x} cy={92} r={3.6 * big} fill={INK} /></G>;
      case 'sleepy': return <G key={x}><Path d={`M${x - 8} 92 Q${x} 99 ${x + 8} 92 Z`} fill={INK} /><Line x1={x - 9} y1={92} x2={x + 9} y2={92} stroke={INK} strokeWidth={3} strokeLinecap="round" /></G>;
      default: return <G key={x}><Circle cx={x} cy={92} r={7.5 * big} fill="#FFF" stroke={INK} strokeWidth={2} /><Circle cx={x + 1} cy={93} r={4.2 * big} fill={INK} /><Circle cx={x + 2.6} cy={90.6} r={1.5} fill="#FFF" /></G>;
    }
  };
  return <>{one(80, expr === 'laugh')}{one(120, expr === 'laugh' || expr === 'wink')}</>;
}

function Brows({ kind, expr, color }: { kind: AvatarConfig['brows']; expr: AvatarConfig['expression']; color: string }) {
  if (kind === 'none') return null;
  const lift = expr === 'shocked' ? -6 : 0;
  const sw = kind === 'bold' ? 5.5 : 3.2;
  const b = (x: number, extra: number) => {
    const y = 78 + lift + extra;
    const d = kind === 'arched' ? `M${x - 9} ${y + 2} Q${x} ${y - 5} ${x + 9} ${y + 2}` : `M${x - 9} ${y} L${x + 9} ${y - 1}`;
    return <Path key={x} d={d} stroke={color} strokeWidth={sw} strokeLinecap="round" fill="none" />;
  };
  return <>{b(80, 0)}{b(120, expr === 'smirk' ? -4 : 0)}</>;
}

function Nose({ kind, skin }: { kind: AvatarConfig['nose']; skin: string }) {
  switch (kind) {
    case 'line': return <Path d="M101 98 L96 108 L103 109" stroke={INK} strokeWidth={2.4} fill="none" strokeLinecap="round" strokeLinejoin="round" />;
    case 'button': return <Ellipse cx={100} cy={106} rx={5} ry={4} fill={skin} />;
    case 'wide': return <Path d="M92 106 Q96 111 100 108 Q104 111 108 106" stroke={INK} strokeWidth={2.4} fill="none" strokeLinecap="round" />;
    default: return null;
  }
}

function Mouth({ expr }: { expr: AvatarConfig['expression'] }) {
  const s = { stroke: INK, strokeWidth: 3.2, strokeLinecap: 'round' as const, fill: 'none' };
  switch (expr) {
    case 'chill': return <Path d="M91 122 Q100 124 109 122" {...s} />;
    case 'smirk': return <Path d="M89 123 Q102 127 113 116" {...s} />;
    case 'shocked': return <Ellipse cx={100} cy={124} rx={6} ry={8} fill={INK} />;
    case 'laugh': return <G><Path d="M84 116 Q100 142 116 116 Z" fill={INK} stroke={INK} strokeWidth={2} strokeLinejoin="round" /><Path d="M92 128 Q100 122 108 128 Q100 136 92 128 Z" fill="#FF5FA2" /></G>;
    case 'wink': return <G><Path d="M87 118 Q100 132 113 118" {...s} /><Path d="M102 125 Q106 133 111 126" fill="#FF5FA2" stroke={INK} strokeWidth={2} /></G>;
    default: return <Path d="M86 118 Q100 133 114 118" {...s} />;
  }
}

function FacialHair({ kind, color }: { kind: AvatarConfig['facialHair']; color: string }) {
  switch (kind) {
    case 'stubble': return <Path d="M62 110 Q66 140 100 144 Q134 140 138 110 Q128 132 100 134 Q72 132 62 110 Z" fill={color} opacity={0.28} />;
    case 'mustache': return <Path d="M86 116 Q92 109 100 113 Q108 109 114 116 Q106 115 100 117 Q94 115 86 116 Z" fill={color} stroke={INK} strokeWidth={2} strokeLinejoin="round" />;
    case 'beard': return <Path d="M57 98 C58 132 76 154 100 156 C124 154 142 132 143 98 C138 118 128 126 116 124 Q100 116 84 124 C72 126 62 118 57 98 Z" fill={color} stroke={INK} strokeWidth={SW} strokeLinejoin="round" />;
    default: return null;
  }
}

function Glasses({ kind }: { kind: AvatarConfig['glasses'] }) {
  const s = { stroke: INK, strokeWidth: 3, fill: 'rgba(255,255,255,0.18)' };
  switch (kind) {
    case 'round': return <G><Circle cx={80} cy={92} r={13} {...s} /><Circle cx={120} cy={92} r={13} {...s} /><Path d="M93 92 Q100 87 107 92" stroke={INK} strokeWidth={3} fill="none" /></G>;
    case 'square': return <G><Rect x={65} y={82} width={30} height={22} rx={5} {...s} /><Rect x={105} y={82} width={30} height={22} rx={5} {...s} /><Line x1={95} y1={90} x2={105} y2={90} stroke={INK} strokeWidth={3} /></G>;
    case 'visor': return <Rect x={62} y={82} width={76} height={20} rx={10} fill="#C8FF2E" opacity={0.85} stroke={INK} strokeWidth={3} />;
    default: return null;
  }
}

function Headwear({ kind, color }: { kind: AvatarConfig['headwear']; color: string }) {
  const o = { fill: color, stroke: INK, strokeWidth: SW, strokeLinejoin: 'round' as const };
  const dark = shade(color, -0.25);
  switch (kind) {
    case 'beanie': return <G><Path d="M52 74 C52 36 74 24 100 24 C126 24 148 36 148 74 Z" {...o} /><Rect x={48} y={64} width={104} height={16} rx={6} fill={dark} stroke={INK} strokeWidth={SW} /><Circle cx={100} cy={22} r={9} {...o} /></G>;
    case 'cap': return <G><Path d="M54 76 C54 38 76 28 100 28 C124 28 146 38 146 76 Z" {...o} /><Path d="M120 72 Q160 68 172 80 Q150 84 120 80 Z" fill={dark} stroke={INK} strokeWidth={SW} strokeLinejoin="round" /><Circle cx={100} cy={30} r={4} fill={dark} /></G>;
    case 'turban': return <G><Path d="M50 84 C46 30 72 16 100 16 C128 16 154 30 150 84 C136 66 122 62 100 64 C78 62 64 66 50 84 Z" {...o} /><Path d="M56 70 Q100 26 146 66" stroke={dark} strokeWidth={3} fill="none" /><Path d="M64 50 Q100 70 138 42" stroke={dark} strokeWidth={3} fill="none" /></G>;
    case 'headband': return <Path d="M54 66 Q100 44 146 66 L146 74 Q100 54 54 74 Z" fill={color} stroke={INK} strokeWidth={2.5} />;
    default: return null;
  }
}

function Peace({ skin }: { skin: string }) {
  const o = { fill: skin, stroke: INK, strokeWidth: SW, strokeLinejoin: 'round' as const };
  return (
    <G transform="rotate(12 160 160)">
      <Rect x={150} y={112} width={9} height={30} rx={4.5} {...o} />
      <Rect x={161} y={110} width={9} height={32} rx={4.5} {...o} />
      <Rect x={146} y={136} width={30} height={26} rx={10} {...o} />
    </G>
  );
}
