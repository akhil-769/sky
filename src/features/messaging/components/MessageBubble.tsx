import React, { memo, useEffect, useRef, useState } from 'react';
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { Text, View, type ViewStyle } from 'react-native';
import type { Message } from '@/features/messaging/types';
import { useCountdown } from '@/features/messaging/countdown';
import { expiresAt } from '@/features/messaging/expiry';
import { StickerArt } from '@/features/stickers/stickers';
import { SkySelf } from '@/features/avatar/SkySelf';
import type { AvatarConfig } from '@/features/avatar/config';
import { VIBE_PATTERNS } from '@/features/vibe/patterns';
import { T } from '@/ui/components/T';
import { Press } from '@/ui/components/Press';
import { ExpiryRing } from '@/ui/components/ExpiryRing';
import { out } from '@/ui/motion';
import { contrast, type Personality } from '@/ui/theme/themes';
import { palette } from '@/ui/theme/tokens';
import { VibeWave } from './VibeWave';
import { VoiceBubble } from './VoiceBubble';
import { ImageBubble } from './ImageBubble';
import { GifBubble } from './GifBubble';
import { PollBubble } from './PollBubble';
import { FileBubble } from './FileBubble';
import { VideoBubble } from './VideoBubble';
import { reactionSummary } from '@/features/messaging/reactions';

export type BubbleCtx = {
  p: Personality;
  fontFamily: string;
  fontSize: number;
  lineHeightFactor: number;
  isGroup: boolean;
  nameOf: (id: string) => string;
  nameColor: (id: string) => string;
  avatarOf: (id: string) => AvatarConfig | undefined;
  /** Direct chats: the other person's contact id (for duo stickers I sent). */
  chatPeer?: string;
  /** `y`: where the finger was (page Y), so the menu opens next to the message. */
  onLongPress: (m: Message, y: number) => void;
  /** Double-tap: react with a heart (or take it back). */
  onDoubleTap: (m: Message) => void;
  onVote: (m: Message, optionId: string) => void;
  onShowVotes: (m: Message) => void;
  onShowReactions: (m: Message) => void;
  /** Real chats: open the safety number from a key-change notice. */
  onKeyChange?: () => void;
  onReact: (m: Message, emoji: string) => void;
  onReplayVibe: (pattern: string) => void;
  /** Real chats: answer a VIBE with one (opens the composer on the same pattern). */
  onVibeBack?: (pattern: string) => void;
  /** Real chats: fetch and decrypt a voice note. */
  loadVoice?: (m: Extract<Message, { kind: 'voice' }>) => Promise<{ ext: string; audio: Uint8Array }>;
  /** Real chats: fetch and decrypt a photo (in memory). */
  loadImage?: (m: Extract<Message, { kind: 'image' | 'gif' }>) => Promise<Uint8Array>;
  /** My own SKY Self, for my stickers and duo stickers. */
  myAvatar?: AvatarConfig;
  /** Reduce Motion off: GIFs play. */
  motion?: boolean;
  /** Effects on and Reduce Motion off: stickers wiggle once as they arrive. */
  lively?: boolean;
  /** Real chats: decrypt and show a document. */
  onOpenFile?: (m: Extract<Message, { kind: 'file' }>) => Promise<void>;
  onOpenVideo?: (m: Extract<Message, { kind: 'video' }>) => Promise<void>;
  /** Real chats: retry a message that failed to send. */
  onRetry?: (m: Message) => void;
};

const STATUS_TEXT = { sending: 'sending…', sent: 'sent', delivered: 'delivered', read: 'read', failed: 'not sent · tap to retry' } as const;

type Props = { m: Message; ctx: BubbleCtx; firstInRun: boolean; still?: boolean; /** The message this one answers, while it still exists. */ quoted?: Message };

export const MessageBubble = memo(function MessageBubble(props: Props) {
  return props.m.kind === 'event' ? <EventPill m={props.m} ctx={props.ctx} /> : <Bubble {...props} m={props.m} />;
});

function EventPill({ m, ctx }: { m: Extract<Message, { kind: 'event' }>; ctx: BubbleCtx }) {
  const { p } = ctx;
  const pill = (
    <View style={{ alignSelf: 'center', marginVertical: 10, paddingHorizontal: 12, paddingVertical: 6, borderRadius: m.event === 'keyChange' ? 14 : 999, borderWidth: 1, borderColor: (m.event === 'keyChange' ? p.accent : p.meta) + '66', flexDirection: 'row', gap: 6, alignItems: 'center', maxWidth: '92%' }}>
      {m.event === 'screenshot' || m.event === 'keyChange' ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.accent }} /> : null}
      <T v="label" color={p.meta} style={{ letterSpacing: 0.8, flexShrink: 1 }}>{m.event === 'screenshot' ? m.text.replace(/^chaos/, ctx.nameOf(m.from)) : m.text}</T>
    </View>
  );
  if (m.event === 'keyChange' && ctx.onKeyChange) {
    return <Press onPress={ctx.onKeyChange} accessibilityRole="button" accessibilityHint="Opens the safety number" style={{ alignSelf: 'center' }}>{pill}</Press>;
  }
  return pill;
}

