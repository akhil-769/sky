import { addDecoy, createLock, lockoutAfter, openLock, parseLockRecord, recordFailure, removeDecoy, rewrapReal, waitLeft, NO_ATTEMPTS } from '@/features/lock/lockKeys';

jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n)) }));
const rng = (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n));
// Real profile (19 MiB, t=2): slow but it is what ships, so it is what's tested.
jest.setTimeout(60_000);

describe('lock keys', () => {
  it('the right PIN opens the real space; a wrong one opens nothing', async () => {
    const { record, keys } = await createLock('123456', rng);
    const open = await openLock(record, '123456');
    expect(open?.space).toBe('real');
    expect(Buffer.from(open!.secretKey).equals(Buffer.from(keys.secretKey))).toBe(true);
    expect(await openLock(record, '123457')).toBeNull();
    expect(await openLock(record, '12345')).toBeNull();
  });

  it('never stores the PIN or anything shaped like it', async () => {
    const { record } = await createLock('482913', rng);
    const json = JSON.stringify(record);
    expect(json).not.toContain('482913');
    expect(parseLockRecord(json)).toEqual(record);
  });

  it('decoy PIN opens only the decoy space, whose keys are unrelated', async () => {
    const { record, keys: real } = await createLock('111111', rng);
    const { record: withDecoy, keys: decoy } = await addDecoy(record, '222222', rng);
    const d = await openLock(withDecoy, '222222');
    expect(d?.space).toBe('decoy');
    expect(Buffer.from(d!.secretKey).equals(Buffer.from(real.secretKey))).toBe(false);
    expect(Buffer.from(d!.secretKey).equals(Buffer.from(decoy.secretKey))).toBe(true);
    expect((await openLock(withDecoy, '111111'))?.space).toBe('real');
    await expect(addDecoy(record, '111111', rng)).rejects.toThrow('same_as_real');
    expect(removeDecoy(withDecoy).decoy).toBeUndefined();
  });

  it('changing the real PIN keeps the same keys and leaves the decoy PIN working', async () => {
    const { record, keys } = await createLock('111111', rng);
    const { record: r2 } = await addDecoy(record, '222222', rng);
    const r3 = await rewrapReal(r2, keys, '333333', rng);
    expect(await openLock(r3, '111111')).toBeNull();
    const o = await openLock(r3, '333333');
    expect(Buffer.from(o!.secretKey).equals(Buffer.from(keys.secretKey))).toBe(true);
    expect((await openLock(r3, '222222'))?.space).toBe('decoy');
    await expect(rewrapReal(r3, keys, '222222', rng)).rejects.toThrow('same_as_decoy');
  });

  it('refuses tampered or weakened records', async () => {
    const { record } = await createLock('123456', rng);
    expect(parseLockRecord(JSON.stringify({ ...record, kdf: { m: 1024, t: 1, p: 1 } }))).toBeNull();
    expect(parseLockRecord('{"v":2}')).toBeNull();
    expect(parseLockRecord('nope')).toBeNull();
    // A swapped public key (someone redirecting new locked content) is refused.
    const other = await createLock('123456', rng);
    expect(await openLock({ ...record, real: { ...record.real, pub: other.record.real.pub } }, '123456')).toBeNull();
  });
});

describe('lockout', () => {
  it('four free tries, then escalating waits capped at a day', () => {
    expect([1, 2, 3, 4].map(lockoutAfter)).toEqual([0, 0, 0, 0]);
    expect([5, 6, 7, 8, 9].map(lockoutAfter)).toEqual([30_000, 60_000, 300_000, 900_000, 3_600_000]);
    expect(lockoutAfter(10)).toBe(7_200_000);
    expect(lockoutAfter(40)).toBe(86_400_000);
    let a = NO_ATTEMPTS;
    for (let i = 0; i < 5; i++) a = recordFailure(a, 1000);
    expect(waitLeft(a, 1000)).toBe(30_000);
    expect(waitLeft(a, 40_000)).toBe(0);
  });
});
