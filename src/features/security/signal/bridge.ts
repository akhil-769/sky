/**
 * SignalCore over the native `sky-signal` module's one-call bridge.
 *
 * Wire format (shared with modules/sky-signal: SignalDispatch.kt and the Swift
 * module): `call(op, json)` with byte arrays as standard base64 strings, and a
 * JSON string back. This file only converts; it does no cryptography.
 */
import type { Bytes, CipherType, NewKey, OutType, NewSignedKey, PublicBundle, SignalCore } from './core';
import { b64url, fromB64url } from '@/lib/b64';

export type NativeCall = (op: string, args: string) => Promise<string>;

/** Standard base64 with padding, as Android's and Apple's codecs produce. */
export const std = {
  enc(b: Bytes): string {
    const s = b64url(b).replace(/-/g, '+').replace(/_/g, '/');
    return s + '='.repeat((4 - (s.length % 4)) % 4);
  },
  dec(s: string): Bytes {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 !== 0) throw new Error('bad base64');
    return fromB64url(s.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'));
  },
};

type J = Record<string, unknown>;
const str = (v: unknown): string => { if (typeof v !== 'string') throw new Error('bad bridge reply'); return v; };
const num = (v: unknown): number => { if (typeof v !== 'number' || !Number.isInteger(v)) throw new Error('bad bridge reply'); return v; };
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const bytes = (v: unknown): Bytes => std.dec(str(v));
const obj = (v: unknown): J => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('bad bridge reply'); return v as J; };

function key(v: unknown): NewKey { const o = obj(v); return { id: num(o.id), record: bytes(o.record), publicKey: bytes(o.publicKey) }; }
function signedKey(v: unknown): NewSignedKey { const o = obj(v); return { ...key(o), signature: bytes(o.signature) }; }
function cipherType(v: unknown): CipherType { const t = str(v); if (t !== 'prekey' && t !== 'whisper') throw new Error('bad bridge reply'); return t; }
function outType(v: unknown): OutType { const t = str(v); return t === 'sealed' ? t : cipherType(t); }

function bundleJson(b: PublicBundle): J {
  return {
    registrationId: b.registrationId, deviceId: b.deviceId, identityKey: std.enc(b.identityKey),
    signedPreKey: { id: b.signedPreKey.id, publicKey: std.enc(b.signedPreKey.publicKey), signature: std.enc(b.signedPreKey.signature) },
    kyberPreKey: { id: b.kyberPreKey.id, publicKey: std.enc(b.kyberPreKey.publicKey), signature: std.enc(b.kyberPreKey.signature) },
    ...(b.preKey ? { preKey: { id: b.preKey.id, publicKey: std.enc(b.preKey.publicKey) } } : {}),
  };
}

export function bridgeCore(call: NativeCall): SignalCore {
  const run = async (op: string, args: J): Promise<unknown> => JSON.parse(await call(op, JSON.stringify(args)));
  return {
    async newIdentity() {
      const o = obj(await run('newIdentity', {}));
      return { identityKeyPair: bytes(o.identityKeyPair), identityKey: bytes(o.identityKey), registrationId: num(o.registrationId) };
    },
    async newSignedPreKey(ikp, id, now) { return signedKey(await run('newSignedPreKey', { identityKeyPair: std.enc(ikp), id, now })); },
    async newKyberPreKey(ikp, id, now) { return signedKey(await run('newKyberPreKey', { identityKeyPair: std.enc(ikp), id, now })); },
    async newPreKeys(startId, count) {
      const a = await run('newPreKeys', { startId, count });
      if (!Array.isArray(a)) throw new Error('bad bridge reply');
      return a.map(key);
    },
    async encrypt({ local, peer, session, bundle, plaintext, now, senderCertificate }) {
      const o = obj(await run('encrypt', {
        identityKeyPair: std.enc(local.identityKeyPair), registrationId: local.registrationId,
        peerName: peer.name, peerDeviceId: peer.deviceId,
        session: session ? std.enc(session) : null, ...(bundle ? { bundle: bundleJson(bundle) } : {}),
        plaintext: std.enc(plaintext), now,
        ...(senderCertificate ? { senderCertificate: std.enc(senderCertificate) } : {}),
      }));
      return { type: outType(o.type), body: bytes(o.body), session: bytes(o.session), peerIdentity: bytes(o.peerIdentity) };
    },
    async openSealed({ local, body, trustRoot, now }) {
      const o = obj(await run('openSealed', {
        identityKeyPair: std.enc(local.identityKeyPair), registrationId: local.registrationId,
        body: std.enc(body), trustRoot: std.enc(trustRoot), now,
      }));
      return {
        sender: { name: str(o.senderName), deviceId: num(o.senderDevice) }, senderIdentity: bytes(o.senderIdentity),
        type: cipherType(o.type), body: bytes(o.body),
      };
    },
    async newKeyPair() {
      const o = obj(await run('newKeyPair', {}));
      return { publicKey: bytes(o.publicKey), privateKey: bytes(o.privateKey) };
    },
    async hpkeSeal(publicKey, plaintext, info) {
      return bytes(obj(await run('hpkeSeal', { publicKey: std.enc(publicKey), plaintext: std.enc(plaintext), info })).ciphertext);
    },
    async hpkeOpen(privateKey, ciphertext, info) {
      return bytes(obj(await run('hpkeOpen', { privateKey: std.enc(privateKey), ciphertext: std.enc(ciphertext), info })).plaintext);
    },
    async preKeyIds(body) {
      const o = obj(await run('preKeyIds', { body: std.enc(body) }));
      return { preKeyId: numOrNull(o.preKeyId), signedPreKeyId: num(o.signedPreKeyId) };
    },
    async decrypt({ local, peer, session, type, body, preKey, signedPreKeys, kyberPreKeys }) {
      const o = obj(await run('decrypt', {
        identityKeyPair: std.enc(local.identityKeyPair), registrationId: local.registrationId,
        peerName: peer.name, peerDeviceId: peer.deviceId,
        session: session ? std.enc(session) : null, type, body: std.enc(body),
        preKey: preKey ? std.enc(preKey) : null,
        signedPreKeys: signedPreKeys.map(std.enc), kyberPreKeys: kyberPreKeys.map(std.enc),
      }));
      return {
        plaintext: bytes(o.plaintext), session: bytes(o.session), peerIdentity: bytes(o.peerIdentity),
        usedPreKeyId: numOrNull(o.usedPreKeyId), usedKyberPreKeyId: numOrNull(o.usedKyberPreKeyId),
      };
    },
    async safetyNumber({ localName, localIdentity, peerName, peerIdentity }) {
      const o = obj(await run('safetyNumber', { localName, localIdentity: std.enc(localIdentity), peerName, peerIdentity: std.enc(peerIdentity) }));
      const digits = str(o.digits);
      if (!/^\d{60}$/.test(digits)) throw new Error('bad bridge reply');
      return { digits, scannable: bytes(o.scannable) };
    },
    async compareScannable({ localName, localIdentity, peerName, peerIdentity, scanned }) {
      const o = obj(await run('compareScannable', {
        localName, localIdentity: std.enc(localIdentity), peerName, peerIdentity: std.enc(peerIdentity), scanned: std.enc(scanned),
      }));
      return o.equal === true;
    },
  };
}
