import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

/**
 * SKY's own small line-icon set (24px grid, 2px stroke). Kept deliberately
 * small: the design leans on type, not icons.
 */
export type IconName =
  | 'back' | 'plus' | 'send' | 'close' | 'search' | 'lock' | 'qr' | 'timer' | 'more' | 'check'
  | 'ghost' | 'sticker' | 'camera' | 'image' | 'mic' | 'file' | 'vibe' | 'dice' | 'undo' | 'redo'
  | 'chevron' | 'share' | 'reply' | 'trash' | 'edit' | 'play' | 'pause' | 'stop';

export function Icon({ name, size = 22, color, strokeWidth = 2 }: { name: IconName; size?: number; color: string; strokeWidth?: number }) {
  const p = { stroke: color, strokeWidth, fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const body = (() => {
    switch (name) {
      case 'back': return <Path d="M15 5l-7 7 7 7" {...p} />;
      case 'chevron': return <Path d="M9 5l7 7-7 7" {...p} />;
      case 'plus': return <Path d="M12 4v16M4 12h16" {...p} />;
      case 'send': return <Path d="M12 20V5M5 11l7-7 7 7" {...p} />;
      case 'close': return <Path d="M6 6l12 12M18 6L6 18" {...p} />;
      case 'search': return <><Circle cx={11} cy={11} r={6.5} {...p} /><Path d="M16 16l4.5 4.5" {...p} /></>;
      case 'lock': return <><Rect x={5} y={10.5} width={14} height={10} rx={2} {...p} /><Path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5" {...p} /></>;
      case 'qr': return <><Rect x={4} y={4} width={6} height={6} {...p} /><Rect x={14} y={4} width={6} height={6} {...p} /><Rect x={4} y={14} width={6} height={6} {...p} /><Path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 20h0M20 14h0" {...p} /></>;
      case 'timer': return <><Circle cx={12} cy={13} r={7.5} {...p} /><Path d="M12 9v4l2.5 2M10 2.5h4" {...p} /></>;
      case 'more': return <><Circle cx={5} cy={12} r={1.4} fill={color} /><Circle cx={12} cy={12} r={1.4} fill={color} /><Circle cx={19} cy={12} r={1.4} fill={color} /></>;
      case 'play': return <Path d="M8 5.5v13l10.5-6.5z" {...p} fill={color} />;
      case 'pause': return <Path d="M8.5 5.5v13M15.5 5.5v13" {...p} strokeWidth={strokeWidth + 1} />;
      case 'stop': return <Rect x={6.5} y={6.5} width={11} height={11} rx={2} {...p} fill={color} />;
      case 'check': return <Path d="M5 12.5l4.5 4.5L19 7.5" {...p} />;
      case 'ghost': return <><Path d="M5 20V11a7 7 0 0114 0v9l-2.3-1.8L14.3 20 12 18.2 9.7 20l-2.4-1.8L5 20z" {...p} /><Circle cx={9.5} cy={11} r={1.1} fill={color} /><Circle cx={14.5} cy={11} r={1.1} fill={color} /></>;
      case 'sticker': return <Path d="M20 12.5V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2h6.5M20 12.5L12.5 20M20 12.5h-5.5a2 2 0 00-2 2V20" {...p} />;
      case 'camera': return <><Path d="M4 8.5a2 2 0 012-2h2l1.5-2h5L16 6.5h2a2 2 0 012 2V18a2 2 0 01-2 2H6a2 2 0 01-2-2z" {...p} /><Circle cx={12} cy={13} r={3.5} {...p} /></>;
      case 'image': return <><Rect x={4} y={4} width={16} height={16} rx={2} {...p} /><Path d="M4 16l5-5 4 4 2.5-2.5L20 17" {...p} /><Circle cx={15.5} cy={8.5} r={1.4} {...p} /></>;
      case 'mic': return <><Rect x={9} y={3.5} width={6} height={11} rx={3} {...p} /><Path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v2.5" {...p} /></>;
      case 'file': return <Path d="M7 3.5h7l4 4V20a.5.5 0 01-.5.5h-10.5A.5.5 0 016.5 20V4a.5.5 0 01.5-.5zM14 3.5V8h4.5M9.5 13h5M9.5 16.5h5" {...p} />;
      case 'vibe': return <Path d="M2.5 12h3l2-5 3 10 3-14 3 12 2-3h3" {...p} />;
      case 'dice': return <><Rect x={4} y={4} width={16} height={16} rx={3.5} {...p} /><Circle cx={9} cy={9} r={1.3} fill={color} /><Circle cx={15} cy={15} r={1.3} fill={color} /><Circle cx={15} cy={9} r={1.3} fill={color} /><Circle cx={9} cy={15} r={1.3} fill={color} /></>;
      case 'undo': return <Path d="M9 7L4.5 11.5 9 16M5 11.5h9.5a5 5 0 010 10H12" {...p} />;
      case 'redo': return <Path d="M15 7l4.5 4.5L15 16M19 11.5H9.5a5 5 0 000 10H12" {...p} />;
      case 'share': return <Path d="M12 15V3.5M7.5 8L12 3.5 16.5 8M5 12.5V19a1.5 1.5 0 001.5 1.5h11A1.5 1.5 0 0019 19v-6.5" {...p} />;
      case 'reply': return <Path d="M10 6L4.5 11.5 10 17M5 11.5h8.5a6 6 0 016 6V19" {...p} />;
      case 'trash': return <Path d="M5 7h14M10 4h4M7 7l1 13h8l1-13" {...p} />;
      case 'edit': return <Path d="M4.5 19.5l1-4.5L15.5 5a2 2 0 013 3l-10 10zM13.5 7l3 3" {...p} />;
    }
  })();
  return <Svg width={size} height={size} viewBox="0 0 24 24">{body}</Svg>;
}
