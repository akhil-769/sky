import { DAY, HOUR, MINUTE, SECOND } from '@/lib/time';

export const DEFAULT_TTL_MS = 24 * HOUR;

export const EXPIRY_PRESETS: { label: string; ms: number }[] = [
  { label: '10s', ms: 10 * SECOND },
  { label: '30s', ms: 30 * SECOND },
  { label: '1 min', ms: MINUTE },
  { label: '1 h', ms: HOUR },
  { label: '6 h', ms: 6 * HOUR },
  { label: '12 h', ms: 12 * HOUR },
  { label: '24 h', ms: 24 * HOUR },
];

export const CUSTOM_TTL_MIN_MS = 5 * SECOND;
export const CUSTOM_TTL_MAX_MS = 7 * DAY;

export function clampCustomTtl(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_TTL_MS;
  return Math.min(CUSTOM_TTL_MAX_MS, Math.max(CUSTOM_TTL_MIN_MS, Math.round(ms)));
}

type Expiring = { sentAt: number; ttlMs: number };

/** Fixed at send time. There is deliberately no "readAt" input. */
export const expiresAt = (m: Expiring) => m.sentAt + m.ttlMs;
export const isExpired = (m: Expiring, now: number) => now >= expiresAt(m);
export const remainingMs = (m: Expiring, now: number) => Math.max(0, expiresAt(m) - now);

/** 1 → just sent, 0 → gone. Used for the expiry ring on bubbles. */
export function remainingFraction(m: Expiring, now: number): number {
  if (m.ttlMs <= 0) return 0;
  return Math.min(1, Math.max(0, remainingMs(m, now) / m.ttlMs));
}

/**
 * Local cleanup. Returns the same array instance when nothing expired so
 * React state updates can be skipped cheaply.
 */
export function pruneExpired<T extends Expiring>(items: T[], now: number): T[] {
  const kept = items.filter((m) => !isExpired(m, now));
  return kept.length === items.length ? items : kept;
}

export function ttlLabel(ms: number): string {
  const preset = EXPIRY_PRESETS.find((p) => p.ms === ms);
  if (preset) return preset.label;
  if (ms >= DAY) return `${Math.round(ms / DAY)} d`;
  if (ms >= HOUR) return `${Math.round(ms / HOUR)} h`;
  if (ms >= MINUTE) return `${Math.round(ms / MINUTE)} min`;
  return `${Math.round(ms / SECOND)}s`;
}
