import React, { useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { router } from 'expo-router';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Screen } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { IconButton, Button } from '@/ui/components/Button';
import { Field } from '@/ui/components/Controls';
import { EmptyState } from '@/ui/components/EmptyState';
import { GhostMark } from '@/ui/components/GhostMark';
import { PaperPress, Press } from '@/ui/components/Press';
import { ListSkeleton } from '@/ui/components/Skeleton';
import { Icon } from '@/ui/components/Icon';
import { Wordmark } from '@/ui/components/Wordmark';
import { ExpiryRing } from '@/ui/components/ExpiryRing';
import { ContactAvatar, GroupAvatar } from '@/ui/components/People';
import { useSheet } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette, radius, space } from '@/ui/theme/tokens';
import { useAppState, useContactName } from '@/state/store';
import { previewText } from '@/features/messaging/preview';
import { expiresAt } from '@/features/messaging/expiry';
import { useCountdown } from '@/features/messaging/countdown';
import type { Chat, Message } from '@/features/messaging/types';
import type { AvatarConfig } from '@/features/avatar/config';
import type { Contact } from '@/state/types';
import { arrive } from '@/ui/motion';

/** Only what fits on the first screen arrives with a stagger. */
const FIRST_ROWS = 7;

export default function Chats() {
  const { t, reduceMotion } = useTheme();
  const state = useAppState();
  const nameOf = useContactName();
  const sheet = useSheet();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);

  const rows = useMemo(() => {
    const visible = Object.values(state.chats).filter((c) => !c.locked);
    const withLast = visible.map((c) => {
      const msgs = state.messages[c.id] ?? [];
      return { chat: c, last: msgs[msgs.length - 1], msgs };
    });
    // Unread first, then newest.
    withLast.sort((a, b) => Number(b.chat.unread > 0) - Number(a.chat.unread > 0) || (b.last?.sentAt ?? 0) - (a.last?.sentAt ?? 0));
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

  const fresh = rows.filter((r) => r.chat.unread > 0).length;
  const header = (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Wordmark size={44} />
          <Press onPress={() => router.push('/ghost')} accessibilityLabel="Ghost Mode is active. Open Ghost Mode settings" hitSlop={10} scaleTo={0.88} style={{ paddingTop: 6 }}>
            <GhostMark size={26} color={t.accent} eye={t.onAccent} still />
          </Press>
        </View>
        <View style={{ flexDirection: 'row', gap: 4 }}>
          <IconButton name={searching ? 'close' : 'search'} label={searching ? 'Close search' : 'Search chats'} onPress={() => { setSearching(!searching); setQuery(''); }} />
          <IconButton name="plus" label="New chat or group" onPress={openNew} bg={t.surfaceAlt} />
        </View>
      </View>

      {searching ? <Field value={query} onChangeText={setQuery} placeholder="Search names & messages on this phone" autoFocus style={{ marginTop: space.l }} accessibilityLabel="Search chats" /> : null}

      {state.requests.length > 0 && !searching ? (
        <Press onPress={() => router.push('/requests')} accessibilityLabel={`${state.requests.length} message requests`} scaleTo={0.98}
          style={{ marginTop: space.l, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1.5, borderStyle: 'dashed', borderColor: t.textMuted, borderRadius: radius.m, padding: 14 }}>
          <View>
            <T v="bodyStrong">{state.requests.length} message request{state.requests.length > 1 ? 's' : ''}</T>
            <T v="small" muted>From people you haven’t added. Images stay blurred.</T>
          </View>
          <Icon name="chevron" color={t.textMuted} size={18} />
        </Press>
      ) : null}

      <T v="h1" accessibilityRole="header" style={{ marginTop: space.xl, marginBottom: space.s }}>{fresh ? `${fresh} new` : 'Chats'}</T>
    </View>
  );

  return (
    <Screen scroll={false} style={{ paddingBottom: 0 }}>
      <FlatList
        data={state.restored ? rows : []}
        keyExtractor={(r) => r.chat.id}
        ListHeaderComponent={header}
        ListEmptyComponent={!state.restored ? <ListSkeleton />
          : query ? <EmptyState scene="search" title="Nothing matches." body="Search only covers what is still on this phone. Expired messages are gone for good." />
          : <EmptyState scene="quiet" title="Quiet in here." body="Add someone by username, QR or pairing code to start." action={{ label: 'Find someone', onPress: () => router.push('/people') }} />}
        ListFooterComponent={
          <View style={{ marginTop: space.xl, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <T v="small" muted style={{ flex: 1 }}>Messages vanish 24 h after they’re sent, unless a chat says otherwise.</T>
            {/* Always shown, so its presence never reveals whether locked chats exist. */}
            <Press onPress={() => router.push('/locked')} accessibilityLabel="Locked chats" style={{ flexDirection: 'row', gap: 6, alignItems: 'center', minHeight: 44, paddingHorizontal: 8 }}>
              <Icon name="lock" size={16} color={t.textMuted} />
              <T v="label" muted>Locked</T>
            </Press>
          </View>
        }
        renderItem={({ item, index }) => {
          const { chat, last } = item;
          const contact = state.contacts[chat.members[0]!];
          const isGroup = chat.kind === 'group';
          return (
            <Animated.View entering={arrive(!reduceMotion && index < FIRST_ROWS, index)}>
              <ChatRow chat={chat} last={last} first={index === 0}
                title={isGroup ? chat.name! : nameOf(chat.members[0]!)}
                sub={isGroup ? `${chat.members.length + 1} people` : contact?.alias ? `@${contact.username} · your alias` : `@${contact?.username}`}
                preview={previewText(last, nameOf)}
                contact={contact} avatars={isGroup ? chat.members.map((m) => state.contacts[m]?.avatar).filter((x): x is AvatarConfig => !!x) : undefined} />
            </Animated.View>
          );
        }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + 120 }}
        initialNumToRender={10}
        windowSize={7}
      />
    </Screen>
  );
}

type RowProps = { chat: Chat; last?: Message; first: boolean; title: string; sub: string; preview: string; contact?: Contact; avatars?: AvatarConfig[] };

/** A chat in the inbox. Unread ones are set larger, and the newest of them lies on paper. */
function ChatRow({ chat, last, first, title, sub, preview, contact, avatars }: RowProps) {
  const { t } = useTheme();
  const unread = chat.unread > 0;
  const onPaper = unread && first;
  const size = unread ? 62 : 50;
  const a11y = { onPress: () => router.push(`/chat/${chat.id}`), accessibilityLabel: `${title}. ${unread ? `${chat.unread} unread.` : ''} ${last ? preview : ''}` };
  const body = (
    <>
      {avatars ? <GroupAvatar avatars={avatars} size={size} /> : contact ? <ContactAvatar avatar={contact.avatar} picture={contact.picture} size={size} /> : null}
      <View style={{ flex: 1, gap: unread ? 4 : 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
          <T v="h3" numberOfLines={1} style={[{ flexShrink: 1 }, unread ? { fontSize: 23, lineHeight: 28 } : null]}>{title}</T>
          {unread ? null : <T v="small" muted numberOfLines={1} style={{ flexShrink: 2 }}>{sub}</T>}
        </View>
        <T v={unread ? 'body' : 'small'} numberOfLines={unread ? 2 : 1} muted={!unread}>{preview}</T>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 8, alignSelf: unread ? 'stretch' : 'center', justifyContent: 'space-between' }}>
        {last ? <Fades m={last} /> : null}
        {unread ? (
          <View style={{ minWidth: 24, height: 24, paddingHorizontal: 6, borderRadius: 6, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '-4deg' }] }}>
            <T v="mono" color={t.onAccent} style={{ letterSpacing: 0 }}>{chat.unread}</T>
          </View>
        ) : null}
      </View>
    </>
  );
  const line = { flexDirection: 'row', gap: 14, alignItems: 'center' } as const;
  return onPaper
    ? <PaperPress {...a11y} shadow={t.accent2} drop={5} face={{ ...line, backgroundColor: t.surface, borderRadius: radius.m, padding: 14, borderWidth: 1.5, borderColor: t.accent2 }} style={{ marginBottom: 8 }}>{body}</PaperPress>
    : <Press {...a11y} scaleTo={0.985} style={[line, { paddingVertical: unread ? 16 : 13, borderBottomWidth: 1, borderColor: t.line }]}>{body}</Press>;
}

/** How long the last message has left; it changes colour when that's nearly up. */
function Fades({ m }: { m: Message }) {
  const { t } = useTheme();
  const { label, fraction, ending } = useCountdown(m);
  const color = ending ? (t.dark ? palette.pink : t.danger) : t.textMuted;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }} accessibilityLabel={`${label} left`}>
      <ExpiryRing fraction={fraction} endsAt={expiresAt(m)} ttlMs={m.ttlMs} color={color} track={t.line} size={14} />
      <T v="mono" color={color} style={{ fontSize: 12 }}>{label}</T>
    </View>
  );
}
