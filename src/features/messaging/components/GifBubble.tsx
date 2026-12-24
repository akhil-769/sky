import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';
import type { Message } from '@/features/messaging/types';
import { recall, remember, toDataUri } from '@/features/media/mediaMemory';
import { sniffAnimated } from '@/features/media/gifs';
import { Dots } from '@/ui/components/Dots';
import { T } from '@/ui/components/T';

type Gif = Extract<Message, { kind: 'gif' }>;

/** Decrypted in memory, never cached to disk; plays only when motion is allowed. */
export function GifBubble({ m, bg, ink, load, animate }: { m: Gif; bg: string; ink: string; load: (m: Gif) => Promise<Uint8Array>; animate: boolean }) {
  const [uri, setUri] = useState(() => recall(m.id));
  const [failed, setFailed] = useState(false);
  const w = 200;
  const h = Math.round(Math.min(260, Math.max(90, (w * m.h) / m.w)));
  useEffect(() => {
    if (uri) return;
    let live = true;
    load(m).then((b) => { const u = toDataUri(b, sniffAnimated(b) ?? m.mime); remember(m.id, u); if (live) setUri(u); }).catch(() => live && setFailed(true));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.id]);
  return (
    <View accessible accessibilityLabel={failed ? 'GIF, expired or unavailable' : 'GIF'} style={{ width: w, height: h, borderRadius: 18, overflow: 'hidden', backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      {uri ? <Image source={{ uri }} style={{ width: w, height: h }} contentFit="cover" cachePolicy="none" autoplay={animate} accessibilityIgnoresInvertColors />
        : failed ? <T v="small" color={ink}>Expired or unavailable</T> : <Dots color={ink} />}
      <T v="label" color="#FFFFFFCC" style={{ position: 'absolute', bottom: 4, right: 8, textShadowColor: '#000', textShadowRadius: 3 }}>GIF</T>
    </View>
  );
}
