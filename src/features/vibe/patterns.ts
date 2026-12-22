/**
 * Remote Vibe patterns and client-side consent checks.
 *
 * The client check is ONLY for UX (to grey out the button). Phase 8 enforces
 * every rule again on the server before a push is ever sent: mutual opt-in,
 * audience setting, block list, cooldown and flood limits.
 *
 * Timings follow Android's Vibration pattern format: [wait, buzz, wait, buzz…] in ms.
 * iOS cannot play custom remote patterns; it gets the standard notification haptic.
 * No custom rhythms: Android plays a VIBE through a notification channel, which has a
 * fixed rhythm (and that's what lets Do Not Disturb and the person's settings apply).
 */
import { VIBE_LABELS, VIBE_PATTERNS as ALL_PATTERNS, VIBE_TIMINGS, type VibePattern } from '@/features/push/pushPayload';

export type VibePatternId = VibePattern;

/** The five patterns SKY can deliver (same timings as the Android channels). */
export const VIBE_PATTERNS: { id: VibePatternId; label: string; timings: number[] }[] =
  ALL_PATTERNS.map((id) => ({ id, label: VIBE_LABELS[id], timings: VIBE_TIMINGS[id] }));

export const VIBE_COOLDOWN_MS = 30_000;

export type VibeAudience = 'everyone' | 'friends' | 'nobody';

export type VibeCheckInput = {
  /** Has the sender turned Vibes on for this person? */
  senderEnabledForRecipient: boolean;
  /** Has the recipient turned Vibes on for the sender? */
  recipientEnabledForSender: boolean;
  recipientAudience: VibeAudience;
  areFriends: boolean;
  blocked: boolean;
  recipientMutedSender: boolean;
  lastSentAt: number | null;
  now: number;
};

export type VibeCheck = { ok: true } | { ok: false; reason: string; retryInMs?: number };

export function canSendVibe(i: VibeCheckInput): VibeCheck {
  if (i.blocked) return { ok: false, reason: 'Vibes are unavailable for this chat.' };
  if (i.recipientAudience === 'nobody') return { ok: false, reason: 'They don’t accept Vibes.' };
  if (i.recipientAudience === 'friends' && !i.areFriends) return { ok: false, reason: 'They only accept Vibes from friends.' };
  if (!i.senderEnabledForRecipient) return { ok: false, reason: 'Turn on Vibes for this person first.' };
  if (!i.recipientEnabledForSender) return { ok: false, reason: 'Vibes need both of you to opt in. They haven’t yet.' };
  if (i.recipientMutedSender) return { ok: false, reason: 'They don’t accept Vibes from you right now.' };
  if (i.lastSentAt !== null && i.now - i.lastSentAt < VIBE_COOLDOWN_MS) {
    const retryInMs = VIBE_COOLDOWN_MS - (i.now - i.lastSentAt);
    return { ok: false, reason: 'Cooldown — give it a moment.', retryInMs };
  }
  return { ok: true };
}

