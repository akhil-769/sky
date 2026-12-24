/** The drawing of a VIBE, worked out from the same timings the phone vibrates with. */

export const vibeLengthMs = (timings: number[]) => timings.reduce((a, b) => a + b, 0);

/**
 * How much of each bar's slice of time is spent buzzing (0 to 1). Timings are
 * [wait, buzz, wait, buzz…] in ms, so odd positions are buzzes.
 */
export function waveLevels(timings: number[], bars: number): number[] {
  const total = vibeLengthMs(timings);
  if (total <= 0 || bars <= 0) return Array.from({ length: Math.max(0, bars) }, () => 0);
  const slice = total / bars;
  return Array.from({ length: bars }, (_, i) => {
    const from = i * slice, to = from + slice;
    let at = 0, buzz = 0;
    timings.forEach((d, j) => {
      if (j % 2 === 1) buzz += Math.max(0, Math.min(to, at + d) - Math.max(from, at));
      at += d;
    });
    return Math.min(1, buzz / slice);
  });
}
