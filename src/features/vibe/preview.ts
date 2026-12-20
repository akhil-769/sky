import { Platform, Vibration } from 'react-native';
import * as Haptics from 'expo-haptics';

/**
 * LOCAL preview on the sender's own phone. This is not a remote Vibe:
 * remote delivery goes over FCM/APNs push (Phase 8).
 * iOS can't play arbitrary patterns from JS, so it gets a short haptic sequence.
 */
export function previewPattern(timings: number[]) {
  if (!timings.length) return;
  if (Platform.OS === 'ios') {
    let t = 0;
    for (let i = 1; i < timings.length; i += 2) {
      t += timings[i - 1] ?? 0;
      setTimeout(() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {}); }, t);
      t += timings[i] ?? 0;
    }
    return;
  }
  try { Vibration.vibrate(timings); } catch { /* web without vibration support */ }
}
