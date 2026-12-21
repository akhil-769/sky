/**
 * Voice note bytes on iOS/Android.
 *
 * A recording is read into memory and its file deleted right away. To play a
 * received note, the decrypted audio is written to the app's private cache only
 * for as long as it plays, then deleted. Nothing goes to shared storage.
 */
import { File, Paths } from 'expo-file-system';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';

export async function takeRecording(uri: string): Promise<Uint8Array> {
  const f = new File(uri);
  try {
    return await f.bytes();
  } finally {
    try { f.delete(); } catch { /* already gone */ }
  }
}

export type Playback = { player: AudioPlayer; dispose: () => void };

export function playBytes(id: string, data: Uint8Array, ext: string): Playback {
  const f = new File(Paths.cache, `vn-${id.replace(/[^A-Za-z0-9_-]/g, '')}.${ext}`);
  if (f.exists) f.delete();
  f.create();
  f.write(data);
  const player = createAudioPlayer(f.uri);
  return {
    player,
    dispose: () => {
      try { player.remove(); } catch { /* released */ }
      try { if (f.exists) f.delete(); } catch { /* already gone */ }
    },
  };
}
