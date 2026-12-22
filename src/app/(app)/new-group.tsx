import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Row, SectionLabel, Segmented, Tag, Toggle } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { Icon } from '@/ui/components/Icon';
import { ContactAvatar } from '@/ui/components/People';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { groupChatId, useActions, useAppState, useContactName } from '@/state/store';
import { useSession } from '@/features/identity/session';
import { useGroups } from '@/features/groups/GroupProvider';
import { GROUP_DESC_MAX, GROUP_NAME_MAX } from '@/features/messaging/protocol';
import { describeError } from '@/net/api';

/** Group timers: 24 hours by default (spec §7). */
export const GROUP_TIMERS: { value: number; label: string }[] = [
  { value: 3600, label: '1 h' },
  { value: 86_400, label: '24 h' },
  { value: 7 * 86_400, label: '7 days' },
];

export default function NewGroup() {
  const { t } = useTheme();
  const s = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const session = useSession();
  const groups = useGroups();
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [timer, setTimer] = useState(86_400);
  const [approval, setApproval] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Real groups need the installed app and a real account; otherwise this is the demo.
  const real = groups.available && session.status === 'signedIn' && s.lock.mode !== 'decoy';
  const friends = Object.values(s.contacts).filter((c) => c.relationship === 'friend' && (!real || c.id.startsWith('u_')));

  const create = async () => {
    const n = name.trim();
    if (!real) {
      const id = a.createGroup(n, picked);
      router.replace(`/chat/${id}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const usernames = picked.map((id) => s.contacts[id]?.username).filter((u): u is string => !!u);
      const gid = await groups.create({ name: n, ...(desc.trim() ? { desc: desc.trim() } : {}) }, { timerS: timer, approval }, usernames);
      router.replace(`/chat/${groupChatId(gid)}`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar kicker="New group" />
      <Field big value={name} onChangeText={(v) => setName(v.slice(0, GROUP_NAME_MAX))} placeholder="Name it" accessibilityLabel="Group name" />
      {real ? <Field value={desc} onChangeText={(v) => setDesc(v.slice(0, GROUP_DESC_MAX))} placeholder="What’s it for? (optional)" accessibilityLabel="Group description" multiline style={{ marginTop: 10 }} /> : null}
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 14, flexWrap: 'wrap' }}>
        {real ? <Tag kind="live" text="MLS · end-to-end" /> : <Tag kind="prototype" text="Demo group: nothing is sent" />}
      </View>
      {real ? (
        <>
          <SectionLabel>Disappearing timer</SectionLabel>
          <Segmented label="Group timer" options={GROUP_TIMERS} value={timer} onChange={setTimer} />
          <Row label="Admins approve new members" detail="People joining by link wait until an admin says yes" right={<Toggle label="Admins approve new members" value={approval} onChange={setApproval} />} />
        </>
      ) : null}
      <SectionLabel n={String(picked.length).padStart(2, '0')}>Invite friends</SectionLabel>
      {friends.length === 0 ? <T v="small" muted>No friends to invite yet. You can share an invite link once the group exists.</T> : null}
      {friends.map((c) => {
        const on = picked.includes(c.id);
        return (
          <Press key={c.id} onPress={() => setPicked(on ? picked.filter((x) => x !== c.id) : [...picked, c.id])} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={nameOf(c.id)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, borderBottomWidth: 1, borderColor: t.line }}>
            <ContactAvatar avatar={c.avatar} picture={c.picture} size={44} />
            <T v="h3" style={{ flex: 1 }}>{nameOf(c.id)}</T>
            <View style={{ width: 28, height: 28, borderRadius: 8, borderWidth: 2, borderColor: on ? t.accent : t.line, backgroundColor: on ? t.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
              {on ? <Icon name="check" size={18} color={t.onAccent} /> : null}
            </View>
          </Press>
        );
      })}
      <T v="small" muted style={{ marginTop: 14 }}>
        {real
          ? 'You’ll be admin. Each person gets an invite they can accept or decline; they join the encryption when they accept. The group’s name and messages are end-to-end encrypted with MLS: SKY’s server can’t read them, and people who leave or are removed can’t read anything new.'
          : 'Demo group on this phone only. Real groups need the SKY app and an account.'}
      </T>
      {error ? <T v="small" color={t.danger} style={{ marginTop: 10 }}>{error}</T> : null}
      <Button label={busy ? 'Creating…' : 'Create group'} full icon="chevron" disabled={busy || !name.trim() || (!real && picked.length === 0)} style={{ marginTop: 24 }} onPress={create} />
    </Screen>
  );
}
