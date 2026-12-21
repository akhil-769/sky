/** Voice note bytes on the web: in-memory Blob URLs, revoked when done. */
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';

export async function takeRecording(uri: string): Promise<Uint8Array> {
  const res = await fetch(uri);
  const out = new Uint8Array(await res.arrayBuffer());
  if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
  return out;
}

export type Playback = { player: AudioPlayer; dispose: () => void };

const MIME: Record<string, string> = { m4a: 'audio/mp4', webm: 'audio/webm', ogg: 'audio/ogg', wav: 'audio/wav' };

export function playBytes(_id: string, data: Uint8Array, ext: string): Playback {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: MIME[ext] ?? 'audio/webm' }));
  const player = createAudioPlayer(url);
  return {
    player,
    dispose: () => {
      try { player.remove(); } catch { /* released */ }
      URL.revokeObjectURL(url);
    },
  };
}
