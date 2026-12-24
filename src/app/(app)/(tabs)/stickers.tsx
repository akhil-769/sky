import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Row, SectionLabel, Segmented, Tag } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { useSheet } from '@/ui/components/PhaseSheet';
import { STICKERS, StickerArt, stickerById } from '@/features/stickers/stickers';
import { refBody } from '@/features/stickers/StickerTray';
import { GifPicker } from '@/features/media/GifPicker';
import type { GifResult } from '@/features/media/gifs';
import { useMessenger } from '@/features/messaging/MessengerProvider';
import type { WireBody } from '@/features/messaging/protocol';
import type { StickerRef } from '@/state/types';
import { SkySelf } from '@/features/avatar/SkySelf';
import { AVATAR_OPTIONS, type AvatarConfig } from '@/features/avatar/config';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { useActions, useAppState, useContactName } from '@/state/store';
import type { Message } from '@/features/messaging/types';

type Tab = 'packs' | 'self' | 'gifs';
const CAPTIONS: Record<AvatarConfig['expression'], string> = { happy: 'heyyy', chill: 'ok.', smirk: 'sure jan', shocked: 'WAIT', laugh: 'LMAO', wink: 'ur welcome' };

export default function Stickers() {
  const { t, reduceMotion } = useTheme();
  const { me, stickerLib, contacts } = useAppState();
  const a = useActions();
  const sheet = useSheet();
  const [tab, setTab] = useState<Tab>('packs');

  const sendTo = (body: DistributiveOmit<Message, 'id' | 'chatId' | 'from' | 'sentAt' | 'ttlMs'>, label: string, sref?: StickerRef) =>
    sheet.sheet({ title: `Send “${label}”`, render: (close) => <ChatPicker body={body} sref={sref} close={close} /> });
  const sendRef = (r: StickerRef) => {
    const b = refBody(r);
    if (b && (b.kind === 'sticker' || b.kind === 'avatarSticker')) sendTo(b, b.kind === 'sticker' ? (stickerById(b.stickerId)?.text.replace('\n', ' ') ?? '') : b.caption, r);
  };
  const isFav = (r: StickerRef) => stickerLib.favs.some((x) => JSON.stringify(x) === JSON.stringify(r));
  const duoFriends = Object.values(contacts).filter((c) => c.duo?.mine && c.duo.theirs);

  return (
    <Screen bottomInset={90}>
      <T v="mega" style={{ marginTop: 8 }}>Stickers</T>
      <View style={{ marginTop: 16 }}>
        <Segmented label="Sticker section" value={tab} onChange={setTab} options={[{ value: 'packs', label: 'SKY packs' }, { value: 'self', label: 'My SKY Self' }, { value: 'gifs', label: 'GIFs' }]} />
      </View>

      {tab === 'packs' ? (
        <>
          {stickerLib.favs.length || stickerLib.recent.length ? (
            <>
              <SectionLabel n="00">Favourites and recent</SectionLabel>
              <T v="small" muted style={{ marginTop: 4 }}>Long-press any sticker to add it to favourites. Kept only on this phone.</T>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 8 }}>
                {[...stickerLib.favs, ...stickerLib.recent.filter((r) => !isFav(r))].map((r, i) => (
                  <Press key={i} onPress={() => sendRef(r)} scaleTo={1.07} tilt={-5} onLongPress={() => a.toggleFavSticker(r)} accessibilityLabel={`${r.kind === 'sticker' ? r.id : r.expression}${isFav(r) ? ', favourite' : ''}. Tap to send`}>
                    {r.kind === 'sticker' ? <StickerArt id={r.id} size={96} /> : <SkySelf config={me.avatar} size={84} framing="head" expressionOverride={r.expression as AvatarConfig['expression']} />}
                    {isFav(r) ? <T v="label" style={{ position: 'absolute', top: 0, right: 4 }}>★</T> : null}
                  </Press>
                ))}
              </ScrollView>
            </>
          ) : null}
          {(['core', 'mood'] as const).map((pack, i) => (
            <View key={pack}>
              <SectionLabel n={String(i + 1).padStart(2, '0')}>{pack === 'core' ? 'SKY originals' : 'Mood pack'}</SectionLabel>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 6 }}>
                {STICKERS.filter((s) => s.pack === pack).map((s) => (
                  <Press key={s.id} onPress={() => sendTo({ kind: 'sticker', stickerId: s.id }, s.text.replace('\n', ' '), { kind: 'sticker', id: s.id })} scaleTo={1.07} tilt={-5} onLongPress={() => a.toggleFavSticker({ kind: 'sticker', id: s.id })} accessibilityLabel={`Sticker ${s.text}. Tap to send, long press to favourite`} style={{ width: '48%', alignItems: 'center', paddingVertical: 8 }}>
                    <StickerArt id={s.id} size={150} />
                  </Press>
                ))}
              </View>
            </View>
          ))}
          <SectionLabel n="03">Your own packs</SectionLabel>
          <Row label="Make stickers from your images" detail="Cut-outs made on your phone" onPress={() => sheet.show({ title: 'Custom sticker packs', body: 'Turn photos into stickers with on-device background removal. Packs are shared end-to-end encrypted: sending a sticker never weakens the chat’s encryption.' })} />
        </>
      ) : tab === 'self' ? (
        <>
          <SectionLabel n="01">Your moods</SectionLabel>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 8 }}>
            {AVATAR_OPTIONS.expression.map((e) => (
              <Press key={e} onPress={() => sendTo({ kind: 'avatarSticker', expression: e, caption: CAPTIONS[e] }, CAPTIONS[e], { kind: 'self', expression: e })} scaleTo={1.07} tilt={-5} onLongPress={() => a.toggleFavSticker({ kind: 'self', expression: e })} accessibilityLabel={`SKY Self sticker ${CAPTIONS[e]}. Long press to favourite`}
                style={{ width: '31%', alignItems: 'center', marginBottom: 14, backgroundColor: t.surface, borderRadius: radius.m, paddingTop: 6, paddingBottom: 10 }}>
                <SkySelf config={me.avatar} size={96} framing="head" expressionOverride={e} />
                <View style={{ backgroundColor: t.accent, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, marginTop: -8, transform: [{ rotate: '-3deg' }] }}>
                  <T v="label" color={t.onAccent} style={{ letterSpacing: 0.4 }}>{CAPTIONS[e]}</T>
                </View>
              </Press>
            ))}
          </View>
          <Button label="Edit SKY Self" variant="ghost" full icon="chevron" onPress={() => router.push('/self')} />
          <SectionLabel n="02">Duo stickers</SectionLabel>
          <T v="small" muted style={{ marginTop: 4 }}>Both of you have to turn on “Allow duo stickers” (People → tap them). Your phone also refuses duo stickers from anyone you haven’t allowed.</T>
          {duoFriends.length === 0 ? <T v="small" style={{ marginTop: 8 }}>No one yet.</T> : duoFriends.map((c) => (
            <Row key={c.id} label={`You + ${c.alias ?? c.displayName}`} detail="Open the chat, then Stickers → duo" tag={<Tag kind="live" text="Both allow" />} onPress={() => router.push(`/chat/${c.id}`)} />
          ))}
        </>
      ) : (
        <View style={{ marginTop: 20 }}>
          <GifPicker ink={t.text} muted={t.textMuted} animate={!reduceMotion} height={520}
            onPick={(g) => sheet.sheet({ title: 'Send GIF to', render: (close) => <GifChatPicker gif={g} close={close} /> })} />
          <T v="small" muted style={{ marginTop: 10 }}>The GIF is sent end-to-end encrypted, like a photo. GIFs work in real chats only.</T>
        </View>
      )}
    </Screen>
  );
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function ChatPicker({ body, sref, close }: { body: DistributiveOmit<Message, 'id' | 'chatId' | 'from' | 'sentAt' | 'ttlMs'>; sref?: StickerRef; close: () => void }) {
  const { chats } = useAppState();
  const a = useActions();
  const msgr = useMessenger();
  const nameOf = useContactName();
  const list = Object.values(chats).filter((c) => !c.locked);
  const pick = (chatId: string, real: boolean) => {
    // Real chats go through the messenger (end-to-end encrypted); demo chats stay local.
    const wire = refBodyOfMessage(body);
    if (real && wire) msgr.sendBody(chatId, wire); else if (!real) a.send(chatId, body);
    if (sref) a.usedSticker(sref);
    close(); router.push(`/chat/${chatId}`);
  };
  return (
    <View>
      {list.map((c) => (
        <Row key={c.id} label={c.kind === 'group' ? c.name! : nameOf(c.members[0]!)} detail={c.peer ? 'End-to-end encrypted' : 'Demo chat'} onPress={() => pick(c.id, !!c.peer)} />
      ))}
    </View>
  );
}

