import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Row, SectionLabel, Segmented, Tag } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { useSheet } from '@/ui/components/PhaseSheet';
import { STICKERS, StickerArt } from '@/features/stickers/stickers';
import { SkySelf } from '@/features/avatar/SkySelf';
import { AVATAR_OPTIONS, type AvatarConfig } from '@/features/avatar/config';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { useActions, useAppState, useContactName } from '@/state/store';
import type { Message } from '@/features/messaging/types';

type Tab = 'packs' | 'self' | 'gifs';
const CAPTIONS: Record<AvatarConfig['expression'], string> = { happy: 'heyyy', chill: 'ok.', smirk: 'sure jan', shocked: 'WAIT', laugh: 'LMAO', wink: 'ur welcome' };

export default function Stickers() {
  const { t } = useTheme();
  const { me } = useAppState();
  const sheet = useSheet();
  const [tab, setTab] = useState<Tab>('packs');
  const [gifQ, setGifQ] = useState('');

  const sendTo = (body: DistributiveOmit<Message, 'id' | 'chatId' | 'from' | 'sentAt' | 'ttlMs'>, label: string) =>
    sheet.sheet({ title: `Send “${label}”`, render: (close) => <ChatPicker body={body} close={close} /> });

  return (
    <Screen bottomInset={90}>
      <T v="mega" style={{ marginTop: 8 }}>Stickers</T>
      <View style={{ marginTop: 16 }}>
        <Segmented label="Sticker section" value={tab} onChange={setTab} options={[{ value: 'packs', label: 'SKY packs' }, { value: 'self', label: 'My SKY Self' }, { value: 'gifs', label: 'GIFs' }]} />
      </View>

      {tab === 'packs' ? (
        <>
          {(['core', 'mood'] as const).map((pack, i) => (
            <View key={pack}>
              <SectionLabel n={String(i + 1).padStart(2, '0')}>{pack === 'core' ? 'SKY originals' : 'Mood pack'}</SectionLabel>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 6 }}>
                {STICKERS.filter((s) => s.pack === pack).map((s) => (
                  <Press key={s.id} onPress={() => sendTo({ kind: 'sticker', stickerId: s.id }, s.text.replace('\n', ' '))} accessibilityLabel={`Sticker ${s.text}. Tap to send`} style={{ width: '48%', alignItems: 'center', paddingVertical: 8 }}>
                    <StickerArt id={s.id} size={150} />
                  </Press>
                ))}
              </View>
            </View>
          ))}
          <SectionLabel n="03">Your own packs</SectionLabel>
          <Row label="Make stickers from your images" detail="Cut-outs made on your phone" onPress={() => sheet.show({ title: 'Custom sticker packs', phase: 6, body: 'Turn photos into stickers with on-device background removal. Packs are shared end-to-end encrypted: sending a sticker never weakens the chat’s encryption.' })} />
        </>
      ) : tab === 'self' ? (
        <>
          <SectionLabel n="01">Your moods</SectionLabel>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 8 }}>
            {AVATAR_OPTIONS.expression.map((e) => (
              <Press key={e} onPress={() => sendTo({ kind: 'avatarSticker', expression: e, caption: CAPTIONS[e] }, CAPTIONS[e])} accessibilityLabel={`SKY Self sticker ${CAPTIONS[e]}`}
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
          <Row label="You + a friend" detail="Only when you both allow duo stickers" tag={<Tag kind="planned" text="Phase 6" />} onPress={() => sheet.show({ title: 'Duo stickers', phase: 6, body: 'Both people must turn on “Allow duo stickers” for each other. Without that mutual opt-in they can’t be created.' })} />
        </>
      ) : (
        <>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 20 }}>
            <Field value={gifQ} onChangeText={setGifQ} placeholder="Search GIFs" style={{ flex: 1 }} accessibilityLabel="Search GIFs" />
            <Button label="Search" size="m" variant="ink" disabled={!gifQ.trim()} onPress={() => sheet.show({
              title: 'GIF search', phase: 6,
              body: 'GIFs come from a licensed provider, with attribution shown. Your search words go through SKY’s proxy so the provider doesn’t get your IP address or identity.',
              points: ['Trending, recent, saved and favourites', 'The GIF is sent end-to-end encrypted like any other message'],
            })} />
          </View>
          <View style={{ marginTop: 24, padding: 18, borderRadius: radius.l, borderWidth: 1.5, borderStyle: 'dashed', borderColor: t.textMuted, gap: 8 }}>
            <Tag kind="planned" text="Phase 6" />
            <T v="h3">No GIF provider connected yet.</T>
            <T v="small" muted>We won’t fake search results. Use SKY packs and your SKY Self for now.</T>
          </View>
        </>
      )}
    </Screen>
  );
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function ChatPicker({ body, close }: { body: DistributiveOmit<Message, 'id' | 'chatId' | 'from' | 'sentAt' | 'ttlMs'>; close: () => void }) {
  const { chats } = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const list = Object.values(chats).filter((c) => !c.locked);
  return (
    <View>
      {list.map((c) => (
        <Row key={c.id} label={c.kind === 'group' ? c.name! : nameOf(c.members[0]!)} onPress={() => { a.send(c.id, body); close(); router.push(`/chat/${c.id}`); }} />
      ))}
    </View>
  );
}
