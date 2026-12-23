import { cleanAlias, parsePrefs, parseStyle } from '@/features/messaging/prefs';
import { decodeWire, encodeWire, type Wire } from '@/features/messaging/protocol';
import { strToU8 } from '@/features/messaging/utf8';

describe('Alias Mode prefs (synced to my own devices only)', () => {
  it('cleans aliases', () => {
    expect(cleanAlias('  @chaos  ')).toBe('chaos');
    expect(cleanAlias('a\u202eb\u200bc\u0007')).toBe('abc'); // bidi overrides, zero-width, control
    expect(cleanAlias('x'.repeat(40))).toHaveLength(24);
  });

  it('accepts only known style values', () => {
    expect(parseStyle({ personality: 'midnight', font: 'caveat', wallpaper: 'hearts', textSize: 2, effect: 'bounce', mineColor: '#FF00AA' }))
      .toEqual({ personality: 'midnight', font: 'caveat', wallpaper: 'hearts', textSize: 2, effect: 'bounce', mineColor: '#FF00AA' });
    expect(parseStyle({ wallpaper: 'default' })).toEqual({ wallpaper: 'default' });
    for (const bad of [{ personality: 'evil' }, { font: '__proto__' }, { textSize: 9 }, { effect: 'explode' }, { mineColor: 'red' }, { locked: true }, { unread: 5 }, [], null]) {
      expect(parseStyle(bad)).toBeNull();
    }
  });

  it('parses alias, style and mute; refuses junk', () => {
    expect(parsePrefs({ alias: '@mystery', muted: true })).toEqual({ alias: 'mystery', muted: true });
    expect(parsePrefs({ alias: null })).toEqual({ alias: null });
    expect(parsePrefs({ alias: '   ' })).toEqual({ alias: null });
    expect(parsePrefs({})).toBeNull();
    expect(parsePrefs({ alias: 5 })).toBeNull();
    expect(parsePrefs({ muted: 'yes' })).toBeNull();
    expect(parsePrefs({ style: { locked: false } })).toBeNull(); // chat lock is not something a sync can change
  });

  it('travels only inside a sync, never on its own', () => {
    const inner = { v: 1, t: 'prefs', alias: 'chaos', style: { personality: 'cyber' } } as const;
    const w: Wire = { v: 1, t: 'sync', to: 'alex', w: inner };
    expect(decodeWire(encodeWire(w))).toEqual(w);
    expect(decodeWire(strToU8(JSON.stringify(inner)))).toBeNull(); // someone else can't rename people on my phone
  });
});

describe('duo sticker consent (§33)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { duoCanSend, duoCanReceive } = require('@/features/messaging/prefs') as typeof import('@/features/messaging/prefs');
  it('sending needs both people to allow it', () => {
    expect(duoCanSend(undefined)).toBe(false);
    expect(duoCanSend({})).toBe(false);
    expect(duoCanSend({ duo: { mine: true, theirs: false } })).toBe(false);
    expect(duoCanSend({ duo: { mine: false, theirs: true } })).toBe(false);
    expect(duoCanSend({ duo: { mine: true, theirs: true } })).toBe(true);
  });
  it('receiving needs my consent, whatever the sender claims', () => {
    expect(duoCanReceive(undefined)).toBe(false);
    expect(duoCanReceive({ duo: { mine: false, theirs: true } })).toBe(false);
    expect(duoCanReceive({ duo: { mine: true, theirs: false } })).toBe(true);
  });
});