function refBodyOfMessage(b: DistributiveOmit<Message, 'id' | 'chatId' | 'from' | 'sentAt' | 'ttlMs'>): WireBody | null {
  if (b.kind === 'sticker') return { kind: 'sticker', stickerId: b.stickerId };
  if (b.kind === 'avatarSticker') return { kind: 'avatarSticker', expression: b.expression, caption: b.caption };
  return null;
}

function GifChatPicker({ gif, close }: { gif: GifResult; close: () => void }) {
  const { chats } = useAppState();
  const msgr = useMessenger();
  const nameOf = useContactName();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const list = Object.values(chats).filter((c) => c.peer && !c.locked);
  if (!list.length) return <T v="small" muted>GIFs go to real chats. Connect with someone first.</T>;
  return (
    <View>
      {list.map((c) => (
        <Row key={c.id} label={nameOf(c.members[0]!)} detail={busy === c.id ? 'Sending…' : 'End-to-end encrypted'} onPress={() => {
          setBusy(c.id); setFailed(false);
          msgr.sendGif(c.id, gif).then(() => { close(); router.push(`/chat/${c.id}`); }).catch(() => { setBusy(null); setFailed(true); });
        }} />
      ))}
      {failed ? <T v="small" muted>Couldn’t send it. Try again.</T> : null}
    </View>
  );
}
