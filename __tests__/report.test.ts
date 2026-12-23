import { EVIDENCE_MAX, REPORT_REASONS, buildEvidence } from '@/features/safety/report';

const recent = [
  { id: 'a', text: 'Ann: hello' },
  { id: 'b', text: 'Ann: buy   my\ncoins' },
  { id: 'c', text: 'Ann: last one' },
];

describe('report evidence (only what the reporter picked)', () => {
  it('nothing picked means no evidence field at all', () => {
    expect(buildEvidence(recent, [])).toBeUndefined();
    expect(buildEvidence(recent, ['zzz'])).toBeUndefined();
  });

  it('keeps chat order, not pick order, and flattens each message to one line', () => {
    expect(buildEvidence(recent, ['c', 'b'])).toBe('Ann: buy my coins\nAnn: last one');
  });

  it('never exceeds the server limit and cuts at a message boundary', () => {
    const big = Array.from({ length: 30 }, (_, i) => ({ id: String(i), text: 'x'.repeat(1000) }));
    const out = buildEvidence(big, big.map((m) => m.id))!;
    expect([...out].length).toBeLessThanOrEqual(EVIDENCE_MAX);
    expect(out.split('\n').every((l) => l.length === 1000)).toBe(true);
    const one = buildEvidence([{ id: 'z', text: '😀'.repeat(EVIDENCE_MAX + 5) }], ['z'])!;
    expect([...one].length).toBe(EVIDENCE_MAX);
  });

  it('reasons match the server allow-list', () => {
    expect(REPORT_REASONS.map((r) => r.value).sort()).toEqual(['abuse', 'harassment', 'illegal', 'impersonation', 'other', 'spam']);
  });
});
