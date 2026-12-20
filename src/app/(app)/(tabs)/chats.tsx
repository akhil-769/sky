import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { Screen } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { IconButton, Button } from '@/ui/components/Button';
import { Field } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { Icon } from '@/ui/components/Icon';
import { Wordmark } from '@/ui/components/Wordmark';
import { ExpiryRing } from '@/ui/components/ExpiryRing';
import { ContactAvatar, GroupAvatar } from '@/ui/components/People';
import { useSheet } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius, space } from '@/ui/theme/tokens';
import { useAppState, useContactName } from '@/state/store';
import { previewText } from '@/features/messaging/preview';
import { remainingFraction, remainingMs } from '@/features/messaging/expiry';
import { formatDuration } from '@/lib/time';
import { useNow } from '@/ui/hooks';

export default function Chats() {
  const { t, reduceMotion } = useTheme();
  const state = useAppState();
  const nameOf = useContactName();
  const sheet = useSheet();
  const now = useNow(15_000);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);

  const rows = useMemo(() => {
    const visible = Object.values(state.chats).filter((c) => !c.locked);
    const withLast = visible.map((c) => {
      const msgs = state.messages[c.id] ?? [];
      return { chat: c, last: msgs[msgs.length - 1], msgs };
    });
    withLast.sort((a, b) => (b.last?.sentAt ?? 0) - (a.last?.sentAt ?? 0));
    const q = query.trim().toLowerCase();
    if (!q) return withLast;
    // Search runs only over messages already decrypted on this device.
    return withLast.filter(({ chat, msgs }) => {
      const title = chat.kind === 'group' ? chat.name ?? '' : `${nameOf(chat.members[0]!)} ${state.contacts[chat.members[0]!]?.username ?? ''}`;
      return title.toLowerCase().includes(q) || msgs.some((m) => m.kind === 'text' && m.text.toLowerCase().includes(q));
    });
  }, [state.chats, state.messages, state.contacts, query, nameOf]);

  const openNew = () => sheet.sheet({
    title: 'Start something',
    render: (close) => (
      <View style={{ gap: 10 }}>
        <Button label="New group" variant="accent" full icon="chevron" onPress={() => { close(); router.push('/new-group'); }} />
        <Button label="Find by username" variant="ghost" full icon="search" onPress={() => { close(); router.push('/people'); }} />
        <Button label="Show my QR" variant="ghost" full icon="qr" onPress={() => { close(); router.push('/qr'); }} />
        <Button label="Pairing code" variant="ghost" full icon="chevron" onPress={() => { close(); router.push('/pairing'); }} />
      </View>
    ),
  });

  return (
    <Screen bottomInset={90}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Wordmark size={44} />
        <View style={{ flexDirection: 'row', gap: 4 }}>
          <IconButton name={searching ? 'close' : 'search'} label={searching ? 'Close search' : 'Search chats'} onPress={() => { setSearching(!searching); setQuery(''); }} />
          <IconButton name="plus" label="New chat or group" onPress={openNew} bg={t.surfaceAlt} />
        </View>
      </View>

      <Press onPress={() => router.push('/ghost')} accessibilityLabel="Ghost Mode is active. Open Ghost Mode settings" scaleTo={0.98}
        style={{ marginTop: space.l, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: t.accent, borderRadius: radius.pill, paddingVertical: 10, paddingHorizontal: 14, alignSelf: 'flex-start' }}>
        <Icon name="ghost" size={18} color={t.onAccent} />
        <T v="label" color={t.onAccent}>Ghost Mode · you're invisible</T>
      </Press>

      {searching ? <Field value={query} onChangeText={setQuery} placeholder="Search names & messages on this phone" autoFocus style={{ marginTop: space.l }} accessibilityLabel="Search chats" /> : null}

      {state.requests.length > 0 && !searching ? (
        <Press onPress={() => router.push('/requests')} accessibilityLabel={`${state.requests.length} message requests`} scaleTo={0.98}
          style={{ marginTop: space.l, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1.5, borderStyle: 'dashed', borderColor: t.textMuted, borderRadius: radius.m, padding: 14 }}>
          <View>
            <T v="bodyStrong">{state.requests.length} message request{state.requests.length > 1 ? 's' : ''}</T>
            <T v="small" muted>From people you haven't added. Images stay blurred.</T>
          </View>
          <Icon name="chevron" color={t.textMuted} size={18} />
        </Press>
      ) : null}

      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: space.xxl, marginBottom: space.s }}>
        <T v="h1">Chats</T>
        <T v="mono" muted>{String(rows.length).padStart(2, '0')}</T>
      </View>

      {rows.length === 0 ? (
        <View style={{ paddingVertical: 40, gap: 8 }}>
          <T v="h3">{query ? 'Nothing matches.' : 'Quiet in here.'}</T>
          <T muted>{query ? 'Search only covers what is still on this phone. Expired messages are gone for good.' : 'Add someone by username, QR or pairing code to start.'}</T>
        </View>
      ) : rows.map(({ chat, last }, i) => {
        const isGroup = chat.kind === 'group';
        const contact = state.contacts[chat.members[0]!];
        const title = isGroup ? chat.name! : nameOf(chat.members[0]!);
        const sub = isGroup ? `${chat.members.length + 1} people` : contact?.alias ? `@${contact.username} · your alias` : `@${contact?.username}`;
        const frac = last ? remainingFraction(last, now) : 0;
        return (
          <Animated.View key={chat.id} entering={reduceMotion ? undefined : FadeInDown.delay(i * 50).duration(380)}>
            <Press onPress={() => router.push(`/chat/${chat.id}`)} scaleTo={0.985} accessibilityLabel={`${title}. ${chat.unread ? `${chat.unread} unread.` : ''} ${last ? previewText(last, nameOf) : ''}`}
              style={{ flexDirection: 'row', gap: 14, paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line, alignItems: 'center' }}>
              {isGroup ? <GroupAvatar avatars={chat.members.map((m) => state.contacts[m]?.avatar).filter((a): a is NonNullable<typeof a> => !!a)} size={54} />
                : contact ? <ContactAvatar avatar={contact.avatar} size={54} /> : null}
              <View style={{ flex: 1, gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                  <T v="h3" numberOfLines={1} style={{ flexShrink: 1 }}>{title}</T>
                  <T v="small" muted numberOfLines={1} style={{ flexShrink: 2 }}>{sub}</T>
                </View>
                <T v="small" numberOfLines={1} muted={!chat.unread} style={chat.unread ? { fontFamily: 'Inter_500Medium' } : undefined}>{previewText(last, nameOf)}</T>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 6 }}>
                {last ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    <ExpiryRing fraction={frac} color={t.textMuted} track={t.line} size={13} />
                    <T v="mono" muted style={{ fontSize: 12 }}>{formatDuration(remainingMs(last, now))}</T>
                  </View>
                ) : null}
                {chat.unread ? (
                  <View style={{ minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: 6, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '-4deg' }] }}>
                    <T v="label" color={t.onAccent} style={{ letterSpacing: 0 }}>{chat.unread}</T>
                  </View>
                ) : null}
              </View>
            </Press>
          </Animated.View>
        );
      })}

      <View style={{ marginTop: space.xl, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <T v="small" muted style={{ flex: 1 }}>Messages vanish 24 h after they're sent, unless a chat says otherwise.</T>
        {/* Always shown, so its presence never reveals whether locked chats exist. */}
        <Press onPress={() => router.push('/locked')} accessibilityLabel="Locked chats" style={{ flexDirection: 'row', gap: 6, alignItems: 'center', padding: 8 }}>
            <Icon name="lock" size={16} color={t.textMuted} />
            <T v="label" muted>Locked</T>
          </Press>
      </View>
    </Screen>
  );
}
