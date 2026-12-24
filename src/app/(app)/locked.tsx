import React from 'react';
import { useScreenProtection } from '@/features/media/screen';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { EmptyState } from '@/ui/components/EmptyState';
import { Press } from '@/ui/components/Press';
import { ContactAvatar } from '@/ui/components/People';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useAppState, useContactName } from '@/state/store';
import { useLock } from '@/features/lock/LockProvider';
import { UnlockPanel } from '@/features/lock/UnlockPanel';

/**
 * Locked chats: sealed on this phone under a key only the PIN (or biometrics)
 * opens. The entry to this screen is always in the inbox, so its presence never
 * says whether anything is locked.
 */
export default function Locked() {
  useScreenProtection('locked', true);
  const { t } = useTheme();
  const state = useAppState();
  const lock = useLock();
  const nameOf = useContactName();

  if (!lock.hasPin) {
    return (
      <Screen>
        <TopBar kicker="Locked chats" />
        <T v="h1">Lock chats with a PIN</T>
        <T muted style={{ marginTop: 8 }}>Locked chats leave your inbox and are sealed on this phone with a key only your PIN (or biometrics) can open. Not just hidden: encrypted. New messages in them are sealed as they arrive.</T>
        <Button label="Set up a PIN" icon="lock" full style={{ marginTop: 24 }} onPress={() => router.push('/lock-settings')} />
      </Screen>
    );
  }

  if (!state.lock.open) {
    return (
      <Screen>
        <TopBar kicker="Locked chats" />
        <T v="h1" align="center" style={{ marginTop: 10, marginBottom: 18 }}>Enter PIN</T>
        <UnlockPanel muted={t.textMuted} />
      </Screen>
    );
  }

  const locked = Object.values(state.chats).filter((c) => state.lock.lockedIds[c.id] === state.lock.open);
  return (
    <Screen>
      <TopBar kicker="Locked chats" right={<Button label="Lock" size="s" variant="ghost" icon="lock" onPress={() => { lock.close().catch(() => {}); router.back(); }} />} />
      <T v="h1">Locked</T>
      <T muted style={{ marginTop: 6 }}>Sealed on this phone and hidden from your inbox. They lock again when you leave SKY.</T>
      {locked.length === 0 ? <EmptyState scene="locked" title="Nothing locked." body="Lock a chat from its ••• menu and it moves here." /> : locked.map((c) => {
        const contact = state.contacts[c.members[0]!];
        return (
          <Press key={c.id} onPress={() => router.push(`/chat/${c.id}`)} accessibilityLabel={c.name ?? nameOf(c.members[0]!)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14, borderBottomWidth: 1, borderColor: t.line }}>
            {contact ? <ContactAvatar avatar={contact.avatar} picture={contact.picture} size={48} /> : null}
            <View style={{ flex: 1 }}>
              <T v="h3">{c.kind === 'group' ? c.name : nameOf(c.members[0]!)}</T>
              <T v="small" muted>{(state.messages[c.id] ?? []).length} messages</T>
            </View>
          </Press>
        );
      })}
    </Screen>
  );
}
