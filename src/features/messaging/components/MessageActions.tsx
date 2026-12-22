/**
 * Long-press a message: the chat dims, the message lifts, a reaction bar pops in
 * above it and actions sit below (Instagram-style). Under Reduce Motion everything
 * appears without springing.
 */
import React, { useEffect, useState } from 'react';
import { Modal, Pressable, Text, View, useWindowDimensions } from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, ZoomIn } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QUICK_REACTIONS } from '@/features/messaging/reactions';
import { Icon, type IconName } from '@/ui/components/Icon';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import type { Personality } from '@/ui/theme/themes';

export type MessageAction = { id: string; label: string; icon: IconName; danger?: boolean };

export function MessageActions({ p, anchorY, mine, mineReaction, motion, preview, actions, note, onAction, onReact, onMore, onClose }: {
  p: Personality;
  /** Where the finger was (page Y), so the menu opens next to the message. */
  anchorY: number;
  mine: boolean;
  mineReaction?: string;
  motion: boolean;
  preview: React.ReactNode;
  actions: MessageAction[];
  note?: string;
  onAction: (id: string) => void;
  onReact: (emoji: string) => void;
  onMore: () => void;
  onClose: () => void;
}) {
  const { height: H } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [h, setH] = useState(0);
  useEffect(() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}); }, []);

  const top = h ? Math.max(insets.top + 8, Math.min(anchorY - 90, H - h - insets.bottom - 8)) : 0;
  const pop = (i: number) => (motion ? ZoomIn.delay(30 + i * 35).springify().damping(13).stiffness(260) : FadeIn.duration(1));
  const surface = p.dark ? '#1C1F2B' : '#FFFFFF';
  const ink = p.dark ? '#FFFFFF' : '#0B0D17';

  return (
    <Modal transparent visible animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <Animated.View entering={FadeIn.duration(motion ? 160 : 1)} exiting={FadeOut.duration(120)} style={{ flex: 1 }}>
        <Pressable onPress={onClose} accessibilityLabel="Close message menu" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: p.dark ? '#000000B8' : '#0B0D1780' }} />
        <View onLayout={(e) => setH(e.nativeEvent.layout.height)} pointerEvents="box-none"
          style={{ position: 'absolute', top, left: 0, right: 0, opacity: h ? 1 : 0, alignItems: mine ? 'flex-end' : 'flex-start', paddingHorizontal: 12, gap: 8 }}>
          {/* reaction bar */}
          <Animated.View entering={motion ? ZoomIn.springify().damping(15) : FadeIn.duration(1)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 2, backgroundColor: surface, borderRadius: 32, paddingHorizontal: 6, paddingVertical: 5, shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 10 }}>
            {QUICK_REACTIONS.map((e, i) => (
              <Animated.View key={e} entering={pop(i)}>
                <Press onPress={() => { Haptics.selectionAsync().catch(() => {}); onReact(e); }} scaleTo={1.35}
                  accessibilityLabel={mineReaction === e ? `Remove ${e} reaction` : `React ${e}`} accessibilityState={{ selected: mineReaction === e }}
                  style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: mineReaction === e ? p.accent + '55' : 'transparent' }}>
                  <Text style={{ fontSize: 28 }}>{e}</Text>
                </Press>
              </Animated.View>
            ))}
            <Animated.View entering={pop(QUICK_REACTIONS.length)}>
              <Press onPress={onMore} accessibilityLabel="More reactions"
                style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: p.dark ? '#FFFFFF1A' : '#0B0D1712' }}>
                {mineReaction && !(QUICK_REACTIONS as readonly string[]).includes(mineReaction)
                  ? <Text style={{ fontSize: 22 }}>{mineReaction}</Text>
                  : <Icon name="plus" size={20} color={ink} />}
              </Press>
            </Animated.View>
          </Animated.View>

          {/* the message, lifted */}
          <Animated.View entering={motion ? ZoomIn.duration(180).withInitialValues({ transform: [{ scale: 0.94 }] }) : FadeIn.duration(1)}
            pointerEvents="none" style={{ maxHeight: H * 0.38, overflow: 'hidden', alignSelf: 'stretch', marginHorizontal: -12 }}>
            {preview}
          </Animated.View>

          {/* actions */}
          {actions.length ? (
            <Animated.View entering={motion ? FadeInDown.duration(200).delay(60) : FadeIn.duration(1)}
              style={{ minWidth: 220, backgroundColor: surface, borderRadius: 16, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 12, elevation: 8 }}>
              {actions.map((a, i) => (
                <Pressable key={a.id} onPress={() => onAction(a.id)} accessibilityRole="button" accessibilityLabel={a.label}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingHorizontal: 16, height: 48, backgroundColor: pressed ? (p.dark ? '#FFFFFF12' : '#0B0D170D') : 'transparent', borderTopWidth: i ? 1 : 0, borderColor: p.dark ? '#FFFFFF14' : '#0B0D1712' })}>
                  <T v="bodyStrong" color={a.danger ? '#FF5A7A' : ink}>{a.label}</T>
                  <Icon name={a.icon} size={19} color={a.danger ? '#FF5A7A' : ink} />
                </Pressable>
              ))}
            </Animated.View>
          ) : null}
          {note ? <T v="small" color="#FFFFFFB0" style={{ maxWidth: 300, textAlign: mine ? 'right' : 'left' }}>{note}</T> : null}
        </View>
      </Animated.View>
    </Modal>
  );
}
