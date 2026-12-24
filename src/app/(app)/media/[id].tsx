import React, { useEffect, useRef, useState } from 'react';
import { Image, useWindowDimensions, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useAppState } from '@/state/store';
import { useMessenger } from '@/features/messaging/MessengerProvider';
import { viewLabel } from '@/features/messaging/preview';
import { recall, remember, toDataUri } from '@/features/media/mediaMemory';
import { useScreenProtection, useScreenshotDetection } from '@/features/media/screen';
import { Dots } from '@/ui/components/Dots';
import { IconButton } from '@/ui/components/Button';
import { T } from '@/ui/components/T';

/**
 * Full-screen photo viewer. Decrypts into memory only (no file). For view-limited
 * photos, opening here is what uses a view; the photo is dropped when you leave.
 * Screenshots and recordings are blocked on Android (FLAG_SECURE) while it's open,
 * and reported to the chat where the phone can detect them.
 */
export default function MediaViewer() {
  const { id, chat } = useLocalSearchParams<{ id: string; chat: string }>();
  const state = useAppState();
  const msgr = useMessenger();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const m = (state.messages[chat] ?? []).find((x) => x.id === id);
  const img = m?.kind === 'image' ? m : undefined;
  const limited = !!img?.maxViews;
  const [uri, setUri] = useState<string | undefined>(() => (img && !limited ? recall(img.id) : undefined));
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useScreenProtection(`viewer-${id}`, true);
  useScreenshotDetection(() => { if (chat) msgr.reportScreenshot(chat, 'media'); });

  useEffect(() => {
    if (!img || uri || started.current) return;
    started.current = true;
    msgr.loadImage(img)
      .then((b) => { const u = toDataUri(b); if (!limited) remember(img.id, u); setUri(u); })
      .catch(() => setError(limited ? 'No views left, or it expired. It’s gone from SKY.' : 'Expired or unavailable.'));
  }, [img, uri, limited, msgr]);

  // Expired while open, or deleted by the sender: close.
  useEffect(() => { if (!m) router.back(); }, [m]);

  const close = () => router.back();
  const ratio = img ? img.w / img.h : 1;
  const fitW = Math.min(width, (height - insets.top - insets.bottom - 120) * ratio);

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <StatusBar style="light" />
      <View style={{ paddingTop: insets.top + 6, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <IconButton name="close" label="Close photo" color="#fff" onPress={close} />
        <T v="mono" color="#FFFFFFCC" style={{ flex: 1 }}>
          {limited ? (img?.viewsLeft === 0 ? `${viewLabel(img.maxViews!)} · last view` : `${viewLabel(img!.maxViews!)} · ${img?.viewsLeft ?? '…'} left`) : 'Photo'}
        </T>
      </View>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        {uri ? (
          <Animated.View entering={FadeIn.duration(220)}>
            <Image source={{ uri }} style={{ width: fitW, height: fitW / ratio }} resizeMode="contain" accessibilityLabel="Photo" accessibilityIgnoresInvertColors />
          </Animated.View>
        ) : error ? (
          <T v="body" color="#fff" align="center" style={{ paddingHorizontal: 32 }}>{error}</T>
        ) : (
          <View style={{ alignItems: 'center', gap: 12 }}>
            <Dots color="#fff" />
            <T v="small" color="#FFFFFFAA">Decrypting on your phone…</T>
          </View>
        )}
      </View>
      <T v="small" color="#FFFFFF77" align="center" style={{ paddingHorizontal: 24, paddingBottom: insets.bottom + 14 }}>
        {limited ? 'When it’s used up it’s gone from SKY. A screenshot or another camera can still copy it.' : 'Anyone can photograph a screen. SKY can’t take back copies made outside it.'}
      </T>
    </View>
  );
}
