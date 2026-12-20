/// <reference types="jest" />
import { randomBytes } from 'crypto';
import { encodeCrockford, normalizeCrockford } from '@/lib/base32';
import { randomInt } from '@/lib/random';
import { validateUsername } from '@/features/identity/username';
import {
  generateRecoveryKey, RECOVERY_KEY_ENTROPY_BITS, generatePairingCode, isPairingCodeExpired,
  parsePairingCode, PAIRING_CODE_TTL_MS, generateSkyIdPreview,
} from '@/features/identity/codes';
import { DEFAULT_TTL_MS, isExpired, pruneExpired, remainingFraction, clampCustomTtl, CUSTOM_TTL_MAX_MS } from '@/features/messaging/expiry';
import { GHOST_DEFAULTS, freshGhostPrefs, canSeeReadReceipt, canSeeTyping, canSeeActiveStatus } from '@/features/ghost/policy';
import { canSendVibe, buildCustomPattern, VIBE_COOLDOWN_MS, CUSTOM_MAX_TOTAL_MS, type VibeCheckInput } from '@/features/vibe/patterns';
import { DEFAULT_AVATAR, randomizeAvatar, sanitizeAvatar } from '@/features/avatar/config';
import { HOUR, SECOND } from '@/lib/time';

const rng = (n: number) => new Uint8Array(randomBytes(n));

// eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories can't use imports
jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(require('crypto').randomBytes(n)) }));

describe('base32', () => {
  it('encodes known vectors', () => {
    expect(encodeCrockford(new Uint8Array([0xff]))).toBe('ZW');
    expect(encodeCrockford(new Uint8Array([0, 0, 0, 0, 0]))).toBe('00000000');
  });
  it('normalises confusable characters', () => {
    expect(normalizeCrockford('oil-lo')).toBe('01110');
  });
  it('randomInt stays in range and is roughly uniform', () => {
    const counts = [0, 0, 0];
    for (let i = 0; i < 3000; i++) counts[randomInt(3, rng)]!++;
    counts.forEach((c) => expect(c).toBeGreaterThan(850));
  });
});

describe('username', () => {
  it.each(['alex.wav', 'mira_k', 'abc', 'a1b2c3'])('accepts %s', (u) => expect(validateUsername(u).ok).toBe(true));
  it.each(['ab', '1alex', 'alex.', 'al..ex', 'al ex', 'ALEX!', 'admin', 'S.K.Y', 'x'.repeat(21)])('rejects %s', (u) =>
    expect(validateUsername(u).ok).toBe(false));
  it('normalises @ and case', () => expect(validateUsername('@Alex.Wav')).toEqual({ ok: true, normalized: 'alex.wav' }));
});

