import React, { useCallback, useEffect, useState } from 'react';
import { Share, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Row, SectionLabel, Segmented, Tag, Toggle } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { Icon } from '@/ui/components/Icon';
import { QR } from '@/ui/components/QR';
import { useSheet } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette } from '@/ui/theme/tokens';
import { peerId, useActions, useAppState, useContactName } from '@/state/store';
import { useGroups } from '@/features/groups/GroupProvider';
import type { Roster } from '@/features/groups/engine';
import { GROUP_DESC_MAX, GROUP_NAME_MAX } from '@/features/messaging/protocol';
import { describeError } from '@/net/api';
import { GROUP_TIMERS } from '../new-group';

const LINK_TTLS = [{ value: 3600, label: '1 h' }, { value: 86_400, label: '24 h' }, { value: 7 * 86_400, label: '7 days' }];
const LINK_USES = [{ value: 0, label: 'Any' }, { value: 1, label: '1' }, { value: 10, label: '10' }, { value: 50, label: '50' }];
const REASONS = [
  { value: 'spam', label: 'Spam' }, { value: 'harassment', label: 'Harassment' }, { value: 'abuse', label: 'Abuse' },
  { value: 'illegal', label: 'Illegal content' }, { value: 'impersonation', label: 'Impersonation' }, { value: 'other', label: 'Something else' },
];

const when = (ms: number) => new Date(ms).toLocaleString();

