import { fetchBlob, revokeBlob, uploadBlob, uploadGroupBlob } from '@/features/media/blobAccess';

const calls: string[] = [];
jest.mock('@/net/api', () => ({
  requestBytes: jest.fn(async (method: string, path: string) => {
    calls.push(`${method} ${path}`);
    return method === 'POST' ? new TextEncoder().encode('{"id":"x"}') : new Uint8Array([1]);
  }),
  request: jest.fn(async (method: string, path: string) => {
    calls.push(`${method} ${path}`);
    return { ticket: 'T+/=', ticket_expires: 9, views_left: null };
  }),
}));

describe('group attachments', () => {
  beforeEach(() => { calls.length = 0; });

  it('go to the group’s own endpoints, never to one person', async () => {
    await uploadGroupBlob('tok', 'g1', 60, new Uint8Array([1]), 1);
    await fetchBlob('tok', 'b1', { group: 'g1' });
    await revokeBlob('tok', 'b1', { group: 'g1' });
    expect(calls).toEqual([
      'POST /v1/groups/g1/blobs?ttl=60&views=1',
      'POST /v1/group-blobs/b1/open',
      'GET /v1/group-blobs/b1?t=T%2B%2F%3D&e=9',
      'DELETE /v1/group-blobs/b1',
    ]);
  });

  it('1:1 attachments are unchanged', async () => {
    await uploadBlob('tok', 'bob', 60, new Uint8Array([1]));
    await fetchBlob('tok', 'b1');
    expect(calls).toEqual(['POST /v1/blobs?to=bob&ttl=60', 'POST /v1/blobs/b1/open', 'GET /v1/blobs/b1?t=T%2B%2F%3D&e=9']);
  });
});
