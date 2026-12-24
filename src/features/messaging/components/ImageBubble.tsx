import React, { useEffect, useState } from 'react';
import { Image, View } from 'react-native';
import { router } from 'expo-router';
import type { Message } from '@/features/messaging/types';
import { viewLabel } from '@/features/messaging/preview';
import { recall, remember, toDataUri } from '@/features/media/mediaMemory';
import { Dots } from '@/ui/components/Dots';
import { Icon } from '@/ui/components/Icon';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';

type Img = Extract<Message, { kind: 'image' }>;

/**
 * Unlimited photos load inline (decrypted in memory). View-limited ones never show
 * in the chat: the sender sees what they sent ("view once"), the recipient a card
 * that opens the viewer, which is what uses a view.
 */
export function ImageBubble({ m, mine, bg, ink, accent, load }: {
  m: Img; mine: boolean; bg: string; ink: string; accent: string;
  load: (m: Img) => Promise<Uint8Array>;
}) {
  const limited = !!m.maxViews;
  const [uri, setUri] = useState(() => (limited ? undefined : recall(m.id)));
  const [failed, setFailed] = useState(false);
  const w = 220;
  const h = Math.round(Math.min(300, Math.max(120, (w * m.h) / m.w)));

  useEffect(() => {
    if (limited || uri) return;
    let live = true;
    load(m).then((b) => { const u = toDataUri(b); remember(m.id, u); if (live) setUri(u); }).catch(() => live && setFailed(true));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.id, limited]);

  const open = () => router.push({ pathname: '/media/[id]', params: { id: m.id, chat: m.chatId } });

  if (limited) {
    const gone = !mine && m.viewsLeft === 0;
    const left = mine ? null : m.viewsLeft ?? m.maxViews!;
    const title = mine ? `Photo · ${viewLabel(m.maxViews!)}` : gone ? 'Opened · gone from SKY' : `Photo · ${viewLabel(m.maxViews!)}`;
    const detail = mine ? 'They can open it; you can’t' : gone ? 'No views left' : `${left} ${left === 1 ? 'view' : 'views'} left · tap to open`;
    return (
      <Press onPress={mine || gone ? undefined : open} disabled={mine || gone} accessibilityLabel={`${title}. ${detail}`}
        style={{ backgroundColor: bg, borderRadius: 22, paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12, width: 240, opacity: gone ? 0.6 : 1 }}>
        <View style={{ width: 40, height: 40, borderRadius: 20, borderWidth: 2, borderStyle: gone ? 'dashed' : 'solid', borderColor: mine || gone ? ink + '66' : accent, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="image" size={18} color={mine || gone ? ink : accent} />
        </View>
        <View style={{ flex: 1 }}>
          <T v="mono" color={ink}>{title}</T>
          <T v="small" color={ink + 'AA'}>{detail}</T>
        </View>
      </Press>
    );
  }

  return (
    <Press onPress={uri ? open : undefined} accessibilityLabel={failed ? 'Photo, expired or unavailable' : 'Photo. Tap to view full screen'}
      style={{ width: w, height: h, borderRadius: 20, overflow: 'hidden', backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      {uri ? <Image source={{ uri }} style={{ width: w, height: h }} resizeMode="cover" accessibilityIgnoresInvertColors />
        : failed ? <T v="small" color={ink}>Expired or unavailable</T>
        : <Dots color={ink} />}
    </Press>
  );
}
