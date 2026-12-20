import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { useActions, useAppState, useContactName } from '@/state/store';
import { validateUsername } from '@/features/identity/username';
import { SAMPLE_DIRECTORY } from '@/data/sample';
import { DEFAULT_AVATAR } from '@/features/avatar/config';
import { Screen } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, SectionLabel, Tag, Toggle } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { Icon } from '@/ui/components/Icon';
import { ContactAvatar } from '@/ui/components/People';
import { useSheet } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius, space } from '@/ui/theme/tokens';
import { formatDuration } from '@/lib/time';
import { useNow } from '@/ui/hooks';

export default function People() {
  const { t } = useTheme();
  const state = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const sheet = useSheet();
  const now = useNow(30_000);
  const [q, setQ] = useState('');
  const [result, setResult] = useState<null | { kind: 'found'; username: string } | { kind: 'none' } | { kind: 'invalid'; reason: string }>(null);

  const friends = Object.values(state.contacts).filter((c) => c.relationship === 'friend');
  const pending = Object.values(state.contacts).filter((c) => c.relationship === 'requested');

  const search = () => {
    const v = validateUsername(q);
    if (!v.ok) return setResult({ kind: 'invalid', reason: v.reason });
    // Exact match only: no prefixes, no suggestions, no "people you may know".
    setResult(SAMPLE_DIRECTORY.includes(v.normalized) ? { kind: 'found', username: v.normalized } : { kind: 'none' });
  };

  const openFriend = (id: string) => {
    const c = state.contacts[id]!;
    const chat = Object.values(state.chats).find((ch) => ch.kind === 'direct' && ch.members[0] === id);
    sheet.sheet({
      title: nameOf(id),
      render: (close) => <FriendSheet id={id} close={close} chatId={chat?.id} username={c.username} />,
    });
  };

  return (
    <Screen bottomInset={90}>
      <T v="mega" style={{ marginTop: 8 }}>People</T>
      <T muted style={{ marginTop: 4 }}>No contact syncing. No suggestions. Just people you choose.</T>

      <View style={{ flexDirection: 'row', gap: 10, marginTop: space.xl, height: 190 }}>
        <Press onPress={() => router.push('/qr')} accessibilityLabel="My SKY QR" scaleTo={0.97}
          style={{ flex: 1.1, backgroundColor: t.accent, borderRadius: radius.l, padding: 16, justifyContent: 'space-between' }}>
          <Icon name="qr" color={t.onAccent} size={34} />
          <View>
            <T v="h2" color={t.onAccent}>My QR</T>
            <T v="small" color={t.onAccent}>Show or share your code</T>
          </View>
        </Press>
        <View style={{ flex: 1, gap: 10 }}>
          <Press onPress={() => router.push('/pairing')} accessibilityLabel="Pairing code" scaleTo={0.97}
            style={{ flex: 1, backgroundColor: t.surfaceAlt, borderRadius: radius.l, padding: 14, justifyContent: 'flex-end' }}>
            <T v="h3">Pairing code</T>
            <T v="small" muted>Expires in 5 min</T>
          </Press>
          <Press onPress={() => router.push('/requests')} accessibilityLabel={`Requests, ${state.requests.length}`} scaleTo={0.97}
            style={{ flex: 1, backgroundColor: t.accent2, borderRadius: radius.l, padding: 14, justifyContent: 'space-between', flexDirection: 'row', alignItems: 'flex-end' }}>
            <T v="h3" color={t.onAccent2}>Requests</T>
            <T v="h1" color={t.onAccent2} style={{ fontSize: 34, lineHeight: 34 }}>{state.requests.length}</T>
          </Press>
        </View>
      </View>

      <SectionLabel n="01">Find by username</SectionLabel>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <Field value={q} onChangeText={(v) => { setQ(v); setResult(null); }} placeholder="exact @username" autoCapitalize="none" onSubmitEditing={search} style={{ flex: 1 }} accessibilityLabel="Exact username" />
        <Button label="Find" size="m" variant="ink" onPress={search} disabled={q.trim().length < 3} />
      </View>
      {result?.kind === 'found' ? (
        <View style={{ marginTop: 12, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.m, backgroundColor: t.surface }}>
          <ContactAvatar avatar={Object.values(state.contacts).find((c) => c.username === result.username)?.avatar ?? DEFAULT_AVATAR} size={48} />
          <View style={{ flex: 1 }}><T v="bodyStrong">@{result.username}</T><T v="small" muted>Only what they allow strangers to see</T></View>
          {Object.values(state.contacts).some((c) => c.username === result.username && c.relationship !== 'none') ? <Tag kind="live" text="Requested" /> : (
            <Button label="Request" size="s" onPress={() => {
              const existing = Object.values(state.contacts).find((c) => c.username === result.username);
              a.addContactRequest(existing ?? { id: `c_${result.username}`, username: result.username, displayName: result.username, avatar: DEFAULT_AVATAR, relationship: 'requested', vibe: { enabledByMe: false, enabledByThem: false, theirAudience: 'friends', mutedByThem: false } });
            }} />
          )}
        </View>
      ) : result?.kind === 'none' ? (
        <T v="small" muted style={{ marginTop: 10 }}>No exact match. SKY never suggests similar names, which makes it hard to scrape. They may also have turned off discovery.</T>
      ) : result?.kind === 'invalid' ? <T v="small" color={t.danger} style={{ marginTop: 10 }}>{result.reason}</T> : (
        <T v="small" muted style={{ marginTop: 10 }}>Prototype directory. Try “rin.rin”. Lookups will be rate-limited on the server (Phase 2).</T>
      )}

      {pending.length ? (
        <>
          <SectionLabel n="02">Waiting on them</SectionLabel>
          {pending.map((c) => (
            <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderColor: t.line }}>
              <ContactAvatar avatar={c.avatar} size={42} />
              <T v="bodyStrong" style={{ flex: 1 }}>@{c.username}</T>
              <Tag kind="prototype" text="Requested" />
            </View>
          ))}
        </>
      ) : null}

      {state.groupInvites.length ? (
        <>
          <SectionLabel n={pending.length ? '03' : '02'}>Group invites</SectionLabel>
          {state.groupInvites.map((g) => (
            <View key={g.id} style={{ paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line, gap: 10 }}>
              <View>
                <T v="h3">{g.groupName}</T>
                <T v="small" muted>{nameOf(g.invitedBy)} invited you · {g.members} members · expires in {formatDuration(g.expiresAt - now)}</T>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button label="Join" size="s" onPress={() => a.answerInvite(g.id, true)} />
                <Button label="Decline" size="s" variant="ghost" onPress={() => a.answerInvite(g.id, false)} />
              </View>
            </View>
          ))}
        </>
      ) : null}

      <SectionLabel n="·">Friends</SectionLabel>
      {friends.map((c) => (
        <Press key={c.id} onPress={() => openFriend(c.id)} scaleTo={0.985} accessibilityLabel={`${nameOf(c.id)}, @${c.username}`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderColor: t.line }}>
          <ContactAvatar avatar={c.avatar} size={48} />
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <T v="h3">{nameOf(c.id)}</T>
              {state.ghost.closeCircle.includes(c.id) ? <Tag kind="live" text="Close Circle" /> : null}
            </View>
            <T v="small" muted>@{c.username}{c.alias ? ` · real name: ${c.displayName}` : ''}</T>
          </View>
          <Icon name="chevron" color={t.textMuted} size={18} />
        </Press>
      ))}
    </Screen>
  );
}

