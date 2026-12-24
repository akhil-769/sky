/**
 * A voice note: fetched and decrypted only when tapped, played from memory (web)
 * or a private cache file that's deleted when playback ends (native).
 */
import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useAudioPlayerStatus, type AudioPlayer } from 'expo-audio';
import type { Message } from '@/features/messaging/types';
import { playBytes, type Playback } from '@/features/media/voice';
import { formatClock } from '@/lib/time';
import { Icon } from '@/ui/components/Icon';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import { inkOn } from '@/ui/theme/themes';

type Voice = Extract<Message, { kind: 'voice' }>;

export function VoiceBubble({ m, mine, bg, ink, accent, load }: {
  m: Voice; mine: boolean; bg: string; ink: string; accent: string;
  load: (m: Voice) => Promise<{ ext: string; audio: Uint8Array }>;
}) {
  const [pb, setPb] = useState<Playback | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const pbRef = useRef<Playback | null>(null);
  useEffect(() => () => pbRef.current?.dispose(), []);

  const once = m.maxViews === 1;
  // Listen once: the sender can't play it back (the server refuses), and once the
  // recipient has used it, it stays playable only while this bubble is on screen.
  if (once && (mine || (m.viewsLeft === 0 && !pb))) {
    const gone = !mine;
    return (
      <View style={{ backgroundColor: bg, borderRadius: 22, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 10, width: 230, opacity: gone ? 0.6 : 1 }}
        accessible accessibilityLabel={gone ? 'Listen-once voice note, already played' : 'Listen-once voice note you sent'}>
        <View style={{ width: 38, height: 38, borderRadius: 19, borderWidth: 2, borderStyle: gone ? 'dashed' : 'solid', borderColor: ink + '66', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="mic" size={17} color={ink} />
        </View>
        <View style={{ flex: 1 }}>
          <T v="mono" color={ink}>{gone ? 'Played · gone from SKY' : `Listen once · ${formatClock(m.ms)}`}</T>
          <T v="small" color={ink + 'AA'}>{gone ? 'It could be heard one time' : 'They can play it once; you can’t'}</T>
        </View>
      </View>
    );
  }

  const start = async () => {
    if (pb) {
      if (pb.player.playing) pb.player.pause(); else { if (pb.player.currentTime >= pb.player.duration - 0.05) pb.player.seekTo(0); pb.player.play(); }
      return;
    }
    setState('loading');
    try {
      const { ext, audio } = await load(m);
      const next = playBytes(m.id, audio, ext);
      pbRef.current = next;
      setPb(next);
      setState('idle');
      next.player.play();
    } catch {
      setState('error');
    }
  };

  return (
    <View style={{ backgroundColor: bg, borderRadius: 22, paddingHorizontal: 10, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10, width: 230 }}>
      <Press onPress={start} accessibilityLabel={state === 'error' ? 'Voice note unavailable. Retry' : 'Play voice note'}
        style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: mine ? ink + '22' : accent, alignItems: 'center', justifyContent: 'center' }}>
        {pb ? <PlayIcon player={pb.player} color={mine ? ink : inkOn(accent)} /> : <Icon name={state === 'error' ? 'close' : 'play'} size={18} color={mine ? ink : inkOn(accent)} />}
      </Press>
      <View style={{ flex: 1, gap: 4 }}>
        {pb ? <Progress player={pb.player} ink={ink} /> : <View style={{ height: 4, borderRadius: 2, backgroundColor: ink + '33' }} />}
        <T v="mono" color={ink} style={{ fontSize: 11 }}>
          {state === 'loading' ? 'Decrypting…' : state === 'error' ? 'Expired or unavailable' : `${formatClock(m.ms)}${once && !pb ? ' · listen once' : ''}`}
        </T>
      </View>
    </View>
  );
}

function PlayIcon({ player, color }: { player: AudioPlayer; color: string }) {
  const s = useAudioPlayerStatus(player);
  return <Icon name={s.playing ? 'pause' : 'play'} size={18} color={color} />;
}

function Progress({ player, ink }: { player: AudioPlayer; ink: string }) {
  const s = useAudioPlayerStatus(player);
  const f = s.duration > 0 ? Math.min(1, s.currentTime / s.duration) : 0;
  return (
    <View style={{ height: 4, borderRadius: 2, backgroundColor: ink + '33', overflow: 'hidden' }}>
      <View style={{ width: `${f * 100}%`, height: 4, backgroundColor: ink }} />
    </View>
  );
}
