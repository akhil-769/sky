import React from 'react';
import { ScrollView, View } from 'react-native';
import { SkySelf } from '@/features/avatar/SkySelf';
import { AVATAR_OPTIONS, type AvatarConfig } from '@/features/avatar/config';
import type { WireBody } from '@/features/messaging/protocol';
import type { StickerRef } from '@/state/types';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import { DUO_PAIRS, SELF_CAPTIONS, STICKERS, StickerArt } from './stickers';

type Props = {
  me: AvatarConfig;
  /** Set only when duo stickers are allowed by both of us. */
  duoWith?: AvatarConfig;
  lib: { recent: StickerRef[]; favs: StickerRef[] };
  ink: string;
  onSend: (body: WireBody, ref?: StickerRef) => void;
  onToggleFav: (ref: StickerRef) => void;
};

export const refBody = (r: StickerRef): WireBody | null =>
  r.kind === 'sticker' ? (STICKERS.some((s) => s.id === r.id) ? { kind: 'sticker', stickerId: r.id } : null)
    : SELF_CAPTIONS[r.expression] ? { kind: 'avatarSticker', expression: r.expression, caption: SELF_CAPTIONS[r.expression]! } : null;

/** Tap to send, long-press to (un)favourite. Favourites and Recent come first. */
export function StickerTray({ me, duoWith, lib, ink, onSend, onToggleFav }: Props) {
  const isFav = (r: StickerRef) => lib.favs.some((x) => JSON.stringify(x) === JSON.stringify(r));
  const item = (r: StickerRef, size: number, key: string) => {
    const body = refBody(r);
    if (!body) return null;
    const label = r.kind === 'sticker' ? `sticker ${STICKERS.find((s) => s.id === r.id)?.text ?? ''}` : `SKY Self sticker, ${r.expression}`;
    return (
      <Press key={key} onPress={() => onSend(body, r)} scaleTo={1.07} tilt={-5} onLongPress={() => onToggleFav(r)} delayLongPress={350}
        accessibilityLabel={`Send ${label}${isFav(r) ? ', favourite' : ''}`} accessibilityHint="Long press to add or remove from favourites" style={{ alignItems: 'center' }}>
        {r.kind === 'sticker' ? <StickerArt id={r.id} size={size} /> : <SkySelf config={me} size={size * 0.82} framing="head" expressionOverride={r.expression as AvatarConfig['expression']} shadow="rgba(0,0,0,0.3)" />}
        {isFav(r) ? <T v="label" color={ink} style={{ position: 'absolute', top: 2, right: 4 }}>★</T> : null}
      </Press>
    );
  };
  const label = (s: string) => <T key={`l-${s}`} v="label" color={ink + 'AA'} style={{ alignSelf: 'center', marginHorizontal: 6, transform: [{ rotate: '-90deg' }] }}>{s}</T>;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 4, alignItems: 'center' }} style={{ maxHeight: 120 }}>
      {lib.favs.length ? [label('fav'), ...lib.favs.map((r, i) => item(r, 96, `f${i}`))] : null}
      {lib.recent.length ? [label('recent'), ...lib.recent.map((r, i) => item(r, 96, `r${i}`))] : null}
      {label('self')}
      {AVATAR_OPTIONS.expression.map((e) => item({ kind: 'self', expression: e }, 104, `s${e}`))}
      {duoWith ? [label('duo'), ...DUO_PAIRS.map((d) => (
        <Press key={`d${d.caption}`} onPress={() => onSend({ kind: 'duo', ...d })} accessibilityLabel={`Send duo sticker ${d.caption}`}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
            <SkySelf config={me} size={70} framing="head" expressionOverride={d.mine as AvatarConfig['expression']} shadow="transparent" />
            <View style={{ marginLeft: -18, transform: [{ scaleX: -1 }] }}><SkySelf config={duoWith} size={70} framing="head" expressionOverride={d.yours as AvatarConfig['expression']} shadow="transparent" /></View>
          </View>
          <T v="label" color={ink} align="center">{d.caption}</T>
        </Press>
      ))] : null}
      {label('packs')}
      {STICKERS.map((s) => item({ kind: 'sticker', id: s.id }, 104, `p${s.id}`))}
    </ScrollView>
  );
}
