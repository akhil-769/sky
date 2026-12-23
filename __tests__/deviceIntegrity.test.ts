import { summarise } from '@/features/device/integrity';

describe('device integrity wording (ADR-027)', () => {
  it('no signals is clear; a missing answer is unknown, never "safe"', () => {
    expect(summarise([])).toEqual({ state: 'clear' });
    expect(summarise(null)).toEqual({ state: 'unknown' });
    expect(summarise(undefined)).toEqual({ state: 'unknown' });
  });

  it('names what was found and says it is a hint, without claiming the phone is compromised', () => {
    const r = summarise(['magisk', 'su_binary', 'magisk']);
    expect(r.state).toBe('warning');
    if (r.state !== 'warning') return;
    expect(r.signals).toEqual(['magisk', 'su_binary']);
    expect(r.title).toBe('This phone looks rooted or jailbroken');
    expect(r.body).toContain('Magisk');
    expect(r.body).toContain('hints, not proof');
    expect(r.body).toContain('SKY still works');
  });

  it('a hooking tool gets its own headline', () => {
    const r = summarise(['hooking_framework']);
    expect(r.state === 'warning' && r.title).toBe('Something is hooked into SKY');
  });

  it('unknown or malformed signal names are ignored', () => {
    expect(summarise(['made_up', 42, null] as unknown[])).toEqual({ state: 'clear' });
  });
});
