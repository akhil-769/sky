import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Image } from 'expo-image';
import { useSession } from '@/features/identity/session';
import { ApiError } from '@/net/api';
import { Dots } from '@/ui/components/Dots';
import { Field } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import { GIF_ATTRIBUTION, fetchGif, searchGifs, type GifResult } from './gifs';
import { toDataUri } from './mediaMemory';

/**
 * Search (or trending) through SKY's proxy. Previews are fetched through the proxy
 * too and shown from memory; nothing is cached on disk (`cachePolicy="none"`).
 */
export function GifPicker({ ink, muted, onPick, animate, height = 230 }: { ink: string; muted: string; onPick: (g: GifResult) => void; animate: boolean; height?: number }) {
  const session = useSession();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<GifResult[] | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [state, setState] = useState<'idle' | 'loading' | 'off' | 'error'>('idle');
  const gen = useRef(0);
  const alive = useRef(true);

  const run = useCallback(async (words: string) => {
    const my = ++gen.current;
    try {
      const token = await session.token();
      if ((my !== gen.current || !alive.current)) return;
      setState('loading');
      const r = await searchGifs(token, words);
      if ((my !== gen.current || !alive.current)) return;
      setResults(r); setPreviews({}); setState('idle');
      // A few at a time, newest search only.
      const queue = [...r];
      const worker = async () => {
        for (let g = queue.shift(); g; g = queue.shift()) {
          try {
            const { bytes, mime } = await fetchGif(token, g.preview);
            if ((my !== gen.current || !alive.current)) return;
            const id = g.id; const uri = toDataUri(bytes, mime);
            setPreviews((p) => ({ ...p, [id]: uri }));
          } catch { /* skip this one */ }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    } catch (e) {
      if ((my !== gen.current || !alive.current)) return;
      setState(e instanceof ApiError && e.code === 'gifs_not_configured' ? 'off' : 'error');
    }
  }, [session]);

  // Trending at once, then search as you type (debounced). Leaving drops late results.
  useEffect(() => {
    const t = setTimeout(() => run(q), q.trim() ? 450 : 0);
    return () => clearTimeout(t);
  }, [q, run]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  return (
    <View style={{ gap: 8 }}>
      <Field value={q} onChangeText={setQ} placeholder="Search GIFs" maxLength={50} accessibilityLabel="Search GIFs" />
      {state === 'off' ? <T v="small" color={muted}>GIF search isn’t set up on this server yet.</T>
        : state === 'error' ? <T v="small" color={muted}>Couldn’t reach GIF search. Try again in a moment.</T> : null}
      <ScrollView style={{ maxHeight: height }} contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {state === 'loading' && !results ? <Dots color={ink} /> : null}
        {(results ?? []).map((g) => (
          <Press key={g.id} onPress={() => onPick(g)} accessibilityLabel={`GIF ${g.title || g.id}. Tap to send`} style={{ width: '31.5%', aspectRatio: g.w / g.h, borderRadius: 10, overflow: 'hidden', backgroundColor: ink + '22' }}>
            {previews[g.id] ? <Image source={{ uri: previews[g.id] }} style={{ flex: 1 }} contentFit="cover" cachePolicy="none" autoplay={animate} accessibilityIgnoresInvertColors /> : null}
          </Press>
        ))}
      </ScrollView>
      <T v="label" color={muted} align="right">{GIF_ATTRIBUTION} · your searches go through SKY, not to them</T>
    </View>
  );
}
