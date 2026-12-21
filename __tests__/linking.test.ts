/**
 * @jest-environment node
 */
import { nodeSignalCore as core } from '../testsupport/nodeSignalCore';
import { encodeLinkQr, newRegistrationId, openLinkPayload, parseLinkPayload, parseLinkQr, sealLinkPayload, type LinkPayload } from '@/features/identity/linking';
import { b64url } from '@/lib/b64';
import { strToU8 } from '@/features/messaging/utf8';

const LINK = '0b2d6f2c-5a7e-4c1b-9a64-2f0c1e9d8a77';
const dk = b64url(new Uint8Array(32).fill(3));

describe('device linking', () => {
  it('round-trips the QR and refuses anything else', async () => {
    const k = await core.newKeyPair();
    const qr = encodeLinkQr({ linkId: LINK, deviceKey: dk, provisioningKey: k.publicKey });
    expect(parseLinkQr(qr)).toEqual({ linkId: LINK, deviceKey: dk, provisioningKey: k.publicKey });
    for (const bad of ['', 'sky://add/sky_qr_aaaaaaaaaaaaaaaaaaaaaaaa', qr.replace('#', '#x'), qr.replace('?d=', '?e='), qr.replace(LINK, 'nope'), qr + ' extra'])
      expect(parseLinkQr(bad)).toBeNull();
  });

  it('seals the account secrets so only the QR holder can open them', async () => {
    const prov = await core.newKeyPair(), other = await core.newKeyPair();
    const id = await core.newIdentity();
    const p: LinkPayload = {
      v: 1, username: 'mira.k', skyId: 'SKY-ABCD-EFGH', ikp: b64url(id.identityKeyPair), ik: b64url(id.identityKey),
      peers: [{ name: 'bob.r', ik: b64url(id.identityKey), verified: true }], history: { blob: LINK, key: 'k'.repeat(43) },
    };
    const sealed = await sealLinkPayload(core, prov.publicKey, p);
    expect(await openLinkPayload(core, prov.privateKey, sealed)).toEqual(p);
    expect(await openLinkPayload(core, other.privateKey, sealed)).toBeNull();
    const t = sealed.slice(); t[t.length - 1]! ^= 1;
    expect(await openLinkPayload(core, prov.privateKey, t)).toBeNull();
  });

  it('validates the payload field by field', () => {
    const ok = { v: 1, username: 'mira.k', skyId: 'S', ikp: 'abc', ik: 'def', peers: [] };
    expect(parseLinkPayload(strToU8(JSON.stringify(ok)))).toEqual(ok);
    for (const bad of [{ ...ok, v: 2 }, { ...ok, username: 'Mira K' }, { ...ok, peers: [{ name: 'x', ik: 'y', verified: 1 }] }, { ...ok, history: { blob: 'x', key: 'y' } }, { ...ok, ikp: 'a+b' }])
      expect(parseLinkPayload(strToU8(JSON.stringify(bad)))).toBeNull();
    expect(parseLinkPayload(strToU8('not json'))).toBeNull();
  });

  it('makes registration ids in libsignal’s range', () => {
    for (const b of [[0, 0], [255, 255], [63, 252]]) {
      const r = newRegistrationId(() => new Uint8Array(b));
      expect(r).toBeGreaterThanOrEqual(1); expect(r).toBeLessThanOrEqual(16380);
    }
  });
});
