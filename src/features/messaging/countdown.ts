/**
 * Each message keeps its own countdown and wakes only when what it shows would change
 * (hourly, then each minute, then each second), so a chat isn't redrawn every second.
 */
import { useEffect, useState } from 'react';
import { DAY, HOUR, MINUTE, SECOND, formatDuration } from '@/lib/time';
import { remainingFraction, remainingMs } from './expiry';

type Expiring = { sentAt: number; ttlMs: number };

/** How long until the time shown for `left` is out of date. */
export function nextChangeMs(left: number): number {
  const step = left >= HOUR ? HOUR : left >= MINUTE ? MINUTE : SECOND;
  return (left % step) + 1;
}

/** The last stretch of a message's life, when its ring changes colour: the final tenth, but 10 s to 1 h. */
export function isEnding(m: Expiring, now: number): boolean {
  const left = remainingMs(m, now);
  return left <= Math.min(HOUR, Math.max(10 * SECOND, m.ttlMs / 10));
}

export function useCountdown(m: Expiring) {
  const [now, setNow] = useState(() => Date.now());
  const { sentAt, ttlMs } = m;
  useEffect(() => {
    const left = remainingMs({ sentAt, ttlMs }, Date.now());
    if (left <= 0) return;
    const id = setTimeout(() => setNow(Date.now()), Math.min(DAY, nextChangeMs(left)));
    return () => clearTimeout(id);
  }, [now, sentAt, ttlMs]);
  return { label: formatDuration(remainingMs(m, now)), fraction: remainingFraction(m, now), ending: isEnding(m, now) };
}
