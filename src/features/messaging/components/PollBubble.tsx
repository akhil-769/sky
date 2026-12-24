import React from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import type { Message } from '@/features/messaging/types';
import { voterCount } from '@/features/messaging/reactions';
import { Icon } from '@/ui/components/Icon';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import type { Personality } from '@/ui/theme/themes';

type Poll = Extract<Message, { kind: 'poll' }>;

/** A poll, WhatsApp-style: tap to vote (tap again to take it back), live bars, who voted. */
export function PollBubble({ m, p, mine, radius, motion, onVote, onShowVotes }: {
  m: Poll; p: Personality; mine: boolean; radius: object; motion: boolean;
  onVote: (optionId: string) => void; onShowVotes: () => void;
}) {
  const bg = mine ? p.mine : p.theirs;
  const ink = mine ? p.onMine : p.onTheirs;
  const people = voterCount(m);
  const top = Math.max(1, ...m.options.map((o) => o.votes.length));
  return (
    <View style={[{ backgroundColor: bg, padding: 14, width: 280, gap: 10 }, radius]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name="check" size={14} color={ink + 'AA'} />
        <T v="label" color={ink + 'AA'}>{m.multi ? 'Poll · pick one or more' : 'Poll · pick one'}</T>
      </View>
      <T v="h3" color={ink}>{m.question}</T>
      {m.options.map((o) => {
        const voted = o.votes.includes('me');
        const share = people ? o.votes.length / people : 0;
        return (
          <Press key={o.id} onPress={() => onVote(o.id)} scaleTo={0.98}
            accessibilityRole={m.multi ? 'checkbox' : 'radio'} accessibilityState={{ checked: voted }}
            accessibilityLabel={`${o.label}, ${o.votes.length} ${o.votes.length === 1 ? 'vote' : 'votes'}${voted ? ', your vote' : ''}`}
            style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ width: 22, height: 22, borderRadius: m.multi ? 6 : 11, borderWidth: 2, borderColor: voted ? p.accent : ink + '66', backgroundColor: voted ? p.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {voted ? <Icon name="check" size={14} color={p.onAccent} strokeWidth={3} /> : null}
              </View>
              <T v="bodyStrong" color={ink} style={{ flex: 1 }}>{o.label}</T>
              <T v="mono" color={ink + 'CC'}>{o.votes.length}</T>
            </View>
            <View style={{ height: 6, borderRadius: 3, backgroundColor: ink + '22', marginLeft: 32, overflow: 'hidden' }}>
              <Bar share={share} lead={o.votes.length === top && o.votes.length > 0} color={p.accent} dim={ink + '66'} motion={motion} />
            </View>
          </Press>
        );
      })}
      <Press onPress={onShowVotes} scaleTo={0.98} accessibilityLabel={`View votes. ${people} ${people === 1 ? 'person' : 'people'} voted`}
        style={{ alignItems: 'center', paddingTop: 8, borderTopWidth: 1, borderColor: ink + '22' }}>
        <T v="bodyStrong" color={p.accent}>{people ? `View votes · ${people}` : 'No votes yet'}</T>
      </Press>
    </View>
  );
}

function Bar({ share, lead, color, dim, motion }: { share: number; lead: boolean; color: string; dim: string; motion: boolean }) {
  const style = useAnimatedStyle(() => ({ width: motion ? withTiming(`${share * 100}%`, { duration: 280 }) : `${share * 100}%` }), [share, motion]);
  return <Animated.View style={[{ height: '100%', borderRadius: 3, backgroundColor: lead ? color : dim }, style]} />;
}

/** Who voted for what. */
export function PollVotes({ m, nameOf }: { m: Poll; nameOf: (id: string) => string }) {
  return (
    <View style={{ gap: 14 }}>
      <T v="h3">{m.question}</T>
      {m.options.map((o) => (
        <View key={o.id} style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <T v="bodyStrong" style={{ flex: 1 }}>{o.label}</T>
            <T v="mono" muted>{o.votes.length} {o.votes.length === 1 ? 'vote' : 'votes'}</T>
          </View>
          <T v="small" muted>{o.votes.length ? o.votes.map((v) => (v === 'me' ? 'You' : nameOf(v))).join(', ') : 'No one yet'}</T>
        </View>
      ))}
      <T v="small" muted>Votes are end-to-end encrypted like messages, and disappear with the poll.</T>
    </View>
  );
}
