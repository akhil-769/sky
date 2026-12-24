import React from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';
import { Dots } from '@/ui/components/Dots';
import { T } from '@/ui/components/T';
import { leave, messageIn } from '@/ui/motion';
import type { Personality } from '@/ui/theme/themes';

/**
 * Someone is writing: a bubble in their colour, on their side. The chat shows it only
 * when typing reached this phone, which Ghost Mode allows only if you both share it.
 */
export function TypingBubble({ p, names, motion }: { p: Personality; names: string[]; motion: boolean }) {
  const who = names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
  return (
    <Animated.View entering={motion ? messageIn(false, 'none') : undefined} exiting={leave(motion)} style={{ alignItems: 'flex-start', marginTop: 12, paddingHorizontal: 14 }}>
      {who ? <T v="label" color={p.meta} style={{ marginBottom: 4, marginLeft: 6, letterSpacing: 0.6 }}>{who}</T> : null}
      <View style={{ backgroundColor: p.theirs, borderRadius: p.round, borderBottomLeftRadius: p.tail, paddingHorizontal: 16, paddingVertical: 11 }}>
        <Dots color={p.quiet} label={who ? `${who} typing` : 'Typing'} />
      </View>
    </Animated.View>
  );
}
