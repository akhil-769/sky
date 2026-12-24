import React, { useState } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActions, useAppState, useContactName } from '@/state/store';
import { VIBE_PATTERNS, canSendVibe, type VibePatternId } from '@/features/vibe/patterns';
import { previewPattern } from '@/features/vibe/preview';
import { useVibes } from '@/features/vibe/VibeProvider';
import { isVibePattern } from '@/features/push/pushPayload';
import { VibeWave } from '@/features/messaging/components/VibeWave';
import { Button, IconButton } from '@/ui/components/Button';
import { Tag, Toggle } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import { ContactAvatar } from '@/ui/components/People';
import { palette, radius } from '@/ui/theme/tokens';
import { useNow } from '@/ui/hooks';

/** Remote Vibe composer. Visual identity: black, lime, waveform. */
export default function VibeComposer() {
  const { id, pattern: start } = useLocalSearchParams<{ id: string; pattern?: string }>();
  const state = useAppState();
  const a = useActions();
  const vibes = useVibes();
  const nameOf = useContactName();
  const insets = useSafeAreaInsets();
  const now = useNow(1000);
  const chat = state.chats[id];
  const contact = chat ? state.contacts[chat.members[0]!] : undefined;
  const [pattern, setPattern] = useState<VibePatternId>(isVibePattern(start) ? start : 'heartbeat');
  const [busy, setBusy] = useState(false);
  const [plays, setPlays] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [demoSent, setDemoSent] = useState(false);

  if (!chat || !contact) return null;
  const name = nameOf(contact.id);
  const real = !!chat.peer;
  const timings = VIBE_PATTERNS.find((p) => p.id === pattern)!.timings;

  // Real chats: what the server says (it checks again when sending).
  const person = real ? vibes?.people[chat.peer!] : undefined;
  const mineOn = !!vibes && (vibes.policy === 'everyone' || (vibes.policy === 'friends' && !!person?.picked));
  const realReason = !vibes?.ready ? 'Connecting to SKY…'
    : vibes.policy === 'nobody' ? 'You’ve turned VIBEs off. Change it in Settings → Notifications & VIBE.'
    : !mineOn ? `Turn on VIBEs with ${name} first.`
    : !person?.theyAllow ? `VIBEs need both of you. ${name} hasn’t turned them on for you yet.`
    : null;
  const demoCheck = canSendVibe({
    senderEnabledForRecipient: contact.vibe.enabledByMe, recipientEnabledForSender: contact.vibe.enabledByThem,
    recipientAudience: contact.vibe.theirAudience, areFriends: contact.relationship === 'friend',
    blocked: state.blocked.some((b) => b.id === contact.id), recipientMutedSender: contact.vibe.mutedByThem,
    lastSentAt: state.lastVibeAt[contact.id] ?? null, now,
  });
  const reason = real ? realReason : demoCheck.ok ? null : `${demoCheck.reason}${demoCheck.retryInMs ? ` ${Math.ceil(demoCheck.retryInMs / 1000)}s` : ''}`;

  const send = async () => {
    if (!real) { a.recordVibe(id, contact.id, pattern); setDemoSent(true); setTimeout(() => router.back(), 600); return; }
    setBusy(true);
    setError(null);
    setPlays((n) => n + 1);
    try {
      await vibes!.send(id, chat.peer!, pattern);
      router.back();
    } catch {
      setError('Not sent. The chat shows why.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#05060A' }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 10, paddingHorizontal: 22, paddingBottom: insets.bottom + 30 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginLeft: -10 }}>
          <IconButton name="close" label="Close" color="#FFF" onPress={() => router.back()} />
          {real ? null : <Tag kind="prototype" text="Demo chat" />}
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: 10 }}>
          <T v="mega" color={palette.lime} style={{ fontSize: 96, lineHeight: 90, letterSpacing: -4 }}>VIBE</T>
          <ContactAvatar avatar={contact.avatar} size={58} bg="#1A1F2B" />
        </View>
        <T color="#FFFFFFB3" style={{ marginTop: 6 }}>A real buzz on {name}’s phone, even when SKY is closed. Their phone’s Do Not Disturb and silent mode still apply.</T>

        <View style={{ marginTop: 26, height: 110, borderRadius: radius.l, backgroundColor: '#11141C', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#FFFFFF14' }}>
          <VibeWave timings={timings} color={palette.lime} height={76} bars={30} bar={6} play={plays} />
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 18 }} accessibilityRole="radiogroup">
          {VIBE_PATTERNS.map((p) => {
            const on = p.id === pattern;
            return (
              <Press key={p.id} onPress={() => { setPattern(p.id); setPlays((n) => n + 1); }} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${p.label} pattern`}
                style={{ paddingHorizontal: 16, height: 44, justifyContent: 'center', borderRadius: 12, backgroundColor: on ? palette.lime : '#1A1F2B' }}>
                <T v="h3" color={on ? palette.ink : '#FFF'} style={{ fontSize: 16 }}>{p.label}</T>
              </Press>
            );
          })}
        </View>

        <View style={{ flexDirection: 'row', gap: 10, marginTop: 22 }}>
          <Button label="Feel it on my phone" size="m" variant="outline" colors={{ bg: 'transparent', fg: '#FFF' }} onPress={() => { setPlays((n) => n + 1); previewPattern(timings); }} style={{ borderColor: '#FFF', borderWidth: 1.5 }} />
        </View>

        <View style={{ marginTop: 26, padding: 16, borderRadius: 16, backgroundColor: '#11141C', gap: 12 }}>
          {real ? (
            vibes?.policy === 'friends' ? (
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <T v="bodyStrong" color="#FFF" style={{ flex: 1 }}>VIBEs with {name}</T>
                <Toggle label={`VIBEs with ${name}`} value={!!person?.picked} onChange={(v) => { vibes.setPicked(chat.peer!, v).catch(() => setError('Couldn’t change that. Check your connection.')); }} />
              </View>
            ) : (
              <T v="small" color="#FFFFFF99">Your setting: {vibes?.policy === 'everyone' ? 'all your connections may send you VIBEs' : 'VIBEs are off'}. Change it in Settings → Notifications &amp; VIBE.</T>
            )
          ) : (
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <T v="bodyStrong" color="#FFF" style={{ flex: 1 }}>Allow Vibes with {name}</T>
              <Toggle label="Allow Vibes with this person" value={contact.vibe.enabledByMe} onChange={(v) => a.patchContact(contact.id, { vibe: { ...contact.vibe, enabledByMe: v } })} />
            </View>
          )}
          <T v="small" color="#FFFFFF99">VIBEs work only when both of you turn them on for each other.{real && person ? (person.theyAllow ? ` ${name} has.` : ` ${name} hasn’t yet.`) : ''}</T>
          {reason ? <T v="small" color={palette.pink}>{reason}</T> : null}
          {error ? <T v="small" color={palette.pink}>{error}</T> : null}
          {real && vibes && !vibes.push.on ? (
            <Press onPress={() => router.push('/notifications')} accessibilityRole="link" style={{ paddingVertical: 4 }}>
              <T v="small" color={palette.lime}>Notifications are off on this phone, so you won’t feel VIBEs back. Turn them on ›</T>
            </Press>
          ) : null}
        </View>

        <Button label={demoSent ? 'Added to chat' : busy ? 'Sending…' : 'Send VIBE'} icon="vibe" full disabled={!!reason || busy} style={{ marginTop: 22 }}
          colors={{ bg: palette.lime, fg: palette.ink }} onPress={send} />

        <View style={{ marginTop: 18, gap: 6 }}>
          {real ? (
            <T v="small" color="#FFFFFF80">Status is what SKY actually knows: “Sent”, then “Delivered to device” once their phone confirms. Never “vibrated”: their settings decide that. {Platform.OS === 'ios' ? 'iPhones get the standard notification buzz, not the pattern.' : 'On iPhones, VIBEs arrive as the standard notification buzz.'}</T>
          ) : (
            <T v="small" color="#FFFFFF80">DEMO CHAT: nothing is sent. Open a chat with a real connection to send a real VIBE.</T>
          )}
          <T v="small" color="#FFFFFF80">Blocked people can never send VIBEs. Their cooldown and limits are enforced by SKY’s server.</T>
        </View>
      </ScrollView>
    </View>
  );
}
