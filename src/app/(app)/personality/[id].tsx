import React, { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActions, useAppState, useContactName } from '@/state/store';
import { useMessenger } from '@/features/messaging/MessengerProvider';
import type { Chat } from '@/features/messaging/types';
import { MessageBubble, type BubbleCtx } from '@/features/messaging/components/MessageBubble';
import { DEFAULT_TTL_MS } from '@/features/messaging/expiry';
import { Backdrop } from '@/ui/components/Backdrop';
import { Button, IconButton } from '@/ui/components/Button';
import { Segmented, SectionLabel } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { BUBBLE_COLOURS, CHAT_FONTS, CHAT_TEXT_SIZES, PERSONALITIES, WALLPAPERS, personalityById, effectiveChatFont, withBubble, type ChatFontId } from '@/ui/theme/themes';
import { radius } from '@/ui/theme/tokens';

/** Live preview on top, controls below. Changes apply only when you press Save. */
export default function PersonalityEditor() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { chats, contacts } = useAppState();
  const a = useActions();
  const msgr = useMessenger();
  const nameOf = useContactName();
  const { t, textScale, cursive } = useTheme();
  const insets = useSafeAreaInsets();
  const chat = chats[id];
  const [mountedNow] = useState(() => Date.now());
  const [draft, setDraft] = useState<Pick<Chat, 'personality' | 'font' | 'textSize' | 'effect' | 'wallpaper' | 'mineColor'>>(
    chat ? { personality: chat.personality, font: chat.font, textSize: chat.textSize, effect: chat.effect, wallpaper: chat.wallpaper, mineColor: chat.mineColor } : { personality: 'midnight', font: 'inter', textSize: 1, effect: 'pop', wallpaper: 'default' });
  if (!chat) return null;
  const p = withBubble(personalityById(draft.personality), draft.mineColor);
  const shownFont = effectiveChatFont(draft.font, cursive);
  const other = chat.members[0]!;
  const now = mountedNow;
  const sample = [
    { id: 'p1', chatId: id, from: other, sentAt: now - 60_000, ttlMs: DEFAULT_TTL_MS, kind: 'text' as const, text: 'is this the new look??', reactions: { '🔥': ['me' as const] } },
    { id: 'p2', chatId: id, from: 'me', sentAt: now - 30_000, ttlMs: DEFAULT_TTL_MS, kind: 'text' as const, text: `it’s giving ${p.name.toLowerCase()}` },
  ];
  const ctx: BubbleCtx = {
    p, fontFamily: CHAT_FONTS[shownFont].regular, fontSize: Math.round(CHAT_TEXT_SIZES[draft.textSize] * textScale * CHAT_FONTS[shownFont].scale),
    lineHeightFactor: CHAT_FONTS[shownFont].style === 'script' ? 1.5 : 1.38, now, isGroup: false,
    nameOf, nameColor: () => p.accent, avatarOf: (c) => contacts[c]?.avatar, findMessage: () => undefined,
    onLongPress: () => {}, onDoubleTap: () => {}, onVote: () => {}, onShowVotes: () => {}, onShowReactions: () => {}, onReact: () => {}, onReplayVibe: () => {},
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ height: 300, overflow: 'hidden', borderBottomLeftRadius: radius.l, borderBottomRightRadius: radius.l }}>
        <Backdrop p={p} wallpaper={draft.wallpaper} />
        <View style={{ paddingTop: insets.top + 6, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center' }}>
          <IconButton name="back" label="Back" color={p.dark ? '#FFF' : '#0B0D17'} onPress={() => router.back()} />
          <T v="label" color={p.meta}>Personality · {chat.kind === 'group' ? chat.name : nameOf(other)}</T>
        </View>
        <View style={{ flex: 1, justifyContent: 'flex-end', paddingBottom: 16 }}>
          {sample.map((m, i) => <MessageBubble key={m.id} m={m} ctx={ctx} firstInRun={i === 0 || true} />)}
        </View>
      </View>
      <ScrollView contentContainerStyle={{ padding: 24, paddingBottom: insets.bottom + 40 }}>
        <T v="h1" style={{ fontSize: 50, lineHeight: 50 }}>{p.name}.</T>
        <SectionLabel n="01">Personality</SectionLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
          {PERSONALITIES.map((x) => {
            const on = x.id === draft.personality;
            return (
              <Press key={x.id} onPress={() => setDraft({ ...draft, personality: x.id })} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={x.name}
                style={{ width: '30%', flexGrow: 1, height: 96, borderRadius: 18, backgroundColor: x.bg, padding: 10, justifyContent: 'space-between', borderWidth: 3, borderColor: on ? t.accent : t.line }}>
                <View style={{ flexDirection: 'row', gap: 4 }}>
                  <View style={{ width: 22, height: 14, borderRadius: 6, backgroundColor: x.theirs }} />
                  <View style={{ width: 30, height: 14, borderRadius: 6, backgroundColor: x.mine }} />
                </View>
                <T v="mono" color={x.dark ? '#FFF' : '#111'}>{x.name}</T>
              </Press>
            );
          })}
        </View>
        <SectionLabel n="02">Your bubble colour</SectionLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
          {[undefined, ...BUBBLE_COLOURS].map((c) => {
            const on = draft.mineColor === c;
            const shown = c ?? personalityById(draft.personality).mine;
            return (
              <Press key={c ?? 'default'} onPress={() => setDraft({ ...draft, mineColor: c })} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={c ? `Bubble colour ${c}` : 'Personality default bubble colour'}
                style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: shown, borderWidth: on ? 3 : 1, borderColor: on ? t.accent : t.line, alignItems: 'center', justifyContent: 'center' }}>
                {c === undefined ? <T v="label" color={withBubble(p, shown).onMine}>auto</T> : null}
              </Press>
            );
          })}
        </View>
        <T v="small" muted style={{ marginTop: 6 }}>Text on your bubbles switches between white and ink to stay readable.</T>
        <SectionLabel n="03">Background symbols</SectionLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          {[{ id: 'default' as const, label: `${personalityById(draft.personality).name} default` }, ...WALLPAPERS].map((w) => {
            const on = w.id === draft.wallpaper;
            return (
              <Press key={w.id} onPress={() => setDraft({ ...draft, wallpaper: w.id })} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${w.label} background`}
                style={{ width: '30%', flexGrow: 1, height: 82, borderRadius: 16, overflow: 'hidden', borderWidth: 3, borderColor: on ? t.accent : t.line, justifyContent: 'flex-end' }}>
                <Backdrop p={{ ...p, patternColor: p.dark ? p.meta + '66' : p.meta + '55' }} wallpaper={w.id} />
                <View style={{ backgroundColor: p.dark ? '#000000AA' : '#FFFFFFCC', paddingHorizontal: 8, paddingVertical: 4 }}>
                  <T v="mono" color={p.dark ? '#FFF' : '#111'} numberOfLines={1} style={{ fontSize: 11.5 }}>{w.label}</T>
                </View>
              </Press>
            );
          })}
        </View>
        <SectionLabel n="04">Font</SectionLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          {(Object.keys(CHAT_FONTS) as ChatFontId[]).map((k) => {
            const f = CHAT_FONTS[effectiveChatFont(k, cursive)];
            const on = k === draft.font;
            return (
              <Press key={k} onPress={() => setDraft({ ...draft, font: k })} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${f.label} font`}
                style={{ width: '47%', flexGrow: 1, height: 76, borderRadius: 16, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: on ? t.text : t.surfaceAlt }}>
                <Text style={{ fontFamily: f.regular, fontSize: 22 * f.scale, lineHeight: 30 * f.scale, color: on ? t.bg : t.text }} numberOfLines={1}>hey you ✦</Text>
                <T v="label" color={on ? t.bg : t.textMuted}>{k === 'inter' ? (cursive ? 'Default (Caveat)' : 'Default (Inter)') : f.label}</T>
              </Press>
            );
          })}
        </View>
        <SectionLabel n="05">Text size</SectionLabel>
        <View style={{ marginTop: 8 }}><Segmented label="Text size" value={draft.textSize} onChange={(textSize) => setDraft({ ...draft, textSize })} options={[{ value: 0, label: 'S' }, { value: 1, label: 'M' }, { value: 2, label: 'L' }, { value: 3, label: 'XL' }]} /></View>
        <SectionLabel n="06">Message animation</SectionLabel>
        <View style={{ marginTop: 8 }}><Segmented label="Message animation" value={draft.effect} onChange={(effect) => setDraft({ ...draft, effect })} options={[{ value: 'none', label: 'None' }, { value: 'pop', label: 'Pop' }, { value: 'bounce', label: 'Bounce' }]} /></View>
        <T v="small" muted style={{ marginTop: 10 }}>Animations switch off automatically when Reduce Motion is on. Only you see this personality; it doesn’t change the chat for anyone else. In real chats it is synced to your other devices, end to end.</T>
        <Button label="Save personality" full icon="check" style={{ marginTop: 28 }} onPress={() => { if (chat.peer) msgr.savePrefs(id, { style: draft }); else a.patchChat(id, draft); router.back(); }} />
      </ScrollView>
    </View>
  );
}
