import { decodeWire, encodeWire } from '@/features/messaging/protocol';
import { strToU8 } from '@/features/messaging/utf8';

const h = { epoch: 12, root: 'R'.repeat(43), signature: 's'.repeat(86) };

describe('kth wire message (key transparency gossip)', () => {
  it('round-trips an exact signed head', () => {
    expect(decodeWire(encodeWire({ v: 1, t: 'kth', h }))).toEqual({ v: 1, t: 'kth', h });
  });

  it('refuses malformed heads and extra fields in the head', () => {
    for (const bad of [{ ...h, epoch: -1 }, { ...h, root: 'x' }, { ...h, extra: 1 }, null]) {
      expect(decodeWire(strToU8(JSON.stringify({ v: 1, t: 'kth', h: bad })))).toBeNull();
    }
  });

  it('is never accepted inside a sync from my own devices', () => {
    const w = strToU8(JSON.stringify({ v: 1, t: 'sync', to: 'bob', w: { v: 1, t: 'kth', h } }));
    expect(decodeWire(w)).toBeNull();
  });
});