function Bubble({ m, ctx, firstInRun, still, quoted }: Omit<Props, 'm'> & { m: Exclude<Message, { kind: 'event' }> }) {
  const { p } = ctx;
  const mine = m.from === 'me';
  const lastTap = useRef(0);
  const [heart, setHeart] = useState(0);
  const { label: left, fraction, ending } = useCountdown(m);
  // Stickers wobble and VIBEs play once, only if they've just arrived.
  const [fresh] = useState(() => !still && !!ctx.lively && Date.now() - m.sentAt < 4000);
  const [plays, setPlays] = useState(fresh ? 1 : 0);

  const align = mine ? 'flex-end' : 'flex-start';
  const radius = { borderRadius: p.round, [mine ? 'borderBottomRightRadius' : 'borderBottomLeftRadius']: p.tail };
  const ink = mine ? p.onMine : p.onTheirs;
  const text = { fontFamily: ctx.fontFamily, fontSize: ctx.fontSize, lineHeight: Math.round(ctx.fontSize * ctx.lineHeightFactor), color: ink };

  let body: React.ReactNode;
  switch (m.kind) {
    case 'text':
      body = (
        <View style={[{ backgroundColor: mine ? p.mine : p.theirs, paddingHorizontal: 15, paddingVertical: 10, maxWidth: '100%' }, radius]}>
          {quoted ? (
            <View style={{ borderLeftWidth: 3, borderColor: mine ? p.onMine + '88' : p.accent, paddingLeft: 8, marginBottom: 6, opacity: 0.85 }}>
              <T v="label" color={ink} style={{ letterSpacing: 0.6 }}>{quoted.from === 'me' ? 'You' : ctx.nameOf(quoted.from)}</T>
              <T v="small" color={ink} numberOfLines={2}>{quoted.kind === 'text' ? quoted.text : quoted.kind}</T>
            </View>
          ) : m.replyTo ? <T v="small" color={ink} style={{ opacity: 0.6, marginBottom: 4 }}>↳ replied to an expired message</T> : null}
          <T style={text}>{m.text}</T>
        </View>
      );
      break;
    case 'sticker':
      body = <Wiggle on={fresh}><StickerArt id={m.stickerId} size={150} /></Wiggle>;
      break;
    case 'duo': {
      const sender = mine ? ctx.myAvatar : ctx.avatarOf(m.from);
      const other = mine ? ctx.avatarOf(ctx.chatPeer ?? '') : ctx.myAvatar;
      body = (
        <Wiggle on={fresh}>
          <View style={{ alignItems: 'center' }} accessible accessibilityLabel={`Duo sticker: ${m.caption}`}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
              {sender ? <View style={{ transform: [{ rotate: '-6deg' }], marginRight: -26 }}><SkySelf config={sender} size={112} expressionOverride={m.mine as AvatarConfig['expression']} framing="head" shadow="rgba(0,0,0,0.35)" /></View> : null}
              {other ? <View style={{ transform: [{ rotate: '6deg' }, { scaleX: -1 }] }}><SkySelf config={other} size={112} expressionOverride={m.yours as AvatarConfig['expression']} framing="head" shadow="rgba(0,0,0,0.35)" /></View> : null}
            </View>
            <View style={{ backgroundColor: p.accent, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 8, marginTop: -14, transform: [{ rotate: '3deg' }], borderWidth: 2.5, borderColor: '#0B0D17' }}>
              <T v="h3" color={p.onAccent} style={{ fontSize: 17 }}>{m.caption}</T>
            </View>
          </View>
        </Wiggle>
      );
      break;
    }
    case 'avatarSticker': {
      const a = mine ? ctx.myAvatar : ctx.avatarOf(m.from);
      body = (
        <View style={{ alignItems: 'center' }}>
          {a ? <SkySelf config={a} size={130} expressionOverride={m.expression as AvatarConfig['expression']} framing="head" shadow="rgba(0,0,0,0.35)" /> : null}
          <View style={{ backgroundColor: p.accent, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 8, marginTop: -14, transform: [{ rotate: '-4deg' }], borderWidth: 2.5, borderColor: '#0B0D17' }}>
            <T v="h3" color={p.onAccent} style={{ fontSize: 17 }}>{m.caption}</T>
          </View>
        </View>
      );
      break;
    }
    case 'file':
      body = <FileBubble m={m} p={p} mine={mine} radius={radius} onOpen={ctx.onOpenFile} />;
      break;
    case 'video':
      body = <VideoBubble m={m} p={p} mine={mine} radius={radius} onOpen={ctx.onOpenVideo} />;
      break;
    case 'poll':
      body = <PollBubble m={m} p={p} mine={mine} radius={radius} motion={!!ctx.motion} onVote={(o) => ctx.onVote(m, o)} onShowVotes={() => ctx.onShowVotes(m)} />;
      break;
    case 'vibe': {
      const pat = VIBE_PATTERNS.find((v) => v.id === m.pattern);
      const glow = contrast(p.accent, palette.ink) >= 4.5 ? p.accent : palette.lime;
      body = (
        <View style={[{ backgroundColor: '#0B0D17', padding: 14, width: 236, gap: 10, borderWidth: 2, borderColor: glow }, radius]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <T v="h3" color={glow} style={{ letterSpacing: 2 }}>VIBE</T>
            <T v="label" color="#FFFFFF99">{pat?.label ?? 'VIBE'}</T>
          </View>
          <VibeWave timings={pat?.timings.length ? pat.timings : [0, 120, 120, 200]} color={glow} play={plays} />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <T v="small" color={m.vibeStatus === 'failed' ? '#FF8FA3' : '#FFFFFFAA'} style={{ flex: 1 }} accessibilityLiveRegion="polite">{vibeStatusText(m)}</T>
            <T v="label" color={glow} accessibilityRole="button" accessibilityLabel="Replay this VIBE on my phone" onPress={() => { setPlays((n) => n + 1); ctx.onReplayVibe(m.pattern); }} style={{ padding: 4 }}>Replay</T>
            {m.vibeStatus === 'received' && ctx.onVibeBack ? (
              <T v="label" color={glow} accessibilityRole="button" accessibilityLabel="Send a VIBE back" onPress={() => ctx.onVibeBack?.(m.pattern)} style={{ padding: 4 }}>VIBE back</T>
            ) : null}
          </View>
        </View>
      );
      break;
    }
    case 'voice':
      body = ctx.loadVoice
        ? <VoiceBubble m={m} mine={mine} bg={mine ? p.mine : p.theirs} ink={ink} accent={p.accent} load={ctx.loadVoice} />
        : <T v="small" color={p.meta}>Voice note</T>;
      break;
    case 'gif':
      body = ctx.loadImage
        ? <GifBubble m={m} bg={mine ? p.mine : p.theirs} ink={ink} load={ctx.loadImage} animate={ctx.motion !== false} />
        : <T v="small" color={p.meta}>GIF</T>;
      break;
    case 'image':
      body = ctx.loadImage
        ? <ImageBubble m={m} mine={mine} bg={mine ? p.mine : p.theirs} ink={ink} accent={p.accent} load={ctx.loadImage} />
        : <T v="small" color={p.meta}>Photo</T>;
      break;
  }

  const reactions = reactionSummary(m.reactions);
  const reactors = reactions.reduce((n, r) => n + r.who.length, 0);
  // Instagram-style: double-tap a message to heart it. Single taps do nothing here,
  // so nothing waits; photos, GIFs, polls and voice notes keep their own taps.
  const onTap = () => {
    const t = Date.now();
    if (t - lastTap.current < 300) {
      lastTap.current = 0;
      ctx.onDoubleTap(m);
      if (ctx.lively) setHeart((n) => n + 1);
    } else lastTap.current = t;
  };
  const ringColor = ending ? (p.dark ? palette.pink : '#B81F60') : p.meta;

  return (
    <Fading endsAt={expiresAt(m)} motion={!still && !!ctx.motion} style={{ alignItems: align, marginTop: firstInRun ? 12 : 3, paddingHorizontal: 14 }}>
      {ctx.isGroup && !mine && firstInRun ? <T v="label" color={ctx.nameColor(m.from)} style={{ marginBottom: 4, marginLeft: 6, letterSpacing: 0.6 }}>{ctx.nameOf(m.from)}</T> : null}
      <Press onPress={still ? undefined : onTap} onLongPress={still ? undefined : (e) => ctx.onLongPress(m, e.nativeEvent.pageY)} delayLongPress={280} scaleTo={0.965} style={{ maxWidth: '82%', transformOrigin: mine ? 'right' : 'left' }}
        accessibilityHint="Double-tap to react with a heart. Long press for reactions and options."
        accessibilityActions={[{ name: 'longpress', label: 'Reactions and options' }, { name: 'magicTap', label: 'Heart' }]}
        onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'longpress') ctx.onLongPress(m, 300); else ctx.onDoubleTap(m); }}
        accessibilityRole={m.kind === 'poll' || m.kind === 'vibe' || m.kind === 'voice' || m.kind === 'image' || m.kind === 'gif' || m.kind === 'file' || m.kind === 'video' ? 'none' : 'button'}
        accessibilityLabel={`${mine ? 'You' : ctx.nameOf(m.from)}: ${m.kind === 'text' ? m.text : m.kind}. ${left} left. Long press for options.`}>
        {body}
        {heart ? <HeartPop key={heart} /> : null}
      </Press>
      {reactions.length ? (
        <Press onPress={still ? undefined : () => ctx.onShowReactions(m)} scaleTo={0.92}
          accessibilityLabel={`Reactions: ${reactions.map((r) => `${r.emoji} ${r.who.length}`).join(', ')}. Show who reacted`}
          style={{ flexDirection: 'row', gap: 2, alignItems: 'center', marginTop: -8, [mine ? 'marginRight' : 'marginLeft']: 10, backgroundColor: p.dark ? '#14161F' : '#FFFFFF', borderRadius: 999, paddingHorizontal: 6, paddingVertical: 2, borderWidth: 2, borderColor: p.bg, shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 3, elevation: 2 }}>
          {reactions.slice(0, 3).map((r) => <Text key={r.emoji} style={{ fontSize: 14 }}>{r.emoji}</Text>)}
          {reactors > 1 ? <T v="label" color={p.dark ? '#FFFFFFCC' : '#0B0D17AA'} style={{ letterSpacing: 0, marginLeft: 2 }}>{reactors}</T> : null}
        </Press>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, marginHorizontal: 6 }}>
        <ExpiryRing fraction={fraction} endsAt={expiresAt(m)} ttlMs={m.ttlMs} size={13} color={ringColor} track={p.meta + '40'} />
        <T v="mono" color={ringColor} style={{ fontSize: 11 }}>{left}{m.editedAt ? ' · edited' : ''}</T>
        {mine && m.status ? (
          <T v="mono" color={m.status === 'failed' ? p.accentText : p.meta} style={{ fontSize: 11 }}
            onPress={m.status === 'failed' && ctx.onRetry ? () => ctx.onRetry!(m) : undefined}
            accessibilityRole={m.status === 'failed' ? 'button' : 'text'}>· {m.readBy?.length && m.status !== 'failed' ? `read by ${m.readBy.length}` : STATUS_TEXT[m.status]}</T>
        ) : null}
      </View>
    </Fading>
  );
}

