import React, { useState } from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import type { Message } from '@/features/messaging/types';
import { readableSize } from '@/features/media/fileTypes';
import { Dots } from '@/ui/components/Dots';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import type { Personality } from '@/ui/theme/themes';

type FileMsg = Extract<Message, { kind: 'file' }>;

const EXT_LABEL: Record<string, string> = { 'application/pdf': 'PDF', 'text/plain': 'TXT', 'text/markdown': 'MD', 'text/csv': 'CSV', 'application/json': 'JSON' };
const label = (m: FileMsg) => EXT_LABEL[m.mime] ?? (m.name.split('.').pop() ?? 'FILE').toUpperCase().slice(0, 4);

/** A document in a chat: name, size, access, and its state. Opening is up to the chat screen. */
export function FileBubble({ m, p, mine, radius, onOpen }: { m: FileMsg; p: Personality; mine: boolean; radius: object; onOpen?: (m: FileMsg) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const bg = mine ? p.mine : p.theirs;
  const ink = mine ? p.onMine : p.onTheirs;
  const gone = !mine && (m.viewsLeft === 0 || !m.key);
  const once = m.maxViews === 1;
  const status = gone ? 'Opened · gone from SKY' : failed ? 'Couldn’t open · tap to try again' : busy ? 'Decrypting…'
    : mine ? (once ? 'Open once · they can open it one time' : 'Until it expires') : once ? 'Open once · tap when ready' : 'Tap to open';
  const open = async () => {
    if (!onOpen || gone || busy) return;
    setBusy(true); setFailed(false);
    try { await onOpen(m); } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <Press onPress={open} disabled={gone || !onOpen} scaleTo={0.98} accessibilityRole="button"
      accessibilityLabel={`File ${m.name}, ${readableSize(m.size)}. ${status}`}
      style={[{ backgroundColor: bg, padding: 12, width: 270, flexDirection: 'row', gap: 12, alignItems: 'center', opacity: gone ? 0.6 : 1 }, radius]}>
      <View style={{ width: 46, height: 56, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: 6 }}>
        <Svg width={46} height={56} viewBox="0 0 46 56" style={{ position: 'absolute' }}>
          <Path d="M4 2h26l12 12v38a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" fill={ink + '1F'} stroke={ink} strokeWidth={2} />
          <Path d="M30 2v12h12" fill="none" stroke={ink} strokeWidth={2} />
        </Svg>
        <T v="label" color={ink} style={{ fontSize: 10, letterSpacing: 0.4 }}>{label(m)}</T>
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <T v="bodyStrong" color={ink} numberOfLines={2}>{m.name}</T>
        <T v="small" color={ink + 'BB'}>{readableSize(m.size)}{once ? ' · open once' : ''}</T>
        <T v="small" color={failed ? p.accent : ink + 'BB'}>{status}</T>
      </View>
      {busy ? <Dots color={ink} /> : null}
    </Press>
  );
}
