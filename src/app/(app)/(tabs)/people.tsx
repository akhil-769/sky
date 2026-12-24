import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { groupChatId, peerId, useActions, useAppState, useContactName } from '@/state/store';
import { validateUsername } from '@/features/identity/username';
import { DEFAULT_AVATAR, sanitizeAvatar } from '@/features/avatar/config';
import { useSkyApi } from '@/features/identity/api';
import type { ConnectionRequest, Profile } from '@/features/identity/types';
import { ApiError, describeError } from '@/net/api';
import { Screen } from '@/ui/components/Screen';
import { Code, T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Row, SectionLabel, Tag, Toggle } from '@/ui/components/Controls';
import { PaperPress, Press } from '@/ui/components/Press';
import { Icon } from '@/ui/components/Icon';
import { ContactAvatar } from '@/ui/components/People';
import { useSheet } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius, space } from '@/ui/theme/tokens';
import { formatDuration } from '@/lib/time';
import { useNow } from '@/ui/hooks';
import { useMessenger } from '@/features/messaging/MessengerProvider';
import { useGroups } from '@/features/groups/GroupProvider';
import { ContactPictureControls } from '@/features/media/ContactPicture';

export default function People() {
  const { t } = useTheme();
  const state = useAppState();
  const a = useActions();
  const groups = useGroups();
  const [groupError, setGroupError] = useState<string | null>(null);
  const nameOf = useContactName();
  const sheet = useSheet();
  const now = useNow(30_000);
  const [q, setQ] = useState('');
  const api = useSkyApi();
  const [result, setResult] = useState<null | { kind: 'found'; profile: Profile } | { kind: 'none' } | { kind: 'invalid' | 'error'; reason: string }>(null);
  const [connections, setConnections] = useState<Profile[]>([]);
  const [incoming, setIncoming] = useState<ConnectionRequest[]>([]);
  const [outgoing, setOutgoing] = useState<ConnectionRequest[]>([]);

  const refresh = useCallback(() => {
    api.connections().then((r) => setConnections(r.connections)).catch(() => {});
    api.requests().then((r) => { setIncoming(r.incoming); setOutgoing(r.outgoing); }).catch(() => {});
  }, [api]);
  useFocusEffect(refresh);

  const friends = Object.values(state.contacts).filter((c) => c.relationship === 'friend' && !c.id.startsWith('u_'));

  const search = async () => {
    const v = validateUsername(q);
    if (!v.ok) return setResult({ kind: 'invalid', reason: v.reason });
    // Exact match only: no prefixes, no suggestions, no "people you may know".
    try {
      setResult({ kind: 'found', profile: await api.directory(v.normalized) });
    } catch (e) {
      setResult(e instanceof ApiError && e.status === 404 ? { kind: 'none' } : { kind: 'error', reason: describeError(e) });
    }
  };
  const request = async (p: Profile) => {
    try {
      const r = await api.sendRequest(p.username);
      setResult({ kind: 'found', profile: { ...r, request: r.status === 'sent' ? 'outgoing' : 'none' } });
      refresh();
    } catch (e) {
      setResult({ kind: 'error', reason: describeError(e) });
    }
  };

  const openFriend = (id: string) => {
    const c = state.contacts[id]!;
    const chat = Object.values(state.chats).find((ch) => ch.kind === 'direct' && ch.members[0] === id);
    sheet.sheet({
      title: nameOf(id),
      render: (close) => <FriendSheet id={id} close={close} chatId={chat?.id} username={c.username} />,
    });
  };

  const waiting = incoming.length + state.requests.length;

  return (
    <Screen bottomInset={90}>
      <T v="mega" style={{ marginTop: 8 }}>People</T>
      <T muted style={{ marginTop: 4 }}>No contact syncing. No suggestions. Just people you choose.</T>

      <View style={{ marginTop: space.xl, marginHorizontal: 4, transform: [{ rotate: '-1.6deg' }] }}>
        <PaperPress onPress={() => router.push('/qr')} accessibilityLabel="My SKY QR" shadow={t.accent2} drop={6}
          face={{ backgroundColor: t.accent, borderRadius: radius.m, flexDirection: 'row', alignItems: 'stretch', overflow: 'hidden' }}>
          <View style={{ flex: 1, padding: 18, gap: 2 }}>
            <T v="h1" color={t.onAccent}>My QR</T>
            <T v="bodyStrong" color={t.onAccent} numberOfLines={1}>@{state.me.username}</T>
            <T v="small" color={t.onAccent}>Show it. They scan it. You approve.</T>
          </View>
          {/* the tear line of a ticket */}
          <View style={{ width: 2, justifyContent: 'space-evenly', alignItems: 'center' }}>
            {[0, 1, 2, 3, 4, 5, 6].map((i) => <View key={i} style={{ width: 3, height: 7, borderRadius: 2, backgroundColor: t.onAccent, opacity: 0.35 }} />)}
          </View>
          <View style={{ width: 104, alignItems: 'center', justifyContent: 'center' }}><Icon name="qr" color={t.onAccent} size={60} /></View>
        </PaperPress>
      </View>

      <View style={{ marginTop: 22 }}>
        <Row label="Pairing code" detail="Meeting in person? Swap a code that lasts 5 minutes" onPress={() => router.push('/pairing')} />
        {waiting ? (
          <PaperPress onPress={() => router.push('/requests')} accessibilityLabel={`Requests, ${waiting}`} shadow={t.accent} drop={4} style={{ marginTop: 14 }}
            face={{ backgroundColor: t.accent2, borderRadius: radius.m, padding: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <T v="h3" color={t.onAccent2}>{waiting === 1 ? 'Someone wants to connect' : `${waiting} people want to connect`}</T>
            <Icon name="chevron" color={t.onAccent2} size={18} />
          </PaperPress>
        ) : <Row label="Requests" detail="None waiting" onPress={() => router.push('/requests')} />}
      </View>

      <SectionLabel>Find by username</SectionLabel>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <Field value={q} onChangeText={(v) => { setQ(v); setResult(null); }} placeholder="exact @username" autoCapitalize="none" onSubmitEditing={search} style={{ flex: 1 }} accessibilityLabel="Exact username" />
        <Button label="Find" size="m" variant="ink" onPress={search} disabled={q.trim().length < 3} />
      </View>
      {result?.kind === 'found' ? (
        <View style={{ marginTop: 12, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.m, backgroundColor: t.surface }}>
          <ContactAvatar avatar={avatarOf(result.profile)} size={48} />
          <View style={{ flex: 1 }}>
            <T v="bodyStrong">{result.profile.display_name ?? `@${result.profile.username}`}</T>
            <T v="small" muted>{result.profile.display_name ? `@${result.profile.username} · ` : ''}<Code>{result.profile.sky_id}</Code></T>
          </View>
          {result.profile.connected ? <Tag kind="live" text="Connected" />
            : result.profile.request === 'outgoing' ? <Tag kind="live" text="Requested" />
            : result.profile.request === 'incoming' ? <Button label="Accept" size="s" onPress={() => request(result.profile)} />
            : result.profile.username === state.me.username ? <Tag kind="planned" text="That’s you" />
            : <Button label="Request" size="s" onPress={() => request(result.profile)} />}
        </View>
      ) : result?.kind === 'none' ? (
        <T v="small" muted style={{ marginTop: 10 }}>No exact match. SKY never suggests similar names, which makes it hard to scrape. They may also have turned off discovery.</T>
      ) : result?.kind === 'invalid' || result?.kind === 'error' ? <T v="small" color={t.danger} style={{ marginTop: 10 }}>{result.reason}</T> : (
        <T v="small" muted style={{ marginTop: 10 }}>Type their exact username. The server allows only a few lookups a minute, so nobody can crawl the directory.</T>
      )}

      {outgoing.length ? (
        <>
          <SectionLabel>Waiting on them</SectionLabel>
          {outgoing.map((r) => (
            <View key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderColor: t.line }}>
              <ContactAvatar avatar={avatarOf(r.profile)} size={42} />
              <T v="bodyStrong" style={{ flex: 1 }}>@{r.profile.username}</T>
              <Button label="Cancel" size="s" variant="ghost" onPress={() => { api.dropRequest(r.id).then(refresh).catch(() => {}); }} />
            </View>
          ))}
        </>
      ) : null}

      <SectionLabel>Connections</SectionLabel>
      {connections.length === 0 ? (
        <T v="small" muted style={{ marginTop: 10 }}>Nobody yet. Share your QR, swap a pairing code, or look someone up.</T>
      ) : connections.map((p) => (
        <Press key={p.username} onPress={() => sheet.sheet({ title: p.display_name ?? `@${p.username}`, render: (close) => <ConnectionSheet p={p} close={close} onChange={refresh} /> })}
          scaleTo={0.985} accessibilityLabel={`${p.display_name ?? p.username}, @${p.username}`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderColor: t.line }}>
          <ContactAvatar avatar={avatarOf(p)} size={48} />
          <View style={{ flex: 1 }}>
            <T v="h3">{p.display_name ?? `@${p.username}`}</T>
            <T v="small" muted>@{p.username} · <Code>{p.sky_id}</Code></T>
          </View>
          <Icon name="chevron" color={t.textMuted} size={18} />
        </Press>
      ))}

      {state.groupInvites.length || groups.invites.length || groups.requested.length ? (
        <>
          <SectionLabel n={outgoing.length ? '03' : '02'}>Group invites</SectionLabel>
          {groups.invites.map((g) => (
            <View key={g.id} style={{ paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line, gap: 10 }}>
              <View>
                <T v="h3">Group invite from {nameOf(peerId(g.from))}</T>
                <T v="small" muted>@{g.from} · expires in {formatDuration(g.expires_at - now)} · end-to-end encrypted (MLS)</T>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button label="Join" size="s" onPress={() => { groups.acceptInvite(g.id).then(() => router.push(`/chat/${groupChatId(g.group)}`)).catch((e) => setGroupError(describeError(e))); }} />
                <Button label="Decline" size="s" variant="ghost" onPress={() => { groups.declineInvite(g.id).catch((e) => setGroupError(describeError(e))); }} />
              </View>
            </View>
          ))}
          {groups.requested.length ? <T v="small" muted style={{ marginTop: 8 }}>Waiting for an admin to approve you in {groups.requested.length} {groups.requested.length === 1 ? 'group' : 'groups'}.</T> : null}
          {groupError ? <T v="small" color={t.danger} style={{ marginTop: 8 }}>{groupError}</T> : null}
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

      {friends.length ? (
        <>
          <SectionLabel>Demo friends</SectionLabel>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 8 }}>
            <Tag kind="prototype" text="Prototype" /><T v="small" muted style={{ flex: 1 }}>Sample people for trying the app. Nothing you send them leaves your phone. Real, encrypted chats are with your connections above.</T>
          </View>
        </>
      ) : null}
      {friends.map((c) => (
        <Press key={c.id} onPress={() => openFriend(c.id)} scaleTo={0.985} accessibilityLabel={`${nameOf(c.id)}, @${c.username}`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderColor: t.line }}>
          <ContactAvatar avatar={c.avatar} picture={c.picture} size={48} />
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

const avatarOf = (p: Profile) => (p.avatar ? sanitizeAvatar(p.avatar) : DEFAULT_AVATAR);

function ConnectionSheet({ p, close, onChange }: { p: Profile; close: () => void; onChange: () => void }) {
  const { t } = useTheme();
  const api = useSkyApi();
  const [confirm, setConfirm] = useState<'remove' | 'block' | null>(null);
  const msgr = useMessenger();
  const state = useAppState();
  const a = useActions();
  const cid = peerId(p.username);
  const known = !!state.contacts[cid];
  const inCircle = state.ghost.closeCircle.includes(cid);
  const run = (fn: () => Promise<unknown>) => { fn().then(() => { onChange(); msgr.refreshConnections().catch(() => {}); close(); }).catch(() => {}); };
  const message = () => { const chatId = msgr.openChatWith(p.username); close(); router.push(`/chat/${chatId}`); };
  return (
    <View style={{ gap: 14 }}>
      <T v="small" muted>@{p.username}</T>
      <View style={{ padding: 14, borderRadius: radius.m, backgroundColor: t.surfaceAlt, gap: 4 }}>
        <T v="label" muted>SKY ID</T>
        <T v="code" selectable>{p.sky_id}</T>
        <T v="small" muted>Compare it in person to be sure you found the right account, not a lookalike name. It stays the same if they restore on a new phone, so it can’t show that. SKY warns you in the chat when their security key changes, and checks it against SKY’s public key log. To be sure no one is in the middle, compare safety numbers in the chat’s ••• menu.</T>
      </View>
      {p.bio ? <T>{p.bio}</T> : null}
      {!confirm ? <Button label={`Message @${p.username}`} icon="send" full onPress={message} /> : null}
      {known && !confirm ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <View style={{ flex: 1 }}>
            <T v="bodyStrong">Close Circle</T>
            <T v="small" muted>Lets them see when you’re in SKY right now. Never “last seen”, never history.</T>
          </View>
          <Toggle label="Close Circle" value={inCircle} onChange={(v) => a.updateGhost((g) => ({ ...g, closeCircle: v ? [...g.closeCircle, cid] : g.closeCircle.filter((x) => x !== cid) }))} />
        </View>
      ) : null}
      {confirm ? (
        <View style={{ gap: 8 }}>
          <T v="bodyStrong">{confirm === 'block' ? `Block @${p.username}? They won’t be told, and they won’t be able to find or request you.` : `Remove @${p.username}? You can reconnect later.`}</T>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button label={confirm === 'block' ? 'Block' : 'Remove'} size="m" variant="danger" onPress={() => run(() => (confirm === 'block' ? api.block(p.username) : api.removeConnection(p.username)))} />
            <Button label="Keep" size="m" variant="ghost" onPress={() => setConfirm(null)} />
          </View>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button label="Remove" size="m" variant="ghost" onPress={() => setConfirm('remove')} />
          <Button label="Block" size="m" variant="danger" onPress={() => setConfirm('block')} />
        </View>
      )}
    </View>
  );
}

function FriendSheet({ id, chatId, username, close }: { id: string; chatId?: string; username: string; close: () => void }) {
  const state = useAppState();
  const a = useActions();
  const msgr = useMessenger();
  // A real connection (end-to-end encrypted), whether or not a chat with them was opened yet.
  const real = id === peerId(username);
  const saveAlias = (v: string) => { if (real) msgr.savePrefs(id, { alias: v }); else a.setAlias(id, v); };
  const duo = state.contacts[id]?.duo;
  const duoDetail = duo?.mine && duo.theirs ? 'On for both of you: stickers with both your SKY Selves.'
    : duo?.mine ? 'You allow it. They haven’t turned it on for you, so none can be sent.'
    : duo?.theirs ? 'They allow it. Turn it on to use both your SKY Selves in stickers.'
    : 'Stickers with both your SKY Selves. Needs both of you to turn it on.';
  const inCircle = state.ghost.closeCircle.includes(id);
  const [alias, setAlias] = useState(state.contacts[id]?.alias ?? '');
  return (
    <View style={{ gap: 14 }}>
      <T v="small" muted>@{username}</T>
      {chatId ? <Button label="Open chat" full icon="chevron" onPress={() => { close(); router.push(`/chat/${chatId}`); }} /> : null}
      <T v="label" muted>Private alias (only you see it)</T>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Field value={alias} onChangeText={setAlias} placeholder="e.g. chaos" maxLength={24} style={{ flex: 1 }} accessibilityLabel="Private alias" />
        <Button label="Save" size="m" variant="ink" onPress={() => { saveAlias(alias); close(); }} />
      </View>
      {real ? <T v="small" muted>Synced to your other devices, end to end. They never see it.</T> : null}
      <ContactPictureControls has={!!state.contacts[id]?.picture} onChange={(picture) => a.patchContact(id, { picture })} />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1 }}>
          <T v="bodyStrong">Close Circle</T>
          <T v="small" muted>Lets them see when you’re active. Never “last seen”, never history.</T>
        </View>
        <Toggle label="Close Circle" value={inCircle} onChange={(v) => a.updateGhost((g) => ({ ...g, closeCircle: v ? [...g.closeCircle, id] : g.closeCircle.filter((x) => x !== id) }))} />
      </View>
      {real ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <View style={{ flex: 1 }}>
            <T v="bodyStrong">Allow duo stickers</T>
            <T v="small" muted>{duoDetail}</T>
          </View>
          <Toggle label="Allow duo stickers" value={!!duo?.mine} onChange={(v) => msgr.setDuo(id, v)} />
        </View>
      ) : null}
    </View>
  );
}
