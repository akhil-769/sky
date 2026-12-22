import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Tag } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { groupChatId } from '@/state/store';
import { useGroups } from '@/features/groups/GroupProvider';
import { parseJoinLink, type Preview } from '@/features/groups/links';
import { describeError } from '@/net/api';

type Info = { from: string; members: number; approval: boolean; alreadyMember: boolean; preview: Preview | null };

/**
 * Opened from a group invite link or QR (sky://join/…). Shows what the link says,
 * never joins by itself: joining is one tap, and with admin approval it's a request.
 */
export default function JoinGroup() {
  const { t: raw } = useLocalSearchParams<{ t: string }>();
  const { t } = useTheme();
  const groups = useGroups();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requested, setRequested] = useState(false);
  const link = raw && parseJoinLink(raw) ? raw : null;

  useEffect(() => {
    if (!link || !groups.ready) return;
    let alive = true;
    groups.resolveLink(link)
      .then((i) => { if (alive) setInfo(i); })
      .catch((e) => { if (alive) setError(describeError(e) === 'Not found.' ? 'This invite doesn’t work any more: it expired, was used up, or was revoked.' : describeError(e)); });
    return () => { alive = false; };
  }, [link, groups]);

  const join = async () => {
    if (!link) return;
    setBusy(true);
    setError(null);
    try {
      const r = await groups.joinLink(link, info?.preview ?? null);
      if (r.status === 'joined' && r.group) router.replace(`/chat/${groupChatId(r.group)}`);
      else setRequested(true);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const body = !groups.available
    ? <T muted>Group invites need the SKY app.</T>
    : !link
      ? <T muted>That isn’t a SKY group invite.</T>
      : requested
        ? <T muted>Asked. An admin of the group has to approve you; you’ll see the group in your chats when they do.</T>
        : info
          ? (
            <View style={{ gap: 10 }}>
              <T v="h1">{info.preview?.name ?? 'A SKY group'}</T>
              {info.preview?.desc ? <T muted>{info.preview.desc}</T> : null}
              {!info.preview ? <T v="small" muted>The group’s name couldn’t be read from this link.</T> : null}
              <T>@{info.from} invited you · {info.members} {info.members === 1 ? 'member' : 'members'}</T>
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                <Tag kind="live" text="MLS · end-to-end" />
                {info.approval ? <Tag kind="live" text="Admins approve new members" /> : null}
              </View>
              <T v="small" muted>Members will see your username. You won’t be able to read messages sent before you joined.</T>
              {info.alreadyMember
                ? <T muted>You’re already in this group.</T>
                : <Button label={busy ? 'One moment…' : info.approval ? 'Ask to join' : 'Join group'} full icon="chevron" disabled={busy} onPress={join} />}
            </View>
          )
          : !error ? <T muted>Checking the invite…</T> : null;

  return (
    <Screen>
      <TopBar kicker="Group invite" />
      {body}
      {error ? <T v="small" color={t.danger} style={{ marginTop: 12 }}>{error}</T> : null}
    </Screen>
  );
}
