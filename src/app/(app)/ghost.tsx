import React from 'react';
import { View } from 'react-native';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { GhostMark } from '@/ui/components/GhostMark';
import { Row, SectionLabel, Tag, Toggle } from '@/ui/components/Controls';
import { ContactAvatar } from '@/ui/components/People';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette, radius } from '@/ui/theme/tokens';
import { useActions, useAppState, useContactName } from '@/state/store';
import { GHOST_GUARANTEES, canSeeReadReceipt, enabledFor, freshGhostPrefs } from '@/features/ghost/policy';

export default function GhostSettings() {
  const { t } = useTheme();
  const state = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const g = state.ghost;
  const friends = Object.values(state.contacts).filter((c) => c.relationship === 'friend');

  return (
    <Screen>
      <TopBar kicker="Privacy" />
      <View style={{ backgroundColor: t.accent, borderRadius: radius.l, padding: 20, overflow: 'hidden' }}>
        <View style={{ position: 'absolute', right: -6, bottom: -18 }}><GhostMark size={110} color={palette.softWhite} eye={palette.ink} /></View>
        <T v="label" color={t.onAccent}>Ghost Mode — active by default</T>
        <T v="h1" color={t.onAccent} style={{ marginTop: 10, maxWidth: 230 }}>Every user starts invisible.</T>
        <T v="small" color={t.onAccent} style={{ marginTop: 10, maxWidth: 220 }}>This is how SKY works for everyone. It’s not a setting you can lose.</T>
      </View>

      <SectionLabel n="01">Always on</SectionLabel>
      {GHOST_GUARANTEES.map((g2, i) => (
        <View key={g2} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderBottomWidth: 1, borderColor: t.line }}>
          <T v="mono" muted style={{ width: 22 }}>{String(i + 1).padStart(2, '0')}</T>
          <T v="bodyStrong" style={{ flex: 1 }}>{g2}</T>
          <Tag kind="live" text="On" />
        </View>
      ))}

      <SectionLabel n="02">Deliberate visibility</SectionLabel>
      <T v="small" muted style={{ marginTop: 8 }}>Optional, one feature at a time. Read receipts and typing are reciprocal: you only see someone’s if you also share yours with them.</T>
      <Row label="Read receipts" detail={g.readReceipts.global ? 'On for everyone who also turns them on for you' : 'Off for everyone'}
        right={<Toggle label="Read receipts for everyone" value={g.readReceipts.global} onChange={(v) => a.updateGhost((x) => ({ ...x, readReceipts: { ...x.readReceipts, global: v } }))} />} />
      <Row label="Typing indicators" detail={g.typing.global ? 'On, reciprocal' : 'Off for everyone'}
        right={<Toggle label="Typing indicators for everyone" value={g.typing.global} onChange={(v) => a.updateGhost((x) => ({ ...x, typing: { ...x.typing, global: v } }))} />} />

      <SectionLabel n="03">Per person</SectionLabel>
      <T v="small" muted style={{ marginTop: 8 }}>A per-person choice overrides the global one. For demo friends the status uses sample data. For your real connections, SKY’s server never tells you their choice; you just see receipts when you both share.</T>
      {friends.map((c) => {
        const mine = enabledFor(g.readReceipts, c.id);
        // Demo friends use sample counterpart preferences. For real connections the server enforces reciprocity and never reveals their setting.
        const theirs = { id: c.id, prefs: { ...freshGhostPrefs(), readReceipts: { global: c.id === 'c_alex' || c.id === 'c_noor', perContact: {} } } };
        const visible = canSeeReadReceipt({ id: 'me', prefs: g }, theirs);
        const realPeer = c.id.startsWith('u_');
        return (
          <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: t.line }}>
            <ContactAvatar avatar={c.avatar} picture={c.picture} size={38} />
            <View style={{ flex: 1 }}>
              <T v="bodyStrong">{nameOf(c.id)}</T>
              <T v="small" muted>{realPeer ? (mine ? 'On. You’ll see theirs only if they share too' : 'Read receipts off') : visible ? 'You both share read receipts' : mine ? 'Waiting on them' : 'Read receipts off'}</T>
            </View>
            <Toggle label={`Read receipts with ${nameOf(c.id)}`} value={mine}
              onChange={(v) => a.updateGhost((x) => ({ ...x, readReceipts: { ...x.readReceipts, perContact: { ...x.readReceipts.perContact, [c.id]: v } } }))} />
          </View>
        );
      })}

      <SectionLabel n="04">Close Circle</SectionLabel>
      <T v="small" muted style={{ marginTop: 8 }}>People you add here may see that you’re active right now. Never “last seen”, and no history is stored. Add people from their card in People.</T>
      <T v="h3" style={{ marginTop: 10 }}>{g.closeCircle.length ? g.closeCircle.map(nameOf).join(', ') : 'Nobody. You’re fully invisible.'}</T>
    </Screen>
  );
}
