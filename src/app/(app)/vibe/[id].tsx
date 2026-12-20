import React, { useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActions, useAppState, useContactName } from '@/state/store';
import { VIBE_PATTERNS, buildCustomPattern, canSendVibe, type VibePatternId } from '@/features/vibe/patterns';
import { previewPattern } from '@/features/vibe/preview';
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
  const { id } = useLocalSearchParams<{ id: string }>();
  const state = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const insets = useSafeAreaInsets();
  const now = useNow(1000);
  const chat = state.chats[id];
  const contact = chat ? state.contacts[chat.members[0]!] : undefined;
  const [pattern, setPattern] = useState<VibePatternId>('heartbeat');
  const [custom, setCustom] = useState<number[]>([]);
  const [sentNote, setSentNote] = useState(false);
  const pressStart = useRef(0);
  const lastRelease = useRef(0);
  const pulses = useRef<{ gap: number; buzz: number }[]>([]);

  if (!chat || !contact) return null;

  const timings = pattern === 'custom' ? custom : VIBE_PATTERNS.find((p) => p.id === pattern)!.timings;
  const check = canSendVibe({
    senderEnabledForRecipient: contact.vibe.enabledByMe, recipientEnabledForSender: contact.vibe.enabledByThem,
    recipientAudience: contact.vibe.theirAudience, areFriends: contact.relationship === 'friend',
    blocked: state.blocked.some((b) => b.id === contact.id), recipientMutedSender: contact.vibe.mutedByThem,
    lastSentAt: state.lastVibeAt[contact.id] ?? null, now,
  });
  const canSend = check.ok && timings.length > 0;

  return (
    <View style={{ flex: 1, backgroundColor: '#05060A' }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 10, paddingHorizontal: 22, paddingBottom: insets.bottom + 30 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginLeft: -10 }}>
          <IconButton name="close" label="Close" color="#FFF" onPress={() => router.back()} />
          <Tag kind="planned" text="Delivery · Phase 8" />
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: 10 }}>
          <T v="mega" color={palette.lime} style={{ fontSize: 96, lineHeight: 90, letterSpacing: -4 }}>VIBE</T>
          <ContactAvatar avatar={contact.avatar} size={58} bg="#1A1F2B" />
        </View>
        <T color="#FFFFFFB3" style={{ marginTop: 6 }}>A real buzz on {nameOf(contact.id)}’s phone, even when SKY is closed.</T>

        <View style={{ marginTop: 26, height: 110, borderRadius: radius.l, backgroundColor: '#11141C', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#FFFFFF14' }}>
          {timings.length ? <VibeWave timings={timings} color={palette.lime} height={64} bars={30} /> : <T color="#FFFFFF66">Tap a rhythm below</T>}
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 18 }}>
          {VIBE_PATTERNS.map((p) => {
            const on = p.id === pattern;
            return (
              <Press key={p.id} onPress={() => setPattern(p.id)} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${p.label} pattern`}
                style={{ paddingHorizontal: 16, height: 44, justifyContent: 'center', borderRadius: 22, backgroundColor: on ? palette.lime : '#1A1F2B' }}>
                <T v="h3" color={on ? palette.ink : '#FFF'} style={{ fontSize: 16 }}>{p.label}</T>
              </Press>
            );
          })}
        </View>

        {pattern === 'custom' ? (
          <View style={{ marginTop: 16, gap: 10 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Tap pad. Press and hold to record pulses"
              onPressIn={() => { pressStart.current = Date.now(); }}
              onPressOut={() => {
                const t = Date.now();
                const gap = lastRelease.current ? pressStart.current - lastRelease.current : 0;
                lastRelease.current = t;
                pulses.current = [...pulses.current, { gap, buzz: t - pressStart.current }];
                setCustom(buildCustomPattern(pulses.current));
              }}
              style={{ height: 120, borderRadius: radius.l, borderWidth: 2, borderStyle: 'dashed', borderColor: palette.lime, alignItems: 'center', justifyContent: 'center' }}>
              <T v="h3" color={palette.lime}>Tap your rhythm</T>
              <T v="small" color="#FFFFFF80">Up to 8 pulses · 4 seconds max</T>
            </Pressable>
            <Button label="Clear" size="s" variant="ghost" colors={{ bg: '#1A1F2B', fg: '#FFF' }} onPress={() => { pulses.current = []; lastRelease.current = 0; setCustom([]); }} />
            <T v="small" color="#FFFFFF80">Custom rhythms play on Android. iPhones get the standard notification buzz.</T>
          </View>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 10, marginTop: 22 }}>
          <Button label="Preview on my phone" variant="outline" colors={{ bg: 'transparent', fg: '#FFF' }} disabled={!timings.length} onPress={() => previewPattern(timings)} style={{ borderColor: '#FFF', borderWidth: 1.5 }} />
        </View>

        <View style={{ marginTop: 26, padding: 16, borderRadius: 16, backgroundColor: '#11141C', gap: 12 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <T v="bodyStrong" color="#FFF" style={{ flex: 1 }}>Allow Vibes with {nameOf(contact.id)}</T>
            <Toggle label="Allow Vibes with this person" value={contact.vibe.enabledByMe} onChange={(v) => a.patchContact(contact.id, { vibe: { ...contact.vibe, enabledByMe: v } })} />
          </View>
          <T v="small" color="#FFFFFF99">Vibes need both of you to opt in. {contact.vibe.enabledByThem ? `${nameOf(contact.id)} has allowed you.` : `${nameOf(contact.id)} hasn't allowed Vibes from you.`}</T>
          {!check.ok ? <T v="small" color={palette.pink}>{check.reason}{check.retryInMs ? ` ${Math.ceil(check.retryInMs / 1000)}s` : ''}</T> : null}
        </View>

        <Button label={sentNote ? 'Added to chat' : 'Send VIBE'} icon="vibe" full disabled={!canSend} style={{ marginTop: 22 }}
          colors={{ bg: palette.lime, fg: palette.ink }}
          onPress={() => { a.recordVibe(id, contact.id, pattern); setSentNote(true); setTimeout(() => router.back(), 600); }} />

        <View style={{ marginTop: 18, gap: 6 }}>
          <T v="small" color="#FFFFFF80">PROTOTYPE: nothing is delivered yet. The bubble in your chat will say “Not sent”. In Phase 8 Vibes go out as real push notifications (FCM on Android, APNs on iPhone). The status then shows “Sent” and “Delivered to device”, never “vibrated”, because SKY can’t know that.</T>
          <T v="small" color="#FFFFFF80">Vibes never bypass Do Not Disturb or silent mode. Blocked people can never send them. A 30-second cooldown and server-side flood limits apply.{Platform.OS === 'ios' ? ' Custom patterns are Android-only.' : ''}</T>
        </View>
      </ScrollView>
    </View>
  );
}
