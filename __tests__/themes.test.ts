import { BUBBLE_COLOURS, contrast, personalityById, withBubble } from '@/ui/theme/themes';

it('every bubble colour gets text with at least 4.5:1 contrast', () => {
  for (const c of BUBBLE_COLOURS) {
    const p = withBubble(personalityById('midnight'), c);
    expect(p.mine).toBe(c);
    expect(contrast(p.mine, p.onMine)).toBeGreaterThanOrEqual(4.5);
  }
});

it('ignores anything that is not a colour', () => {
  const base = personalityById('midnight');
  expect(withBubble(base, 'url(evil)')).toBe(base);
  expect(withBubble(base, undefined)).toBe(base);
});
