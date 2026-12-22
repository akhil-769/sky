import React, { useEffect } from 'react';
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import { View } from 'react-native';
import type { Message } from '@/features/messaging/types';
import { remainingFraction, remainingMs } from '@/features/messaging/expiry';
import { StickerArt } from '@/features/stickers/stickers';
import { SkySelf } from '@/features/avatar/SkySelf';
import type { AvatarConfig } from '@/features/avatar/config';
import { VIBE_PATTERNS } from '@/features/vibe/patterns';
import { formatDuration } from '@/lib/time';
import { T } from '@/ui/components/T';
import { Press } from '@/ui/components/Press';
import { ExpiryRing } from '@/ui/components/ExpiryRing';
import type { Personality } from '@/ui/theme/themes';
import { VibeWave } from './VibeWave';
import { VoiceBubble } from './VoiceBubble';
import { ImageBubble } from './ImageBubble';
import { GifBubble } from './GifBubble';

export type BubbleCtx = {
  p: Personality;
  fontFamily: string;
  fontSize: number;
  lineHeightFactor: number;
  now: number;
  isGroup: boolean;
  nameOf: (id: string) => string;
  nameColor: (id: string) => string;
  avatarOf: (id: string) => AvatarConfig | undefined;
  /** Direct chats: the other person's contact id (for duo stickers I sent). */
  chatPeer?: string;
  findMessage: (id: string) => Message | undefined;
  onLongPress: (m: Message) => void;
  onVote: (m: Message, optionId: string) => void;
  /** Real chats: open the safety number from a key-change notice. */
  onKeyChange?: () => void;
  onReact: (m: Message, emoji: string) => void;
  onReplayVibe: (pattern: string) => void;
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
  /** Real chats: retry a message that failed to send. */
  onRetry?: (m: Message) => void;
};

const STATUS_TEXT = { sending: 'sending…', sent: 'sent', delivered: 'delivered', read: 'read', failed: 'not sent · tap to retry' } as const;

