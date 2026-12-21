/**
 * @jest-environment node
 *
 * The SignalCore contract, run on Signal's official library. The native modules
 * implement the same contract.
 */
import { nodeSignalCore as core } from '../testsupport/nodeSignalCore';
import type { PublicBundle } from '@/features/security/signal/core';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const NOW = 1_800_000_000_000;

async function party(name: string, withOneTime = true) {
  const id = await core.newIdentity();
  const spk = await core.newSignedPreKey(id.identityKeyPair, 1, NOW);
  const kyber = await core.newKyberPreKey(id.identityKeyPair, 1, NOW);
  const pre = await core.newPreKeys(1, 5);
  const bundle: PublicBundle = {
    registrationId: id.registrationId, deviceId: 1, identityKey: id.identityKey,
    signedPreKey: { id: spk.id, publicKey: spk.publicKey, signature: spk.signature },
    kyberPreKey: { id: kyber.id, publicKey: kyber.publicKey, signature: kyber.signature },
    ...(withOneTime ? { preKey: { id: pre[0]!.id, publicKey: pre[0]!.publicKey } } : {}),
  };
  return { name, id, spk, kyber, pre, bundle, local: { identityKeyPair: id.identityKeyPair, registrationId: id.registrationId } };
}
type Party = Awaited<ReturnType<typeof party>>;

async function receive(p: Party, from: Party, session: Uint8Array | null, type: 'prekey' | 'whisper', body: Uint8Array) {
  let preKey: Uint8Array | undefined;
  if (type === 'prekey') {
    const ids = await core.preKeyIds(body);
    preKey = p.pre.find((k) => k.id === ids.preKeyId)?.record;
  }
  return core.decrypt({ local: p.local, peer: { name: from.name, deviceId: 1 }, session, type, body, preKey, signedPreKeys: [p.spk.record], kyberPreKeys: [p.kyber.record] });
}

describe('Signal sessions (official libsignal)', () => {
  it('starts a session from a bundle (PQXDH) and ratchets both ways', async () => {
    const alice = await party('alice'), bob = await party('bob');
    const m1 = await core.encrypt({ local: alice.local, peer: { name: 'bob', deviceId: 1 }, session: null, bundle: bob.bundle, plaintext: enc('hi bob'), now: NOW });
    expect(m1.type).toBe('prekey');
    expect(Buffer.from(m1.peerIdentity)).toEqual(Buffer.from(bob.id.identityKey));

    const r1 = await receive(bob, alice, null, 'prekey', m1.body);
    expect(dec(r1.plaintext)).toBe('hi bob');
    expect(r1.usedPreKeyId).toBe(1);
    expect(r1.usedKyberPreKeyId).toBe(1);
    expect(Buffer.from(r1.peerIdentity)).toEqual(Buffer.from(alice.id.identityKey));

    const m2 = await core.encrypt({ local: bob.local, peer: { name: 'alice', deviceId: 1 }, session: r1.session, plaintext: enc('hey alice'), now: NOW });
    expect(m2.type).toBe('whisper');
    const r2 = await receive(alice, bob, m1.session, 'whisper', m2.body);
    expect(dec(r2.plaintext)).toBe('hey alice');
  });

  it('works without a one-time prekey (they ran out)', async () => {
    const alice = await party('alice'), bob = await party('bob', false);
    const m1 = await core.encrypt({ local: alice.local, peer: { name: 'bob', deviceId: 1 }, session: null, bundle: bob.bundle, plaintext: enc('x'), now: NOW });
    const r1 = await receive(bob, alice, null, 'prekey', m1.body);
    expect(dec(r1.plaintext)).toBe('x');
    expect(r1.usedPreKeyId).toBeNull();
  });

  it('handles out-of-order delivery, and refuses replays and tampering', async () => {
    const alice = await party('alice'), bob = await party('bob');
    const first = await core.encrypt({ local: alice.local, peer: { name: 'bob', deviceId: 1 }, session: null, bundle: bob.bundle, plaintext: enc('0'), now: NOW });
    let bs = (await receive(bob, alice, null, 'prekey', first.body)).session;
    const reply = await core.encrypt({ local: bob.local, peer: { name: 'alice', deviceId: 1 }, session: bs, plaintext: enc('ok'), now: NOW });
    bs = reply.session;
    let as = (await receive(alice, bob, first.session, 'whisper', reply.body)).session;
    const msgs: Uint8Array[] = [];
    for (const t of ['a', 'b', 'c']) {
      const m = await core.encrypt({ local: alice.local, peer: { name: 'bob', deviceId: 1 }, session: as, plaintext: enc(t), now: NOW });
      as = m.session; msgs.push(m.body);
    }
    const c = await receive(bob, alice, bs, 'whisper', msgs[2]!);
    const a = await receive(bob, alice, c.session, 'whisper', msgs[0]!);
    expect([dec(c.plaintext), dec(a.plaintext)]).toEqual(['c', 'a']);
    await expect(receive(bob, alice, a.session, 'whisper', msgs[0]!)).rejects.toThrow(); // replay
    const tampered = new Uint8Array(msgs[1]!); tampered[tampered.length - 12]! ^= 1;
    await expect(receive(bob, alice, a.session, 'whisper', tampered)).rejects.toThrow();
  });

  it('rejects a bundle whose prekeys are not signed by its identity key', async () => {
    const alice = await party('alice'), bob = await party('bob'), mallory = await party('mallory');
    const forged = { ...bob.bundle, identityKey: mallory.id.identityKey };
    await expect(core.encrypt({ local: alice.local, peer: { name: 'bob', deviceId: 1 }, session: null, bundle: forged, plaintext: enc('x'), now: NOW })).rejects.toThrow();
  });

  it('gives both people the same safety number, and it changes with the key', async () => {
    const alice = await party('alice'), bob = await party('bob'), bob2 = await party('bob');
    const a = await core.safetyNumber({ localName: 'alice', localIdentity: alice.id.identityKey, peerName: 'bob', peerIdentity: bob.id.identityKey });
    const b = await core.safetyNumber({ localName: 'bob', localIdentity: bob.id.identityKey, peerName: 'alice', peerIdentity: alice.id.identityKey });
    expect(a.digits).toMatch(/^\d{60}$/);
    expect(a.digits).toBe(b.digits);
    expect(await core.compareScannable(a.scannable, b.scannable)).toBe(true);
    const changed = await core.safetyNumber({ localName: 'alice', localIdentity: alice.id.identityKey, peerName: 'bob', peerIdentity: bob2.id.identityKey });
    expect(changed.digits).not.toBe(a.digits);
    expect(await core.compareScannable(changed.scannable, b.scannable)).toBe(false);
  });
});