/** A real (MLS) group: members, roles, invites, links, approval, settings, leave and report. */
export default function GroupInfo() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTheme();
  const s = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const groups = useGroups();
  const sheet = useSheet();
  const chat = s.chats[id];
  const gid = chat?.group?.id;
  const [roster, setRoster] = useState<Roster | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(chat?.name ?? '');
  const [desc, setDesc] = useState(chat?.description ?? '');
  const [link, setLink] = useState<{ id: string; link: string; expiresAt: number } | null>(null);
  const [ttl, setTtl] = useState(86_400);
  const [uses, setUses] = useState(0);

  const load = useCallback(async () => {
    if (!gid) return;
    try {
      setRoster(await groups.roster(gid));
    } catch (e) {
      setError(describeError(e));
    }
  }, [gid, groups]);

  useEffect(() => {
    const t0 = setTimeout(() => { load(); }, 0);
    return () => clearTimeout(t0);
  }, [load]);

  if (!chat?.group || !gid) {
    return <Screen><TopBar kicker="Group" /><T muted>This group isn’t on this phone.</T></Screen>;
  }
  const g = chat.group;
  const admin = g.role === 'admin' && !g.left;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const memberSheet = (username: string, role: string) => sheet.sheet({
    title: nameOf(peerId(username)),
    render: (close) => (
      <View style={{ gap: 4 }}>
        <T v="small" muted>@{username} · {role === 'admin' ? 'Admin' : 'Member'}</T>
        <Row label={role === 'admin' ? 'Remove as admin' : 'Make admin'} onPress={() => { close(); run(() => groups.setRole(gid, username, role === 'admin' ? 'member' : 'admin')); }} />
        <Row label="Remove from group" danger detail="Their access ends now; the group’s keys change without them." onPress={() => { close(); run(() => groups.remove(gid, username)); }} />
      </View>
    ),
  });

  const inviteSheet = () => {
    const members = new Set(roster?.members.map((m) => m.username) ?? []);
    const invited = new Set(roster?.invites ?? []);
    const friends = Object.values(s.contacts).filter((c) => c.relationship === 'friend' && c.id.startsWith('u_') && !members.has(c.username) && !invited.has(c.username));
    sheet.sheet({
      title: 'Invite friends',
      render: (close) => (
        <View style={{ gap: 4 }}>
          {friends.length === 0 ? <T v="small" muted>Everyone you’re connected with is already here or invited. Share an invite link instead.</T> : null}
          {friends.map((c) => <Row key={c.id} label={nameOf(c.id)} detail={`@${c.username}`} onPress={() => { close(); run(() => groups.invite(gid, [c.username])); }} />)}
        </View>
      ),
    });
  };

  const reportSheet = () => {
    const recent = (s.messages[id] ?? []).filter((m) => m.kind === 'text' && m.from !== 'me').slice(-20);
    sheet.sheet({
      title: 'Report this group',
      render: (close) => <ReportForm recent={recent.map((m) => ({ id: m.id, text: `${nameOf(m.from)}: ${(m as { text: string }).text}` }))}
        onSend={async (reason, evidence, leave) => {
          await groups.report(gid, reason, evidence || undefined);
          if (leave) await groups.leave(gid, true);
          close();
          if (leave) router.replace('/chats');
        }} />,
    });
  };

  const members = roster?.members ?? [];
  return (
    <Screen>
      <TopBar kicker="Group" />
      <T v="h1">{chat.name ?? 'Group'}</T>
      {chat.description ? <T muted style={{ marginTop: 6 }}>{chat.description}</T> : null}
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <Tag kind="live" text="MLS · end-to-end" />
        <Tag kind="live" text={g.timerS ? `Timer ${GROUP_TIMERS.find((x) => x.value === g.timerS)?.label ?? `${Math.round(g.timerS / 60)} min`}` : 'Timer off'} />
        {g.approval ? <Tag kind="live" text="Admin approval" /> : null}
        {admin ? <Tag kind="live" text="You’re admin" /> : null}
      </View>
      {g.pending ? <T v="small" muted style={{ marginTop: 10 }}>Waiting for an admin’s phone to add this device to the group’s encryption. That happens when one of them opens SKY.</T> : null}
      {g.left ? <T v="small" muted style={{ marginTop: 10 }}>You’re not in this group any more. Nothing new reaches this phone.</T> : null}
      {error ? <T v="small" color={t.danger} style={{ marginTop: 10 }}>{error}</T> : null}

      {admin ? (
        <>
          <SectionLabel>Name & description</SectionLabel>
          <Field value={name} onChangeText={(v) => setName(v.slice(0, GROUP_NAME_MAX))} placeholder="Group name" accessibilityLabel="Group name" />
          <Field value={desc} onChangeText={(v) => setDesc(v.slice(0, GROUP_DESC_MAX))} placeholder="Description" accessibilityLabel="Group description" multiline style={{ marginTop: 8 }} />
          <Button label="Save for everyone" size="s" disabled={busy || !name.trim() || (name === chat.name && desc === (chat.description ?? ''))} style={{ marginTop: 8 }}
            onPress={() => run(() => groups.setMeta(gid, { name: name.trim(), ...(desc.trim() ? { desc: desc.trim() } : {}) }))} />
          <T v="small" muted style={{ marginTop: 6 }}>Sent end to end inside the group. SKY’s server never sees it.</T>
        </>
      ) : null}

      <SectionLabel n={String(members.length).padStart(2, '0')}>Members</SectionLabel>
      {!roster && !error ? <T v="small" muted>Loading…</T> : null}
      {members.map((m) => {
        const me = m.username === s.me.username;
        const pending = m.devices.length > 0 && m.devices.every((d) => !d.in_group);
        return (
          <Row key={m.username} label={me ? 'You' : nameOf(peerId(m.username))}
            detail={`@${m.username}${pending ? ' · joining…' : ''}`}
            right={m.role === 'admin' ? <Tag kind="live" text="Admin" /> : undefined}
            onPress={admin && !me ? () => memberSheet(m.username, m.role) : undefined} />
        );
      })}
      {admin ? <Row label="Invite friends" detail="They can accept or decline" onPress={inviteSheet} /> : null}
      {admin && roster?.invites?.length ? <T v="small" muted style={{ marginTop: 6 }}>Invited: {roster.invites.map((u) => `@${u}`).join(', ')}</T> : null}

      {admin && roster?.requests?.length ? (
        <>
          <SectionLabel n={String(roster.requests.length).padStart(2, '0')}>Asking to join</SectionLabel>
          {roster.requests.map((r) => (
            <View key={r.username} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderColor: t.line }}>
              <T style={{ flex: 1 }}>@{r.username}</T>
              <Button label="Decline" size="s" variant="ghost" disabled={busy} onPress={() => run(() => groups.approve(gid, r.username, false))} />
              <Button label="Approve" size="s" disabled={busy} onPress={() => run(() => groups.approve(gid, r.username, true))} />
            </View>
          ))}
        </>
      ) : null}

      {admin ? (
        <>
          <SectionLabel>Invite link & QR</SectionLabel>
          <Segmented label="Link expires after" options={LINK_TTLS} value={ttl} onChange={setTtl} />
          <View style={{ height: 8 }} />
          <Segmented label="How many people can use it" options={LINK_USES} value={uses} onChange={setUses} />
          <Button label="Make a link" size="s" icon="chevron" disabled={busy} style={{ marginTop: 10 }}
            onPress={() => run(async () => setLink(await groups.createLink(gid, ttl, uses || undefined)))} />
          {link ? (
            <View style={{ alignItems: 'center', marginTop: 14, gap: 8 }}>
              <View style={{ padding: 12, backgroundColor: palette.softWhite, borderRadius: 16 }}><QR value={link.link} size={200} bg={palette.softWhite} /></View>
              <T v="small" muted selectable>{link.link}</T>
              <T v="small" muted>Works until {when(link.expiresAt)}{uses ? `, for ${uses} ${uses === 1 ? 'person' : 'people'}` : ''}.{g.approval ? ' Admins approve each person.' : ''}</T>
              <Button label="Share link" size="s" variant="ghost" onPress={() => Share.share({ message: link.link }).catch(() => {})} />
            </View>
          ) : null}
          <T v="small" muted style={{ marginTop: 8 }}>The group’s name in the link’s preview is encrypted; its key is only in the link. Anyone with the link can ask to join until it expires or you revoke it.</T>
          {(roster?.links ?? []).map((l) => (
            <Row key={l.id} label={`Link until ${when(l.expires_at)}`} detail={`${l.uses}${l.max_uses ? ` of ${l.max_uses}` : ''} used`}
              right={<Press onPress={() => run(async () => { await groups.revokeLink(gid, l.id); if (link?.id === l.id) setLink(null); })} accessibilityLabel="Revoke link" hitSlop={8}><T v="label" color={t.danger}>Revoke</T></Press>} />
          ))}

          <SectionLabel>Group settings</SectionLabel>
          <Row label="Admins approve new members" detail="For people joining by link" right={<Toggle label="Admins approve new members" value={g.approval} onChange={(v) => run(() => groups.settings(gid, { approval: v }))} />} />
          <T v="label" muted style={{ marginTop: 10, marginBottom: 6 }}>Disappearing timer</T>
          <Segmented label="Group timer" options={GROUP_TIMERS} value={g.timerS ?? 86_400} onChange={(v) => run(() => groups.settings(gid, { timerS: v }))} />
        </>
      ) : null}

      <SectionLabel>You</SectionLabel>
      <Row label={chat.muted ? 'Unmute' : 'Mute'} detail={chat.muted ? 'No alerts from this group' : 'Alerts on'} onPress={() => a.patchChat(id, { muted: !chat.muted })} />
      {!g.left ? (
        <>
          <Row label="Report group" detail="Send SKY a report; you choose what to include" onPress={reportSheet} />
          <Row label="Leave group" danger onPress={() => run(async () => { await groups.leave(gid); router.replace('/chats'); })} />
          <Row label="Block group" danger detail="Leave, and never get invites or joins for it again" onPress={() => run(async () => { await groups.leave(gid, true); router.replace('/chats'); })} />
        </>
      ) : (
        <Row label="Delete from this phone" danger onPress={() => { a.leaveChat(id); router.replace('/chats'); }} />
      )}
      <View style={{ height: 24 }} />
      <Press onPress={() => router.back()} accessibilityLabel="Back to chat" style={{ alignItems: 'center' }}><Icon name="chevron" size={20} color={t.textMuted} /></Press>
    </Screen>
  );
}

