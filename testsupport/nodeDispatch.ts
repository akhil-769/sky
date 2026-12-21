/**
 * The native bridge's wire format, served by the Node library: a stand-in for
 * SignalDispatch.kt / the Swift module, so the JS adapter (bridge.ts) runs the
 * whole SignalCore contract in Jest. It can also record every request and reply,
 * which the JVM tests replay against the Kotlin dispatcher (same JSON both ways).
 */
import { std, type NativeCall } from '@/features/security/signal/bridge';
import type { PublicBundle } from '@/features/security/signal/core';
import { nodeSignalCore as core } from './nodeSignalCore';

type J = Record<string, any>;
const b = (s: string) => std.dec(s);
const s = (x: Uint8Array) => std.enc(x);
const key = (k: { id: number; record: Uint8Array; publicKey: Uint8Array; signature?: Uint8Array }) =>
  ({ id: k.id, record: s(k.record), publicKey: s(k.publicKey), ...(k.signature ? { signature: s(k.signature) } : {}) });

function bundle(o: J): PublicBundle {
  return {
    registrationId: o.registrationId, deviceId: o.deviceId, identityKey: b(o.identityKey),
    signedPreKey: { id: o.signedPreKey.id, publicKey: b(o.signedPreKey.publicKey), signature: b(o.signedPreKey.signature) },
    kyberPreKey: { id: o.kyberPreKey.id, publicKey: b(o.kyberPreKey.publicKey), signature: b(o.kyberPreKey.signature) },
    ...(o.preKey ? { preKey: { id: o.preKey.id, publicKey: b(o.preKey.publicKey) } } : {}),
  };
}

async function dispatch(op: string, a: J): Promise<unknown> {
  const local = () => ({ identityKeyPair: b(a.identityKeyPair), registrationId: a.registrationId });
  const peer = () => ({ name: a.peerName, deviceId: a.peerDeviceId });
  switch (op) {
    case 'newIdentity': { const i = await core.newIdentity(); return { identityKeyPair: s(i.identityKeyPair), identityKey: s(i.identityKey), registrationId: i.registrationId }; }
    case 'newSignedPreKey': return key(await core.newSignedPreKey(b(a.identityKeyPair), a.id, a.now));
    case 'newKyberPreKey': return key(await core.newKyberPreKey(b(a.identityKeyPair), a.id, a.now));
    case 'newPreKeys': return (await core.newPreKeys(a.startId, a.count)).map(key);
    case 'encrypt': {
      const r = await core.encrypt({ local: local(), peer: peer(), session: a.session ? b(a.session) : null, ...(a.bundle ? { bundle: bundle(a.bundle) } : {}), plaintext: b(a.plaintext), now: a.now, ...(a.senderCertificate ? { senderCertificate: b(a.senderCertificate) } : {}) });
      return { type: r.type, body: s(r.body), session: s(r.session), peerIdentity: s(r.peerIdentity) };
    }
    case 'openSealed': {
      const r = await core.openSealed({ local: local(), body: b(a.body), trustRoot: b(a.trustRoot), now: a.now });
      return { senderName: r.sender.name, senderDevice: r.sender.deviceId, senderIdentity: s(r.senderIdentity), type: r.type, body: s(r.body) };
    }
    case 'newKeyPair': { const k = await core.newKeyPair(); return { publicKey: s(k.publicKey), privateKey: s(k.privateKey) }; }
    case 'hpkeSeal': return { ciphertext: s(await core.hpkeSeal(b(a.publicKey), b(a.plaintext), a.info)) };
    case 'hpkeOpen': return { plaintext: s(await core.hpkeOpen(b(a.privateKey), b(a.ciphertext), a.info)) };
    case 'preKeyIds': return core.preKeyIds(b(a.body));
    case 'decrypt': {
      const r = await core.decrypt({
        local: local(), peer: peer(), session: a.session ? b(a.session) : null, type: a.type, body: b(a.body),
        ...(a.preKey ? { preKey: b(a.preKey) } : {}), signedPreKeys: a.signedPreKeys.map(b), kyberPreKeys: a.kyberPreKeys.map(b),
      });
      return { plaintext: s(r.plaintext), session: s(r.session), peerIdentity: s(r.peerIdentity), usedPreKeyId: r.usedPreKeyId, usedKyberPreKeyId: r.usedKyberPreKeyId };
    }
    case 'safetyNumber': {
      const r = await core.safetyNumber({ localName: a.localName, localIdentity: b(a.localIdentity), peerName: a.peerName, peerIdentity: b(a.peerIdentity) });
      return { digits: r.digits, scannable: s(r.scannable) };
    }
    case 'compareScannable':
      return { equal: await core.compareScannable({ localName: a.localName, localIdentity: b(a.localIdentity), peerName: a.peerName, peerIdentity: b(a.peerIdentity), scanned: b(a.scanned) }) };
    default: throw new Error('unknown op');
  }
}

export type BridgeCall = { op: string; args: J; ok: boolean; result?: unknown };

/** A NativeCall served by Node; `log`, if given, receives every call. */
export function nodeNativeCall(log?: BridgeCall[]): NativeCall {
  return async (op, args) => {
    const a = JSON.parse(args) as J;
    try {
      const result = await dispatch(op, a);
      log?.push({ op, args: a, ok: true, result });
      return JSON.stringify(result);
    } catch (e) {
      log?.push({ op, args: a, ok: false });
      throw e;
    }
  };
}
