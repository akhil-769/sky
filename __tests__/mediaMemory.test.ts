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
