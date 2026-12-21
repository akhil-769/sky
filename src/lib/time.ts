export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Compact, human duration: 23h, 4m, 12s, 2d. */
export function formatDuration(ms: number): string {
  const v = Math.max(0, ms);
  if (v >= DAY) return `${Math.floor(v / DAY)}d`;
  if (v >= HOUR) return `${Math.floor(v / HOUR)}h`;
  if (v >= MINUTE) return `${Math.floor(v / MINUTE)}m`;
  return `${Math.ceil(v / SECOND)}s`;
}

export function formatAgo(ms: number): string {
  if (ms < 45 * SECOND) return 'now';
  return `${formatDuration(ms)} ago`;
}

/** m:ss for short clips (voice notes). */
export function formatClock(ms: number): string {
  const t = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
