/**
 * Which messages may animate in: only ones that turned up while the chat was open, only
 * once, and only if they're recent. History, and rows that scroll back into view, just appear.
 */
export type Arrivals = { claim: (id: string, sentAt: number, now: number) => boolean };

const RECENT_MS = 60_000;

export function createArrivals(alreadyHere: string[]): Arrivals {
  const seen = new Set(alreadyHere);
  return {
    claim(id, sentAt, now) {
      if (seen.has(id)) return false;
      seen.add(id);
      return Math.abs(now - sentAt) < RECENT_MS;
    },
  };
}
