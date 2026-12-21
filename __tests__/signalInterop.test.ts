/**
 * @jest-environment node
 *
 * Cross-implementation check between the Node library (this side) and the
 * Android/Kotlin SignalCore (modules/sky-signal, run on the desktop JVM).
 *
 *   SKY_SIGNAL_INTEROP=make  writes $SKY_SIGNAL_FIXTURE: Node-made keys for Alice
 *                            and Bob, and two first messages from Alice to Bob.
 *   (Kotlin, as Bob, decrypts them, answers, and starts a session from a fresh
 *    Kotlin-made identity "dave" to Alice; it writes $SKY_SIGNAL_REPLY.)
 *   SKY_SIGNAL_INTEROP=check reads both files and decrypts Kotlin's messages here.
 *
 * Skipped unless SKY_SIGNAL_INTEROP is set (CI runs the three steps in order).
 * The keys are throwaway test keys in a temp file.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { nodeSignalCore as core } from '../testsupport/nodeSignalCore';

const mode = process.env.SKY_SIGNAL_INTEROP;
const fixture = process.env.SKY_SIGNAL_FIXTURE ?? '';
const replyFile = process.env.SKY_SIGNAL_REPLY ?? '';
const NOW = 1_800_000_000_000;
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const TEXTS = ['first from node', 'second from node ✓'];

async function makeParty() {
  const id = await core.newIdentity();
  const spk = await core.newSignedPreKey(id.identityKeyPair, 1, NOW);
  const kyber = await core.newKyberPreKey(id.identityKeyPair, 1, NOW);
  const pre = await core.newPreKeys(1, 3);
  return { id, spk, kyber, pre };
}

(mode === 'make' ? it : it.skip)('makes the fixture (Node side)', async () => {
  const alice = await makeParty(), bob = await makeParty();
  const bobBundle = {
    registrationId: bob.id.registrationId, deviceId: 1, identityKey: bob.id.identityKey,
    signedPreKey: { id: 1, publicKey: bob.spk.publicKey, signature: bob.spk.signature },
    kyberPreKey: { id: 1, publicKey: bob.kyber.publicKey, signature: bob.kyber.signature },
    preKey: { id: bob.pre[1]!.id, publicKey: bob.pre[1]!.publicKey },
  };
  const local = { identityKeyPair: alice.id.identityKeyPair, registrationId: alice.id.registrationId };
  let session: Uint8Array | null = null;
  const messages: { type: string; body: string }[] = [];
  for (const [i, t] of TEXTS.entries()) {
    const m = await core.encrypt({ local, peer: { name: 'bob', deviceId: 1 }, session, ...(i === 0 ? { bundle: bobBundle } : {}), plaintext: enc(t), now: NOW });
    session = m.session;
    messages.push({ type: m.type, body: b64(m.body) });
  }
  expect(messages.map((m) => m.type)).toEqual(['prekey', 'prekey']); // no reply yet, so still prekey messages
  writeFileSync(fixture, JSON.stringify({
    texts: TEXTS,
    messages,
    bob: {
      identityKeyPair: b64(bob.id.identityKeyPair), identityKey: b64(bob.id.identityKey), registrationId: bob.id.registrationId,
      signedPreKey: b64(bob.spk.record), kyberPreKey: b64(bob.kyber.record), preKeys: bob.pre.map((p) => b64(p.record)),
    },
    alice: {
      identityKeyPair: b64(alice.id.identityKeyPair), identityKey: b64(alice.id.identityKey), registrationId: alice.id.registrationId,
      session: b64(session!), signedPreKey: b64(alice.spk.record), kyberPreKey: b64(alice.kyber.record), preKey: b64(alice.pre[0]!.record),
      bundle: {
        registrationId: alice.id.registrationId,
        signedPreKey: { id: 1, publicKey: b64(alice.spk.publicKey), signature: b64(alice.spk.signature) },
        kyberPreKey: { id: 1, publicKey: b64(alice.kyber.publicKey), signature: b64(alice.kyber.signature) },
        preKey: { id: alice.pre[0]!.id, publicKey: b64(alice.pre[0]!.publicKey) },
      },
    },
  }));
});

(mode === 'check' ? it : it.skip)('reads what Kotlin sent (Node side)', async () => {
  const f = JSON.parse(readFileSync(fixture, 'utf8'));
  const r = JSON.parse(readFileSync(replyFile, 'utf8'));
  const local = { identityKeyPair: unb64(f.alice.identityKeyPair), registrationId: f.alice.registrationId };
  const keys = { signedPreKeys: [unb64(f.alice.signedPreKey)], kyberPreKeys: [unb64(f.alice.kyberPreKey)] };

  // Bob (Kotlin) answered on the session Node started.
  const fromBob = await core.decrypt({ local, peer: { name: 'bob', deviceId: 1 }, session: unb64(f.alice.session), type: 'whisper', body: unb64(r.reply), ...keys });
  expect(dec(fromBob.plaintext)).toBe('reply from kotlin');
  expect(b64(fromBob.peerIdentity)).toBe(f.bob.identityKey);

  // Dave (keys and PQXDH made in Kotlin) started a new session to Alice.
  const ids = await core.preKeyIds(unb64(r.dave.body));
  expect(ids.preKeyId).toBe(1);
  const fromDave = await core.decrypt({ local, peer: { name: 'dave', deviceId: 1 }, session: null, type: 'prekey', body: unb64(r.dave.body), preKey: unb64(f.alice.preKey), ...keys });
  expect(dec(fromDave.plaintext)).toBe('hello from kotlin');
  expect(b64(fromDave.peerIdentity)).toBe(r.dave.identityKey);
  expect(fromDave.usedKyberPreKeyId).toBe(1);

  // Same safety number on both implementations, and the QR payloads match.
  const sn = await core.safetyNumber({ localName: 'alice', localIdentity: unb64(f.alice.identityKey), peerName: 'bob', peerIdentity: unb64(f.bob.identityKey) });
  expect(sn.digits).toBe(r.safetyNumber);
  expect(await core.compareScannable({ localName: 'alice', localIdentity: unb64(f.alice.identityKey), peerName: 'bob', peerIdentity: unb64(f.bob.identityKey), scanned: unb64(r.scannable) })).toBe(true);
  expect(sn.scannable.length).toBeGreaterThan(0);
});
