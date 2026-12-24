import React, { useState } from 'react';
import { View } from 'react-native';
import type { Message } from '@/features/messaging/types';
import { readableSize } from '@/features/media/fileTypes';
import { Dots } from '@/ui/components/Dots';
import { Icon } from '@/ui/components/Icon';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import type { Personality } from '@/ui/theme/themes';

type VideoMsg = Extract<Message, { kind: 'video' }>;

const clock = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * A video in a chat: its shape, length and size, and a play button. Nothing is
 * downloaded or decoded until it's tapped (no preview frame: that would need the
 * phone's decoder on every video that arrives).
 */
export function VideoBubble({ m, p, mine, radius, onOpen }: { m: VideoMsg; p: Personality; mine: boolean; radius: object; onOpen?: (m: VideoMsg) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const bg = mine ? p.mine : p.theirs;
  const ink = mine ? p.onMine : p.onTheirs;
  const gone = !mine && (m.viewsLeft === 0 || !m.key);
  const once = m.maxViews === 1;
  const width = 240;
  const height = Math.round(Math.min(320, Math.max(120, (width * m.h) / m.w)));
  const status = gone ? 'Watched · gone from SKY' : failed ? 'Couldn’t play · tap to try again' : busy ? 'Decrypting…'
    : mine ? (once ? 'Watch once · they can play it one time' : 'Until it expires') : once ? 'Watch once · tap when ready' : 'Tap to play';
  const open = async () => {
    if (!onOpen || gone || busy) return;
    setBusy(true); setFailed(false);
    try { await onOpen(m); } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <Press onPress={open} disabled={gone || !onOpen} scaleTo={0.98} accessibilityRole="button"
      accessibilityLabel={`Video, ${clock(m.ms)}, ${readableSize(m.size)}. ${status}`}
      style={[{ backgroundColor: bg, width, overflow: 'hidden', opacity: gone ? 0.6 : 1 }, radius]}>
      <View style={{ height, backgroundColor: '#0B0D17', alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ width: 58, height: 58, borderRadius: 29, backgroundColor: '#FFFFFF26', alignItems: 'center', justifyContent: 'center' }}>
          {busy ? <Dots color="#fff" /> : <Icon name="play" size={28} color="#fff" />}
        </View>
        <View style={{ position: 'absolute', right: 8, bottom: 8, backgroundColor: '#0B0D17AA', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }}>
          <T v="label" color="#fff">{clock(m.ms)}</T>
        </View>
      </View>
      <View style={{ padding: 10, gap: 2 }}>
        <T v="small" color={ink + 'BB'}>{readableSize(m.size)}{once ? ' · watch once' : ''}</T>
        <T v="small" color={failed ? p.accent : ink + 'BB'}>{status}</T>
      </View>
    </Press>
  );
}
