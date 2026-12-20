/**
 * Remote Vibe patterns and client-side consent checks.
 *
 * The client check is ONLY for UX (to grey out the button). Phase 8 enforces
 * every rule again on the server before a push is ever sent: mutual opt-in,
 * audience setting, block list, cooldown and flood limits.
 *
 * Timings follow Android's Vibration pattern format: [wait, buzz, wait, buzz…] in ms.
 * iOS cannot play custom remote patterns; it gets the standard notification haptic.
 */
export type VibePatternId = 'single' | 'double' | 'triple' | 'heartbeat' | 'long' | 'custom';

export const VIBE_PATTERNS: { id: VibePatternId; label: string; timings: number[] }[] = [
  { id: 'single', label: 'Single', timings: [0, 180] },
  { id: 'double', label: 'Double', timings: [0, 140, 120, 140] },
  { id: 'triple', label: 'Triple', timings: [0, 110, 100, 110, 100, 110] },
  { id: 'heartbeat', label: 'Heartbeat', timings: [0, 90, 90, 160, 520, 90, 90, 160] },
  { id: 'long', label: 'Long', timings: [0, 900] },
  { id: 'custom', label: 'Custom', timings: [] },
];

export const VIBE_COOLDOWN_MS = 30_000;
export const CUSTOM_MAX_PULSES = 8;
export const CUSTOM_MAX_TOTAL_MS = 4_000;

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

/** Turn recorded tap durations into a bounded, valid pattern. */
export function buildCustomPattern(pulses: { gap: number; buzz: number }[]): number[] {
  const out: number[] = [];
  let total = 0;
  for (const p of pulses.slice(0, CUSTOM_MAX_PULSES)) {
    const gap = Math.min(800, Math.max(out.length ? 60 : 0, Math.round(p.gap)));
    const buzz = Math.min(800, Math.max(40, Math.round(p.buzz)));
    if (total + gap + buzz > CUSTOM_MAX_TOTAL_MS) break;
    out.push(gap, buzz);
    total += gap + buzz;
  }
  return out;
}