export function MessageBubble({ m, ctx, firstInRun }: { m: Message; ctx: BubbleCtx; firstInRun: boolean }) {
  const { p } = ctx;
  const mine = m.from === 'me';

  if (m.kind === 'event') {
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

  const align = mine ? 'flex-end' : 'flex-start';
  const radius = { borderRadius: p.round, [mine ? 'borderBottomRightRadius' : 'borderBottomLeftRadius']: p.tail };
  const quoted = m.replyTo ? ctx.findMessage(m.replyTo) : undefined;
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
          <T style={text} selectable>{m.text}</T>
        </View>
      );
      break;
    case 'sticker':
      body = <Wiggle on={!!ctx.lively && ctx.now - m.sentAt < 4000}><StickerArt id={m.stickerId} size={150} /></Wiggle>;
      break;
    case 'duo': {
      const sender = mine ? ctx.myAvatar : ctx.avatarOf(m.from);
      const other = mine ? ctx.avatarOf(ctx.chatPeer ?? '') : ctx.myAvatar;
      body = (
        <Wiggle on={!!ctx.lively && ctx.now - m.sentAt < 4000}>
          <View style={{ alignItems: 'center' }} accessible accessibilityLabel={`Duo sticker: ${m.caption}`}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
              {sender ? <View style={{ transform: [{ rotate: '-6deg' }], marginRight: -26 }}><SkySelf config={sender} size={112} expressionOverride={m.mine as AvatarConfig['expression']} framing="head" shadow="rgba(0,0,0,0.35)" /></View> : null}
              {other ? <View style={{ transform: [{ rotate: '6deg' }, { scaleX: -1 }] }}><SkySelf config={other} size={112} expressionOverride={m.yours as AvatarConfig['expression']} framing="head" shadow="rgba(0,0,0,0.35)" /></View> : null}
            </View>
            <View style={{ backgroundColor: p.accent, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 8, marginTop: -14, transform: [{ rotate: '3deg' }], borderWidth: 2.5, borderColor: '#0B0D17' }}>
              <T v="h3" color="#0B0D17" style={{ fontSize: 17 }}>{m.caption}</T>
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
            <T v="h3" color="#0B0D17" style={{ fontSize: 17 }}>{m.caption}</T>
          </View>
        </View>
      );
      break;
    }
    case 'poll': {
      const total = m.options.reduce((s, o) => s + o.votes.length, 0) || 1;
      body = (
        <View style={[{ backgroundColor: p.theirs, padding: 16, width: 270, gap: 10 }, radius]}>
          <T v="label" color={p.meta}>Poll</T>
          <T v="h3" color={p.onTheirs}>{m.question}</T>
          {m.options.map((o) => {
            const voted = o.votes.includes('me');
            return (
              <Press key={o.id} onPress={() => ctx.onVote(m, o.id)} accessibilityRole="radio" accessibilityState={{ selected: voted }} accessibilityLabel={`${o.label}, ${o.votes.length} votes`}
                style={{ height: 42, borderRadius: 10, overflow: 'hidden', justifyContent: 'center', borderWidth: 1.5, borderColor: voted ? p.accent : p.meta + '44' }}>
                <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(o.votes.length / total) * 100}%`, backgroundColor: voted ? p.accent + '55' : p.meta + '22' }} />
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 12 }}>
                  <T v="bodyStrong" color={p.onTheirs}>{o.label}</T>
                  <T v="mono" color={p.onTheirs}>{o.votes.length}</T>
                </View>
              </Press>
            );
          })}
        </View>
      );
      break;
    }
    case 'vibe': {
      const pat = VIBE_PATTERNS.find((v) => v.id === m.pattern);
      body = (
        <View style={[{ backgroundColor: '#0B0D17', padding: 14, width: 236, gap: 10, borderWidth: 2, borderColor: p.accent }, radius]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <T v="h3" color={p.accent} style={{ letterSpacing: 2 }}>VIBE</T>
            <T v="label" color="#FFFFFF99">{pat?.label ?? 'Custom'}</T>
          </View>
          <VibeWave timings={pat?.timings.length ? pat.timings : [0, 120, 120, 200]} color={p.accent} />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <T v="small" color="#FFFFFFAA" style={{ flex: 1 }}>Not sent · prototype</T>
            <T v="label" color={p.accent} accessibilityRole="button" onPress={() => ctx.onReplayVibe(m.pattern)} style={{ padding: 4 }}>Replay</T>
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

  const reactions = Object.entries(m.reactions ?? {});
  const frac = remainingFraction(m, ctx.now);

  return (
    <View style={{ alignItems: align, marginTop: firstInRun ? 12 : 3, paddingHorizontal: 14 }}>
      {ctx.isGroup && !mine && firstInRun ? <T v="label" color={ctx.nameColor(m.from)} style={{ marginBottom: 4, marginLeft: 6, letterSpacing: 0.6 }}>{ctx.nameOf(m.from)}</T> : null}
      <Press onLongPress={() => ctx.onLongPress(m)} delayLongPress={280} scaleTo={0.98} style={{ maxWidth: '82%' }}
        accessibilityRole={m.kind === 'poll' || m.kind === 'vibe' || m.kind === 'voice' || m.kind === 'image' || m.kind === 'gif' ? 'none' : 'button'}
        accessibilityLabel={`${mine ? 'You' : ctx.nameOf(m.from)}: ${m.kind === 'text' ? m.text : m.kind}. ${formatDuration(remainingMs(m, ctx.now))} left. Long press for options.`}>
        {body}
      </Press>
      {reactions.length ? (
        <View style={{ flexDirection: 'row', gap: 4, marginTop: -6, [mine ? 'marginRight' : 'marginLeft']: 10 }}>
          {reactions.map(([e, who]) => (
            <Press key={e} onPress={() => ctx.onReact(m, e)} accessibilityLabel={`${e} reaction, ${who.length}`}
              style={{ flexDirection: 'row', gap: 3, alignItems: 'center', backgroundColor: p.dark ? '#000000AA' : '#FFFFFFEE', borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2, borderWidth: who.includes('me') ? 1.5 : 0, borderColor: p.accent }}>
              <T style={{ fontSize: 13 }}>{e}</T>
              {who.length > 1 ? <T v="label" color={p.meta} style={{ letterSpacing: 0 }}>{who.length}</T> : null}
            </Press>
          ))}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, marginHorizontal: 6 }}>
        <ExpiryRing fraction={frac} size={11} color={p.meta} track={p.meta + '33'} />
        <T v="mono" color={p.meta} style={{ fontSize: 11 }}>{formatDuration(remainingMs(m, ctx.now))}{m.editedAt ? ' · edited' : ''}</T>
        {mine && m.status ? (
          <T v="mono" color={m.status === 'failed' ? p.accent : p.meta} style={{ fontSize: 11 }}
            onPress={m.status === 'failed' && ctx.onRetry ? () => ctx.onRetry!(m) : undefined}
            accessibilityRole={m.status === 'failed' ? 'button' : 'text'}>· {STATUS_TEXT[m.status]}</T>
        ) : null}
      </View>
    </View>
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
