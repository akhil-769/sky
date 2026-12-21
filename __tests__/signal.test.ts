/**
 * @jest-environment node
 *
 * The SignalCore contract, run on Signal's official library. The native modules
 * implement the same contract.
 */
import { writeFileSync } from 'node:fs';
import { nodeSignalCore } from '../testsupport/nodeSignalCore';
import { nodeNativeCall, type BridgeCall } from '../testsupport/nodeDispatch';
import { testTrustRoot } from '../testsupport/senderCert';
import { bridgeCore } from '@/features/security/signal/bridge';
import type { PublicBundle, SignalCore } from '@/features/security/signal/core';

// The contract runs twice: on the library directly, and through the native
// bridge's JSON format (bridge.ts → nodeDispatch.ts). With SKY_SIGNAL_BRIDGE set,
// every bridge call is written there so the JVM tests can replay it on Kotlin.
const transcript: BridgeCall[] = [];
afterAll(() => { if (process.env.SKY_SIGNAL_BRIDGE) writeFileSync(process.env.SKY_SIGNAL_BRIDGE, JSON.stringify(transcript)); });
const cores: [string, SignalCore][] = [['library', nodeSignalCore], ['bridge', bridgeCore(nodeNativeCall(transcript))]];
let core: SignalCore = nodeSignalCore;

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

describe.each(cores)('Signal sessions (official libsignal, %s)', (_label, impl) => {
  beforeAll(() => { core = impl; });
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
    expect(await core.compareScannable({ localName: 'alice', localIdentity: alice.id.identityKey, peerName: 'bob', peerIdentity: bob.id.identityKey, scanned: b.scannable })).toBe(true);
    const changed = await core.safetyNumber({ localName: 'alice', localIdentity: alice.id.identityKey, peerName: 'bob', peerIdentity: bob2.id.identityKey });
    expect(changed.digits).not.toBe(a.digits);
    expect(await core.compareScannable({ localName: 'alice', localIdentity: alice.id.identityKey, peerName: 'bob', peerIdentity: bob2.id.identityKey, scanned: b.scannable })).toBe(false);
    expect(await core.compareScannable({ localName: 'alice', localIdentity: alice.id.identityKey, peerName: 'bob', peerIdentity: bob.id.identityKey, scanned: new Uint8Array([1, 2, 3]) })).toBe(false);
  });

  it('seals the sender: the recipient learns who sent it from a valid certificate only', async () => {
    const alice = await party('alice'), bob = await party('bob'), mallory = await party('mallory');
    const tr = testTrustRoot();
    const cert = tr.issue('alice', 2, alice.id.identityKey, NOW + 86_400_000);
    const m1 = await core.encrypt({ local: alice.local, peer: { name: 'bob', deviceId: 1 }, session: null, bundle: bob.bundle, plaintext: enc('sealed hi'), now: NOW, senderCertificate: cert });
    expect(m1.type).toBe('sealed');
    const opened = await core.openSealed({ local: bob.local, body: m1.body, trustRoot: tr.trustRoot, now: NOW });
    expect(opened.sender).toEqual({ name: 'alice', deviceId: 2 });
    expect(opened.type).toBe('prekey');
    expect(Buffer.from(opened.senderIdentity)).toEqual(Buffer.from(alice.id.identityKey));
    const r1 = await core.decrypt({ local: bob.local, peer: opened.sender, session: null, type: opened.type, body: opened.body, preKey: bob.pre[0]!.record, signedPreKeys: [bob.spk.record], kyberPreKeys: [bob.kyber.record] });
    expect(dec(r1.plaintext)).toBe('sealed hi');

    // Expired certificate, or one from another trust root: refused.
    await expect(core.openSealed({ local: bob.local, body: m1.body, trustRoot: tr.trustRoot, now: NOW + 2 * 86_400_000 })).rejects.toThrow();
    await expect(core.openSealed({ local: bob.local, body: m1.body, trustRoot: testTrustRoot().trustRoot, now: NOW })).rejects.toThrow();
    // Not addressed to me: can't open.
    await expect(core.openSealed({ local: mallory.local, body: m1.body, trustRoot: tr.trustRoot, now: NOW })).rejects.toThrow();
    // A certificate for someone else's key (claiming to be alice) doesn't match the key that sealed it.
    const forged = tr.issue('alice', 2, mallory.id.identityKey, NOW + 86_400_000);
    const m2 = await core.encrypt({ local: alice.local, peer: { name: 'bob', deviceId: 1 }, session: m1.session, plaintext: enc('x'), now: NOW, senderCertificate: forged });
    await expect(core.openSealed({ local: bob.local, body: m2.body, trustRoot: tr.trustRoot, now: NOW })).rejects.toThrow();
  });

  it('HPKE: seals to a public key; only the private key opens it, with the same info', async () => {
    const k = await core.newKeyPair(), other = await core.newKeyPair();
    const ct = await core.hpkeSeal(k.publicKey, enc('link payload'), 'SKY link v1');
    expect(dec(await core.hpkeOpen(k.privateKey, ct, 'SKY link v1'))).toBe('link payload');
    await expect(core.hpkeOpen(other.privateKey, ct, 'SKY link v1')).rejects.toThrow();
    await expect(core.hpkeOpen(k.privateKey, ct, 'other')).rejects.toThrow();
    const bad = new Uint8Array(ct); bad[bad.length - 1]! ^= 1;
    await expect(core.hpkeOpen(k.privateKey, bad, 'SKY link v1')).rejects.toThrow();
  });
});
