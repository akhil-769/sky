import { forgetAll, recall, remember, toDataUri } from '@/features/media/mediaMemory';

it('makes standard base64 data URIs', () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xfb, 0xef, 0xbe, 0x00]);
  expect(toDataUri(bytes)).toBe(`data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`);
});

it('keeps only the most recent photos', () => {
  forgetAll();
  for (let i = 0; i < 30; i++) remember(`m${i}`, `u${i}`);
  expect(recall('m0')).toBeUndefined();
  expect(recall('m29')).toBe('u29');
  forgetAll();
  expect(recall('m29')).toBeUndefined();
});

it('caps the total size, not just the count', () => {
  const { memoryUse } = jest.requireActual('@/features/media/mediaMemory') as typeof import('@/features/media/mediaMemory');
  forgetAll();
  const big = 'x'.repeat(10_000_000);
  for (let i = 0; i < 5; i++) remember(`b${i}`, big + i);
  expect(memoryUse().chars).toBeLessThanOrEqual(32_000_000);
  expect(recall('b0')).toBeUndefined();
  expect(recall('b4')).toBeDefined();
  remember('b4', 'small'); // replacing an entry frees its old size
  expect(memoryUse().chars).toBeLessThan(31_000_000);
  forgetAll();
  expect(memoryUse()).toEqual({ items: 0, chars: 0 });
});

it('forgets media whose message is gone', () => {
  const { keepOnly } = jest.requireActual('@/features/media/mediaMemory') as typeof import('@/features/media/mediaMemory');
  forgetAll();
  remember('a', 'u1'); remember('b', 'u2'); remember('c', 'u3');
  keepOnly(new Set(['b']));
  expect([recall('a'), recall('b'), recall('c')]).toEqual([undefined, 'u2', undefined]);
});
