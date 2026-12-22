/**
 * Screen protection and screenshot detection, as far as each platform allows.
 * - Android: FLAG_SECURE blocks screenshots, recordings and the recents thumbnail
 *   while a protected screen is open. Screenshot *detection* needs Android 14+
 *   (the system callback, no prompt); older versions would need storage access,
 *   which SKY never asks for, so there it isn't available.
 * - iOS: screenshots can't be blocked, only detected; the app-switcher snapshot
 *   is blurred.
 * - Nothing can stop another camera photographing the screen.
 * All calls are best effort: where unsupported (web, old phones) they do nothing.
 */
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import * as ScreenCapture from 'expo-screen-capture';

const native = Platform.OS === 'ios' || Platform.OS === 'android';

/** Block screenshots and recordings (Android) while `on`. */
export function useScreenProtection(key: string, on: boolean) {
  useEffect(() => {
    if (!native || !on) return;
    ScreenCapture.preventScreenCaptureAsync(key).catch(() => {});
    return () => { ScreenCapture.allowScreenCaptureAsync(key).catch(() => {}); };
  }, [key, on]);
}

/** Call `cb` when a screenshot is taken while mounted (iOS; Android 14+). */
export function useScreenshotDetection(cb: () => void) {
  const latest = useRef(cb);
  useEffect(() => { latest.current = cb; }, [cb]);
  useEffect(() => {
    if (!native) return;
    let sub: { remove(): void } | null = null;
    try { sub = ScreenCapture.addScreenshotListener(() => latest.current()); } catch { /* unsupported */ }
    return () => sub?.remove();
  }, []);
}

/** iOS: blur what the app switcher shows. Called once at start. */
export function protectAppSwitcher() {
  if (Platform.OS !== 'ios') return;
  ScreenCapture.enableAppSwitcherProtectionAsync(0.9).catch(() => {});
}
