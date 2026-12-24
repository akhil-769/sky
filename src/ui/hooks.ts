import { useEffect, useState } from 'react';

/** Re-render on an interval for countdowns. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** The time, refreshed only when the next of these moments passes (so nothing ticks while nothing is pending). */
export function useNowUntil(deadlines: number[]): number {
  const [now, setNow] = useState(() => Date.now());
  const key = deadlines.join();
  useEffect(() => {
    const next = Math.min(...key.split(',').map(Number).filter((d) => d > now));
    if (!Number.isFinite(next)) return;
    const id = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 5);
    return () => clearTimeout(id);
  }, [key, now]);
  return now;
}
