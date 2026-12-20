import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, SectionLabel, Tag } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { Icon } from '@/ui/components/Icon';
import { ContactAvatar } from '@/ui/components/People';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useActions, useAppState, useContactName } from '@/state/store';

export default function NewGroup() {
  const { t } = useTheme();
  const { contacts } = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const friends = Object.values(contacts).filter((c) => c.relationship === 'friend');
  return (
    <Screen>
      <TopBar kicker="New group" />
      <Field big value={name} onChangeText={(v) => setName(v.slice(0, 40))} placeholder="Name it" accessibilityLabel="Group name" />
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 14, flexWrap: 'wrap' }}>
        <Tag kind="live" text="24 h timer" /><Tag kind="planned" text="MLS encryption · Phase 9" />
      </View>
      <SectionLabel n={String(picked.length).padStart(2, '0')}>Add friends</SectionLabel>
      {friends.map((c) => {
        const on = picked.includes(c.id);
        return (
          <Press key={c.id} onPress={() => setPicked(on ? picked.filter((x) => x !== c.id) : [...picked, c.id])} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={nameOf(c.id)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, borderBottomWidth: 1, borderColor: t.line }}>
            <ContactAvatar avatar={c.avatar} size={44} />
            <T v="h3" style={{ flex: 1 }}>{nameOf(c.id)}</T>
            <View style={{ width: 28, height: 28, borderRadius: 8, borderWidth: 2, borderColor: on ? t.accent : t.line, backgroundColor: on ? t.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
              {on ? <Icon name="check" size={18} color={t.onAccent} /> : null}
            </View>
          </Press>
        );
      })}
      <T v="small" muted style={{ marginTop: 14 }}>You’ll be admin. Only friends can be added directly; others get an invite they can decline. Group creation is rate-limited on the server.</T>
      <Button label="Create group" full icon="chevron" disabled={!name.trim() || picked.length === 0} style={{ marginTop: 24 }}
        onPress={() => { const id = a.createGroup(name.trim(), picked); router.replace(`/chat/${id}`); }} />
    </Screen>
  );
}