function FriendSheet({ id, chatId, username, close }: { id: string; chatId?: string; username: string; close: () => void }) {
  const state = useAppState();
  const a = useActions();
  const inCircle = state.ghost.closeCircle.includes(id);
  const [alias, setAlias] = useState(state.contacts[id]?.alias ?? '');
  return (
    <View style={{ gap: 14 }}>
      <T v="small" muted>@{username}</T>
      {chatId ? <Button label="Open chat" full icon="chevron" onPress={() => { close(); router.push(`/chat/${chatId}`); }} /> : null}
      <T v="label" muted>Private alias (only you see it)</T>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Field value={alias} onChangeText={setAlias} placeholder="e.g. chaos" maxLength={24} style={{ flex: 1 }} accessibilityLabel="Private alias" />
        <Button label="Save" size="m" variant="ink" onPress={() => { a.setAlias(id, alias); close(); }} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1 }}>
          <T v="bodyStrong">Close Circle</T>
          <T v="small" muted>Lets them see when you’re active. Never “last seen”, never history.</T>
        </View>
        <Toggle label="Close Circle" value={inCircle} onChange={(v) => a.updateGhost((g) => ({ ...g, closeCircle: v ? [...g.closeCircle, id] : g.closeCircle.filter((x) => x !== id) }))} />
      </View>
    </View>
  );
}