function ReportForm({ recent, onSend }: { recent: { id: string; text: string }[]; onSend: (reason: string, evidence: string, leave: boolean) => Promise<void> }) {
  const { t } = useTheme();
  const [reason, setReason] = useState('spam');
  const [picked, setPicked] = useState<string[]>([]);
  const [leave, setLeave] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <View style={{ gap: 8 }}>
      <Segmented label="Reason" options={REASONS.slice(0, 3)} value={REASONS.slice(0, 3).some((r) => r.value === reason) ? reason : ''} onChange={setReason} />
      <Segmented label="Reason" options={REASONS.slice(3)} value={REASONS.slice(3).some((r) => r.value === reason) ? reason : ''} onChange={setReason} />
      <T v="small" muted>SKY can’t read this group. Pick messages to include if you want us to see them; nothing else is sent.</T>
      {recent.map((m) => {
        const on = picked.includes(m.id);
        return (
          <Press key={m.id} onPress={() => setPicked(on ? picked.filter((x) => x !== m.id) : [...picked, m.id])} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={m.text}
            style={{ flexDirection: 'row', gap: 10, alignItems: 'center', paddingVertical: 6 }}>
            <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: on ? t.accent : t.line, backgroundColor: on ? t.accent : 'transparent' }} />
            <T v="small" style={{ flex: 1 }} numberOfLines={2}>{m.text}</T>
          </Press>
        );
      })}
      <Row label="Also leave and block the group" right={<Toggle label="Also leave and block the group" value={leave} onChange={setLeave} />} />
      {error ? <T v="small" color={t.danger}>{error}</T> : null}
      <Button label={busy ? 'Sending…' : 'Send report'} full disabled={busy} onPress={async () => {
        setBusy(true);
        setError(null);
        try {
          await onSend(reason, recent.filter((m) => picked.includes(m.id)).map((m) => m.text).join('\n').slice(0, 12_000), leave);
        } catch (e) {
          setError(describeError(e));
          setBusy(false);
        }
      }} />
    </View>
  );
}