const FADE_MS = 320;

/** In its last moment a message lifts off and fades, so it's already gone when its time is up. */
function Fading({ endsAt, motion, style, children }: { endsAt: number; motion: boolean; style: ViewStyle; children: React.ReactNode }) {
  const gone = useSharedValue(0);
  useEffect(() => {
    if (!motion) return;
    const wait = endsAt - FADE_MS - Date.now();
    if (wait <= 0 || wait > 86_400_000) return;
    const id = setTimeout(() => gone.set(withTiming(1, { duration: FADE_MS, easing: out })), wait);
    return () => clearTimeout(id);
  }, [endsAt, motion, gone]);
  const st = useAnimatedStyle(() => ({ opacity: 1 - gone.get(), transform: [{ translateY: -14 * gone.get() }] }));
  return <Animated.View style={[style, st]}>{children}</Animated.View>;
}

/** The heart that pops over a message when you double-tap it. */
function HeartPop() {
  const s = useSharedValue(0);
  const o = useSharedValue(1);
  useEffect(() => {
    s.value = withSequence(withSpring(1.25, { damping: 7, stiffness: 320 }), withTiming(1, { duration: 120 }));
    o.value = withDelay(520, withTiming(0, { duration: 260 }));
  }, [s, o]);
  const style = useAnimatedStyle(() => ({ opacity: o.value, transform: [{ scale: s.value }] }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' }, style]}>
      <Text style={{ fontSize: 54, textShadowColor: 'rgba(0,0,0,0.35)', textShadowRadius: 8 }}>❤️</Text>
    </Animated.View>
  );
}

/** One small wobble as a sticker arrives; nothing afterwards. */
function Wiggle({ on, children }: { on: boolean; children: React.ReactNode }) {
  const r = useSharedValue(0);
  useEffect(() => {
    if (!on) return;
    r.value = withSequence(withTiming(-8, { duration: 90 }), withRepeat(withTiming(8, { duration: 140 }), 3, true), withTiming(0, { duration: 90 }));
  }, [on, r]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${r.value}deg` }] }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

/** Only what SKY knows. Never "vibrated": their phone's settings decide that. */
function vibeStatusText(m: Extract<Message, { kind: 'vibe' }>): string {
  switch (m.vibeStatus) {
    case 'prototype-not-sent': return 'Not sent · demo chat';
    case 'sending': return 'Sending…';
    case 'sent': return 'Sent';
    case 'delivered': return 'Delivered to device';
    case 'failed': return m.note ?? 'Not sent';
    case 'received': return 'Sent to you';
  }
}
