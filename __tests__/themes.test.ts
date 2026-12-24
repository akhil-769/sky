import { APP_THEMES, BUBBLE_COLOURS, contrast, PERSONALITIES, personalityById, withBubble } from '@/ui/theme/themes';
import { CURSIVE_TYPE, fonts, typeScale } from '@/ui/theme/tokens';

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

describe('every look is readable', () => {
  for (const t of Object.values(APP_THEMES)) {
    it(`theme ${t.id}`, () => {
      const pairs: [string, string][] = [[t.text, t.bg], [t.textMuted, t.bg], [t.textMuted, t.surface], [t.textMuted, t.surfaceAlt], [t.onAccent, t.accent], [t.onAccent2, t.accent2], [t.accentText, t.bg], [t.danger, t.bg]];
      for (const [fg, bg] of pairs) expect([fg, bg, contrast(fg, bg) >= 4.5]).toEqual([fg, bg, true]);
    });
  }
  for (const p of PERSONALITIES) {
    it(`chat style ${p.id}`, () => {
      const pairs: [string, string][] = [[p.onMine, p.mine], [p.onTheirs, p.theirs], [p.meta, p.bg], [p.quiet, p.theirs], [p.onField, p.field], [p.quietField, p.field], [p.onAccent, p.accent], [p.accentText, p.bg]];
      for (const [fg, bg] of pairs) expect([fg, bg, contrast(fg, bg) >= 4.5]).toEqual([fg, bg, true]);
    });
  }
});

it('codes keep their own lettering in every font setting', () => {
  expect(typeScale.code.fontFamily).toBe(fonts.displayMedium);
  expect(Object.keys(CURSIVE_TYPE)).not.toContain('code');
});
