/**
 * @jest-environment node
 *
 * The native bridge adapter's own checks (the full contract through the bridge
 * runs in signal.test.ts).
 */
import { bridgeCore, std } from '@/features/security/signal/bridge';
import { nativeSignalCore } from '@/features/security/signal/nativeCore';
import { groupDigits } from '@/features/security/signal/safetyFormat';

describe('native Signal bridge', () => {
  it('uses standard padded base64, the format Android and Apple produce', () => {
    for (let n = 0; n < 12; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 97 + 251) & 255);
      const e = std.enc(b);
      expect(e).toBe(Buffer.from(b).toString('base64'));
      expect(Buffer.from(std.dec(e))).toEqual(Buffer.from(b));
    }
    for (const bad of ['a', 'ab=', '-_==', 'ab c', 'abc==']) expect(() => std.dec(bad)).toThrow();
  });

  it('refuses malformed replies instead of passing them on', async () => {
    const reply = (o: unknown) => bridgeCore(async () => JSON.stringify(o));
    await expect(reply({ digits: '123', scannable: '' }).safetyNumber({ localName: 'a', localIdentity: new Uint8Array(1), peerName: 'b', peerIdentity: new Uint8Array(1) })).rejects.toThrow('bad bridge reply');
    await expect(reply({ preKeyId: 1.5, signedPreKeyId: 1 }).preKeyIds(new Uint8Array(1))).rejects.toThrow('bad bridge reply');
    await expect(reply({ type: 'other', body: '', session: '', peerIdentity: '' }).encrypt({
      local: { identityKeyPair: new Uint8Array(1), registrationId: 1 }, peer: { name: 'b', deviceId: 1 }, session: new Uint8Array(1), plaintext: new Uint8Array(1), now: 0,
    })).rejects.toThrow('bad bridge reply');
    await expect(reply([{ id: 1, record: 'not base64!', publicKey: '' }]).newPreKeys(1, 1)).rejects.toThrow();
    expect(await reply({ equal: 'yes' }).compareScannable({ localName: 'a', localIdentity: new Uint8Array(1), peerName: 'b', peerIdentity: new Uint8Array(1), scanned: new Uint8Array(1) })).toBe(false);
  });

  it('is absent where the native module is (web preview, tests)', () => {
    expect(nativeSignalCore()).toBeNull();
  });
});

describe('safety number display', () => {
  it('shows 12 groups of 5, and nothing for anything malformed', () => {
    const d = '0123456789'.repeat(6);
    expect(groupDigits(d)).toEqual(Array.from({ length: 12 }, (_, i) => d.slice(i * 5, i * 5 + 5)));
    expect(groupDigits(d.slice(1))).toEqual([]);
    expect(groupDigits(d.slice(1) + 'x')).toEqual([]);
  });
});
