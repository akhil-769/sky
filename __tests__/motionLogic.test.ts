import { createArrivals } from '@/features/messaging/arrivals';
import { isEnding, nextChangeMs } from '@/features/messaging/countdown';
import { freshGhostPrefs, visibleToAnyone } from '@/features/ghost/policy';
import { VIBE_PATTERNS } from '@/features/vibe/patterns';
import { vibeLengthMs, waveLevels } from '@/features/vibe/wave';
import { DAY, HOUR, MINUTE, SECOND, formatDuration } from '@/lib/time';
import { initialState, makeActions } from '@/state/store';
import type { State } from '@/state/types';

describe('a new install', () => {
  it('starts on Midnight, in Space Grotesk, without handwriting', () => {
    expect(initialState().settings).toMatchObject({ theme: 'midnight', displayFont: 'grotesk', cursive: false });
    expect(initialState().restored).toBe(false);
  });
});

describe('message countdown', () => {
  it('wakes exactly when the label changes, never earlier', () => {
    for (const left of [2 * DAY + 5, DAY - 1, 5 * HOUR + 12 * MINUTE, HOUR, 59 * MINUTE + 30 * SECOND, MINUTE, 59_999, 1500, 1]) {
      const wait = nextChangeMs(left);
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(HOUR + 1);
      if (left < DAY && wait < left) {
        expect(formatDuration(left - wait)).not.toBe(formatDuration(left));
        expect(formatDuration(left - wait + 2)).toBe(formatDuration(left));
      }
    }
  });
  it('a day-long message wakes hourly, not every second', () => {
    expect(nextChangeMs(20 * HOUR + 30 * MINUTE)).toBe(30 * MINUTE + 1);
  });
  it('warns in the final tenth, but at least 10 s and at most an hour before', () => {
    const at = (ttlMs: number, left: number) => isEnding({ sentAt: 0, ttlMs }, ttlMs - left);
    expect(at(30 * SECOND, 11 * SECOND)).toBe(false);
    expect(at(30 * SECOND, 10 * SECOND)).toBe(true);
    expect(at(DAY, 61 * MINUTE)).toBe(false);
    expect(at(DAY, 59 * MINUTE)).toBe(true);
  });
});

describe('which messages animate in', () => {
  it('new ones, once; never history', () => {
    const a = createArrivals(['old']);
    expect(a.claim('old', 1000, 1000)).toBe(false);
    expect(a.claim('new', 1000, 1500)).toBe(true);
    expect(a.claim('new', 1000, 1500)).toBe(false); // scrolled away and back
    expect(a.claim('late', 0, 10 * MINUTE)).toBe(false); // caught up after being offline
  });
});

describe('the VIBE drawing', () => {
  it('is as loud as the real timings', () => {
    for (const p of VIBE_PATTERNS) {
      const bars = 30, levels = waveLevels(p.timings, bars);
      const buzz = p.timings.filter((_, i) => i % 2 === 1).reduce((x, y) => x + y, 0);
      expect(levels).toHaveLength(bars);
      const drawn = (levels.reduce((x, y) => x + y, 0) / bars) * vibeLengthMs(p.timings);
      expect(drawn).toBeCloseTo(buzz, 3);
      expect(levels.every((l) => l >= 0 && l <= 1)).toBe(true);
    }
  });
  it('copes with nothing', () => expect(waveLevels([], 4)).toEqual([0, 0, 0, 0]));
});

describe('the ghost', () => {
  it('fills in only when something is really shared', () => {
    const g = freshGhostPrefs();
    expect(visibleToAnyone(g)).toBe(false);
    expect(visibleToAnyone({ ...g, readReceipts: { global: false, perContact: { u_a: false } } })).toBe(false);
    expect(visibleToAnyone({ ...g, readReceipts: { global: false, perContact: { u_a: true } } })).toBe(true);
    expect(visibleToAnyone({ ...g, typing: { global: true, perContact: {} } })).toBe(true);
    expect(visibleToAnyone({ ...g, closeCircle: ['u_a'] })).toBe(true);
  });
});

it('a saved look survives the update: only new installs get the new default', () => {
  let s: State = initialState();
  const a = makeActions((u) => { s = typeof u === 'function' ? u(s) : u; });
  a.hydrate({ v: 1, settings: { ...s.settings, theme: 'nightbloom', displayFont: 'script', cursive: true }, ghost: s.ghost, contacts: [], chats: [], messages: {}, savedLooks: [] });
  expect(s.settings).toMatchObject({ theme: 'nightbloom', displayFont: 'script', cursive: true });
});