describe('identity codes', () => {
  it('recovery key has ≥128 bits and correct shape', () => {
    expect(RECOVERY_KEY_ENTROPY_BITS).toBeGreaterThanOrEqual(128);
    const k = generateRecoveryKey(rng);
    expect(k).toMatch(/^([0-9A-HJKMNP-TV-Z]{4} ){7}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(generateRecoveryKey(rng)).not.toBe(k);
  });
  it('SKY ID preview shape', () => expect(generateSkyIdPreview(rng)).toMatch(/^SKY-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/));
  it('pairing codes expire after 5 minutes', () => {
    const c = generatePairingCode(rng, 1000);
    expect(c.code).toHaveLength(8);
    expect(isPairingCodeExpired(c, 1000 + PAIRING_CODE_TTL_MS - 1)).toBe(false);
    expect(isPairingCodeExpired(c, 1000 + PAIRING_CODE_TTL_MS)).toBe(true);
  });
  it('parses pairing input leniently and rejects junk', () => {
    expect(parsePairingCode('k7q2-9xmd')).toBe('K7Q29XMD');
    expect(parsePairingCode('k7q2')).toBeNull();
    expect(parsePairingCode('K7Q2-9XM!')).toBeNull();
  });
});

describe('expiry', () => {
  const msg = { sentAt: 0, ttlMs: DEFAULT_TTL_MS };
  it('defaults to 24h', () => expect(DEFAULT_TTL_MS).toBe(24 * HOUR));
  it('counts from send time only', () => {
    expect(isExpired(msg, 24 * HOUR - 1)).toBe(false);
    expect(isExpired(msg, 24 * HOUR)).toBe(true);
  });
  it('prunes expired and keeps identity when nothing changed', () => {
    const list = [msg, { sentAt: 10 * HOUR, ttlMs: 10 * SECOND }];
    expect(pruneExpired(list, HOUR)).toBe(list);
    expect(pruneExpired(list, 11 * HOUR)).toHaveLength(1);
    expect(pruneExpired(list, 25 * HOUR)).toHaveLength(0);
  });
  it('fraction is bounded', () => {
    expect(remainingFraction(msg, -5)).toBe(1);
    expect(remainingFraction(msg, 12 * HOUR)).toBeCloseTo(0.5);
    expect(remainingFraction(msg, 99 * HOUR)).toBe(0);
  });
  it('clamps custom timers', () => {
    expect(clampCustomTtl(1)).toBe(5 * SECOND);
    expect(clampCustomTtl(1e15)).toBe(CUSTOM_TTL_MAX_MS);
    expect(clampCustomTtl(NaN)).toBe(DEFAULT_TTL_MS);
  });
});

describe('ghost mode policy', () => {
  const party = (id: string) => ({ id, prefs: freshGhostPrefs() });
  it('defaults hide everything', () => {
    const a = party('a'), b = party('b');
    expect(GHOST_DEFAULTS.readReceipts.global).toBe(false);
    expect(canSeeReadReceipt(a, b)).toBe(false);
    expect(canSeeTyping(a, b)).toBe(false);
    expect(canSeeActiveStatus(a, b)).toBe(false);
  });
  it('read receipts and typing require BOTH sides', () => {
    const a = party('a'), b = party('b');
    b.prefs.readReceipts.global = true;
    expect(canSeeReadReceipt(a, b)).toBe(false); // a has not opted in
    a.prefs.readReceipts.perContact.b = true;
    expect(canSeeReadReceipt(a, b)).toBe(true);
    expect(canSeeReadReceipt(b, a)).toBe(true);
    b.prefs.typing.global = true;
    expect(canSeeTyping(a, b)).toBe(false);
  });
  it('per-contact off overrides global on', () => {
    const a = party('a'), b = party('b');
    a.prefs.readReceipts.global = true; b.prefs.readReceipts.global = true;
    b.prefs.readReceipts.perContact.a = false;
    expect(canSeeReadReceipt(a, b)).toBe(false);
  });
  it('active status only via the subject’s Close Circle; viewer cannot force it', () => {
    const a = party('a'), b = party('b');
    a.prefs.closeCircle.push('b'); // a choosing b does NOT let a see b
    expect(canSeeActiveStatus(a, b)).toBe(false);
    expect(canSeeActiveStatus(b, a)).toBe(true);
  });
});

describe('remote vibe consent', () => {
  const ok: VibeCheckInput = {
    senderEnabledForRecipient: true, recipientEnabledForSender: true, recipientAudience: 'friends',
    areFriends: true, blocked: false, recipientMutedSender: false, lastSentAt: null, now: 100_000,
  };
  it('allows with mutual opt-in', () => expect(canSendVibe(ok).ok).toBe(true));
  it.each<[string, Partial<VibeCheckInput>]>([
    ['blocked', { blocked: true }],
    ['nobody', { recipientAudience: 'nobody' }],
    ['friends only', { areFriends: false }],
    ['sender off', { senderEnabledForRecipient: false }],
    ['recipient off', { recipientEnabledForSender: false }],
    ['muted', { recipientMutedSender: true }],
    ['cooldown', { lastSentAt: 100_000 - VIBE_COOLDOWN_MS + 1 }],
  ])('blocks when %s', (_n, patch) => expect(canSendVibe({ ...ok, ...patch }).ok).toBe(false));
  it('custom patterns are bounded', () => {
    const p = buildCustomPattern(Array.from({ length: 20 }, () => ({ gap: 5000, buzz: 5000 })));
    expect(p.reduce((s, v) => s + v, 0)).toBeLessThanOrEqual(CUSTOM_MAX_TOTAL_MS);
    expect(p.length % 2).toBe(0);
  });
});

describe('avatar', () => {
  it('sanitises hostile input', () => {
    const s = sanitizeAvatar({ hair: '<script>', skin: 999, outfit: 'kurta', __proto__: { x: 1 }, accessories: { bindi: 'yes' } });
    expect(s.hair).toBe(DEFAULT_AVATAR.hair);
    expect(s.skin).toBe(DEFAULT_AVATAR.skin);
    expect(s.outfit).toBe('kurta');
    expect(s.accessories.bindi).toBe(false);
    expect(sanitizeAvatar(null)).toEqual(DEFAULT_AVATAR);
  });
  it('randomise never removes religious headwear or mobility/hearing aids', () => {
    const base = { ...DEFAULT_AVATAR, headwear: 'hijab' as const, wheelchair: true, accessories: { ...DEFAULT_AVATAR.accessories, hearingAid: true } };
    for (let i = 0; i < 50; i++) {
      const r = randomizeAvatar(base, rng);
      expect(r.headwear).toBe('hijab');
      expect(r.wheelchair).toBe(true);
      expect(r.accessories.hearingAid).toBe(true);
    }
  });
  it('randomise never assigns religious headwear', () => {
    for (let i = 0; i < 100; i++) expect(['hijab', 'turban']).not.toContain(randomizeAvatar(DEFAULT_AVATAR, rng).headwear);
  });
});
