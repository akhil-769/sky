/**
 * Composer bar for recording a voice note. The microphone permission is asked
 * the moment this mounts (i.e. when the person taps "Voice"), never earlier.
 * Saying no leaves everything else working.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { formatClock } from '@/lib/time';
import { IconButton } from '@/ui/components/Button';
import { T } from '@/ui/components/T';
import { inkOn } from '@/ui/theme/themes';
import { extOf } from './packing';
import { takeRecording } from './voice';

export const MAX_VOICE_MS = 5 * 60_000;

type Props = {
  ink: string; meta: string; bg: string; accent: string;
  onDone: (audio: Uint8Array, ms: number, ext: string) => void;
  onCancel: () => void;
  onDenied: () => void;
};

export function VoiceRecorder({ ink, meta, bg, accent, onDone, onCancel, onDenied }: Props) {
  const rec = useAudioRecorder(RecordingPresets.LOW_QUALITY);
  const st = useAudioRecorderState(rec, 250);
  const [ready, setReady] = useState(false);
  const finished = useRef(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const perm = await requestRecordingPermissionsAsync();
      if (!live) return;
      if (!perm.granted) { onDenied(); return; }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await rec.prepareToRecordAsync();
      if (!live) return;
      rec.record();
      setReady(true);
    })().catch(() => live && onDenied());
    return () => {
      live = false;
      if (!finished.current) rec.stop().catch(() => {});
      setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stop = async (send: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const ms = st.durationMillis;
    await rec.stop().catch(() => {});
    const uri = rec.uri;
    if (!uri) { onCancel(); return; }
    const audio = await takeRecording(uri).catch(() => null);
    if (!send || !audio || ms < 300) { onCancel(); return; }
    onDone(audio, Math.min(ms, MAX_VOICE_MS), Platform.OS === 'web' ? 'webm' : extOf(uri));
  };

  useEffect(() => {
    if (ready && st.durationMillis >= MAX_VOICE_MS) stop(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, st.durationMillis]);

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <IconButton name="trash" label="Discard voice note" color={meta} bg={bg} onPress={() => stop(false)} />
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: bg, borderRadius: 22, paddingHorizontal: 16, minHeight: 44 }}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: ready ? '#FF3B5C' : meta }} />
        <T v="mono" color={ink}>{ready ? `Recording ${formatClock(st.durationMillis)}` : 'Asking for the microphone…'}</T>
      </View>
      <IconButton name="send" label="Send voice note" color={inkOn(accent)} bg={accent} onPress={() => stop(true)} />
    </View>
  );
}
