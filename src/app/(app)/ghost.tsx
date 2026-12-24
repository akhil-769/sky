import React from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { GhostMark } from '@/ui/components/GhostMark';
import { Row, SectionLabel, Toggle } from '@/ui/components/Controls';
import { ContactAvatar } from '@/ui/components/People';
import { arrive } from '@/ui/motion';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette, radius } from '@/ui/theme/tokens';
import { useActions, useAppState, useContactName } from '@/state/store';
import { GHOST_GUARANTEES, enabledFor, visibleToAnyone } from '@/features/ghost/policy';

/** Two of the guarantees are defaults you can change; those are the switches above the list. */
const ALWAYS = GHOST_GUARANTEES.filter((g) => g !== 'Read receipts off' && g !== 'Typing indicators off');

export default function GhostSettings() {
  const { t, reduceMotion } = useTheme();
  const state = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const g = state.ghost;
  const friends = Object.values(state.contacts).filter((c) => c.relationship === 'friend');
  const seen = visibleToAnyone(g);

  return (
    <Screen>
      <TopBar kicker="Ghost Mode" />
      <Animated.View entering={arrive(!reduceMotion)}>
        <View style={{ position: 'absolute', top: 6, left: 6, right: -6, bottom: -6, borderRadius: radius.l, backgroundColor: t.accent2 }} />
        <View style={{ backgroundColor: t.accent, borderRadius: radius.l, padding: 20, minHeight: 210, overflow: 'hidden', justifyContent: 'flex-end' }}>
          <View style={{ position: 'absolute', right: 8, top: 14 }}><GhostMark size={92} color={palette.softWhite} eye={palette.ink} sheer={!seen} /></View>
          <T v="h1" color={t.onAccent} accessibilityLiveRegion="polite">{seen ? 'Seen where\nyou say.' : 'You’re\ninvisible.'}</T>
          <T v="small" color={t.onAccent} style={{ marginTop: 8, maxWidth: 250 }}>{seen ? 'You’ve chosen to share something below. Everyone else still sees nothing.' : 'Everyone on SKY starts this way. It changes only if you change it here.'}</T>
        </View>
      </Animated.View>

      <View style={{ height: 14 }} />
      <SectionLabel>What you share</SectionLabel>
      <Row label="Read receipts" detail={g.readReceipts.global ? 'On, with everyone who shares theirs with you' : 'Off. Nobody knows you’ve read it'}
        right={<Toggle label="Read receipts for everyone" value={g.readReceipts.global} onChange={(v) => a.updateGhost((x) => ({ ...x, readReceipts: { ...x.readReceipts, global: v } }))} />} />
      <Row label="Typing indicators" detail={g.typing.global ? 'On, with everyone who shares theirs with you' : 'Off. Nobody sees you typing'}
        right={<Toggle label="Typing indicators for everyone" value={g.typing.global} onChange={(v) => a.updateGhost((x) => ({ ...x, typing: { ...x.typing, global: v } }))} />} />
      <T v="small" muted style={{ marginTop: 10 }}>Both work both ways: you see someone’s only if you share yours with them too. SKY never tells you what they chose.</T>

      {friends.length ? (
        <>
          <SectionLabel>Read receipts, person by person</SectionLabel>
          {friends.map((c) => {
            const mine = enabledFor(g.readReceipts, c.id);
            return (
              <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: t.line }}>
                <ContactAvatar avatar={c.avatar} picture={c.picture} size={38} />
                <View style={{ flex: 1 }}>
                  <T v="bodyStrong">{nameOf(c.id)}</T>
                  <T v="small" muted>{mine ? 'On. You’ll see theirs only if they share too' : 'Off'}</T>
                </View>
                <Toggle label={`Read receipts with ${nameOf(c.id)}`} value={mine}
                  onChange={(v) => a.updateGhost((x) => ({ ...x, readReceipts: { ...x.readReceipts, perContact: { ...x.readReceipts.perContact, [c.id]: v } } }))} />
              </View>
            );
          })}
        </>
      ) : null}

      <SectionLabel>Close Circle</SectionLabel>
      <T v="h3" style={{ marginTop: 10 }}>{g.closeCircle.length ? g.closeCircle.map(nameOf).join(', ') : 'Nobody yet.'}</T>
      <T v="small" muted style={{ marginTop: 6 }}>People here may see that you’re active right now. Never “last seen”, and no history is stored. Add someone from their card in People.</T>

      <SectionLabel>Always true, for everyone</SectionLabel>
      <View style={{ marginTop: 10, gap: 8 }}>
        {ALWAYS.map((x) => (
          <View key={x} style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
            <View style={{ width: 6, height: 6, borderRadius: 1, backgroundColor: t.accentText, transform: [{ rotate: '45deg' }] }} />
            <T style={{ flex: 1 }}>{x}</T>
          </View>
        ))}
      </View>
    </Screen>
  );
}
