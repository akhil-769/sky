import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { PinPad } from '@/ui/components/PinPad';
import { Press } from '@/ui/components/Press';
import { ContactAvatar } from '@/ui/components/People';
import { Tag } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useActions, useAppState, useContactName } from '@/state/store';

export default function Locked() {
  const { t } = useTheme();
  const state = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const locked = Object.values(state.chats).filter((c) => c.locked);

  if (!state.unlocked.lockedChats) {
    return (
      <Screen>
        <TopBar kicker="Locked chats" />
        <T v="h1" align="center" style={{ marginTop: 10 }}>Enter PIN</T>
        <View style={{ alignSelf: 'center', marginVertical: 14 }}><Tag kind="prototype" text="Prototype · any 4 digits" /></View>
        <PinPad onComplete={() => a.setUnlocked('lockedChats', true)} />
        <T v="small" muted align="center" style={{ marginTop: 24 }}>Phase 7: biometrics or your app PIN, with keys in the Keystore or Secure Enclave. Locked chats are stored encrypted, not just hidden, and wrong guesses lock you out for longer and longer. A decoy PIN opens a harmless decoy inbox instead.</T>
      </Screen>
    );
  }
  return (
    <Screen>
      <TopBar kicker="Locked chats" right={<Button label="Lock" size="s" variant="ghost" icon="lock" onPress={() => { a.setUnlocked('lockedChats', false); router.back(); }} />} />
      <T v="h1">Locked</T>
      <T muted style={{ marginTop: 6 }}>Hidden from your inbox, with no notification previews.</T>
      {locked.length === 0 ? <T v="h3" style={{ marginTop: 30 }}>Nothing locked. Lock a chat from its ••• menu.</T> : locked.map((c) => {
        const contact = state.contacts[c.members[0]!];
        return (
          <Press key={c.id} onPress={() => router.push(`/chat/${c.id}`)} accessibilityLabel={c.name ?? nameOf(c.members[0]!)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line }}>
            {contact ? <ContactAvatar avatar={contact.avatar} picture={contact.picture} size={48} /> : null}
            <T v="h3" style={{ flex: 1 }}>{c.kind === 'group' ? c.name : nameOf(c.members[0]!)}</T>
          </Press>
        );
      })}
    </Screen>
  );
}
