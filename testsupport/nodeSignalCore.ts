/**
 * SignalCore on Signal's official Node library (@signalapp/libsignal-client, 0.86
 * line). Used by tests and by the multi-client integration run. Never bundled into
 * the app (the app uses the native module).
 */
import { randomInt } from 'node:crypto';
import * as S from '@signalapp/libsignal-client';
import type * as SL from '@signalapp/libsignal-client';
import { FINGERPRINT_ITERATIONS, FINGERPRINT_VERSION, type Bytes, type CipherType, type OutType, type SignalCore } from '@/features/security/signal/core';

const u8 = (b: Uint8Array | Buffer) => new Uint8Array(b);

/** One call's worth of state, built from the records passed in. */
class CallStores {
  session: SL.SessionRecord | null;
  peerIdentity: SL.PublicKey | null = null;
  usedPreKeyId: number | null = null;
  usedKyberPreKeyId: number | null = null;
  constructor(
    readonly identity: SL.IdentityKeyPair, readonly registrationId: number, session: Bytes | null,
    readonly preKeys = new Map<number, SL.PreKeyRecord>(),
    readonly signed = new Map<number, SL.SignedPreKeyRecord>(),
    readonly kyber = new Map<number, SL.KyberPreKeyRecord>(),
  ) { this.session = session ? S.SessionRecord.deserialize(session) : null; }

  sessionStore(): SL.SessionStore {
    const self = this;
    return new (class extends S.SessionStore {
      async saveSession(_a: SL.ProtocolAddress, r: SL.SessionRecord) { self.session = r; }
      async getSession() { return self.session; }
      async getExistingSessions() { return self.session ? [self.session] : []; }
    })();
  }
  identityStore(): SL.IdentityKeyStore {
    const self = this;
    return new (class extends S.IdentityKeyStore {
      async getIdentityKey() { return self.identity.privateKey; }
      async getLocalRegistrationId() { return self.registrationId; }
      async saveIdentity(_a: SL.ProtocolAddress, key: SL.PublicKey) {
        const prev = self.peerIdentity;
        self.peerIdentity = key;
        return prev && Buffer.compare(prev.serialize(), key.serialize()) !== 0 ? S.IdentityChange.ReplacedExisting : S.IdentityChange.NewOrUnchanged;
      }
      // Trust is decided by the caller's policy, which sees `peerIdentity`.
      async isTrustedIdentity(_a: SL.ProtocolAddress, key: SL.PublicKey) { self.peerIdentity ??= key; return true; }
      async getIdentity() { return self.peerIdentity; }
    })();
  }
  preKeyStore(): SL.PreKeyStore {
    const self = this;
    return new (class extends S.PreKeyStore {
      async savePreKey() { /* never called during decrypt */ }
      async getPreKey(id: number) { const r = self.preKeys.get(id); if (!r) throw new Error('unknown prekey'); return r; }
      async removePreKey(id: number) { self.usedPreKeyId = id; }
    })();
  }
  signedStore(): SL.SignedPreKeyStore {
    const self = this;
    return new (class extends S.SignedPreKeyStore {
      async saveSignedPreKey() {}
      async getSignedPreKey(id: number) { const r = self.signed.get(id); if (!r) throw new Error('unknown signed prekey'); return r; }
    })();
  }
  kyberStore(): SL.KyberPreKeyStore {
    const self = this;
    return new (class extends S.KyberPreKeyStore {
      async saveKyberPreKey() {}
      async getKyberPreKey(id: number) { const r = self.kyber.get(id); if (!r) throw new Error('unknown kyber prekey'); return r; }
      async markKyberPreKeyUsed(id: number) { self.usedKyberPreKeyId = id; }
    })();
  }
}

function fingerprint(i: { localName: string; localIdentity: Bytes; peerName: string; peerIdentity: Bytes }) {
  return S.Fingerprint.new(FINGERPRINT_ITERATIONS, FINGERPRINT_VERSION,
    Buffer.from(i.localName, 'utf8'), S.PublicKey.deserialize(Buffer.from(i.localIdentity)),
    Buffer.from(i.peerName, 'utf8'), S.PublicKey.deserialize(Buffer.from(i.peerIdentity)));
}

const address = (p: { name: string; deviceId: number }) => S.ProtocolAddress.new(p.name, p.deviceId);

export const nodeSignalCore: SignalCore = {
  async newIdentity() {
    const kp = S.IdentityKeyPair.generate();
    // Signal's registration ids are 14-bit and never 0.
    const registrationId = randomInt(1, 16381);
    return { identityKeyPair: u8(kp.serialize()), identityKey: u8(kp.publicKey.serialize()), registrationId };
  },
  async newSignedPreKey(ikp, id, now) {
    const identity = S.IdentityKeyPair.deserialize(Buffer.from(ikp));
    const priv = S.PrivateKey.generate();
    const pub = priv.getPublicKey();
    const signature = identity.privateKey.sign(pub.serialize());
    const rec = S.SignedPreKeyRecord.new(id, now, pub, priv, signature);
    return { id, record: u8(rec.serialize()), publicKey: u8(pub.serialize()), signature: u8(signature) };
  },
  async newKyberPreKey(ikp, id, now) {
    const identity = S.IdentityKeyPair.deserialize(Buffer.from(ikp));
    const kp = S.KEMKeyPair.generate();
    const signature = identity.privateKey.sign(kp.getPublicKey().serialize());
    const rec = S.KyberPreKeyRecord.new(id, now, kp, signature);
    return { id, record: u8(rec.serialize()), publicKey: u8(kp.getPublicKey().serialize()), signature: u8(signature) };
  },
  async newPreKeys(startId, count) {
    return Array.from({ length: count }, (_, i) => {
      const id = startId + i;
      const priv = S.PrivateKey.generate();
      const rec = S.PreKeyRecord.new(id, priv.getPublicKey(), priv);
      return { id, record: u8(rec.serialize()), publicKey: u8(priv.getPublicKey().serialize()) };
    });
  },
  async encrypt({ local, peer, session, bundle, plaintext, now, senderCertificate }) {
    const st = new CallStores(S.IdentityKeyPair.deserialize(Buffer.from(local.identityKeyPair)), local.registrationId, session);
    const addr = address(peer);
    if (bundle) {
      const b = S.PreKeyBundle.new(
        bundle.registrationId, bundle.deviceId,
        bundle.preKey ? bundle.preKey.id : null, bundle.preKey ? S.PublicKey.deserialize(Buffer.from(bundle.preKey.publicKey)) : null,
        bundle.signedPreKey.id, S.PublicKey.deserialize(Buffer.from(bundle.signedPreKey.publicKey)), Buffer.from(bundle.signedPreKey.signature),
        S.PublicKey.deserialize(Buffer.from(bundle.identityKey)),
        bundle.kyberPreKey.id, S.KEMPublicKey.deserialize(Buffer.from(bundle.kyberPreKey.publicKey)), Buffer.from(bundle.kyberPreKey.signature),
      );
      await S.processPreKeyBundle(b, addr, st.sessionStore(), st.identityStore(), new Date(now));
    } else if (!st.session) {
      throw new Error('no session and no bundle');
    }
    const m = await S.signalEncrypt(Buffer.from(plaintext), addr, st.sessionStore(), st.identityStore(), new Date(now));
    let type: OutType = m.type() === S.CiphertextMessageType.PreKey ? 'prekey' : 'whisper';
    let body = u8(m.serialize());
    if (senderCertificate) {
      const usmc = S.UnidentifiedSenderMessageContent.new(m, S.SenderCertificate.deserialize(Buffer.from(senderCertificate)), S.ContentHint.Default, null);
      body = u8(await S.sealedSenderEncrypt(usmc, addr, st.identityStore()));
      type = 'sealed';
    }
    const peerIdentity = st.peerIdentity;
    if (!peerIdentity) throw new Error('peer identity unknown');
    return { type, body, session: u8(st.session!.serialize()), peerIdentity: u8(peerIdentity.serialize()) };
  },
  async openSealed({ local, body, trustRoot, now }) {
    const st = new CallStores(S.IdentityKeyPair.deserialize(Buffer.from(local.identityKeyPair)), local.registrationId, null);
    const usmc = await S.sealedSenderDecryptToUsmc(Buffer.from(body), st.identityStore());
    const cert = usmc.senderCertificate();
    if (!cert.validate(S.PublicKey.deserialize(Buffer.from(trustRoot)), now)) throw new Error('invalid sender certificate');
    const t = usmc.msgType();
    const type: CipherType = t === S.CiphertextMessageType.PreKey ? 'prekey' : t === S.CiphertextMessageType.Whisper ? 'whisper' : (() => { throw new Error('unsupported sealed content'); })();
    return { sender: { name: cert.senderUuid(), deviceId: cert.senderDeviceId() }, senderIdentity: u8(cert.key().serialize()), type, body: u8(usmc.contents()) };
  },
  async newKeyPair() {
    const k = S.PrivateKey.generate();
    return { publicKey: u8(k.getPublicKey().serialize()), privateKey: u8(k.serialize()) };
  },
  async hpkeSeal(publicKey, plaintext, info) {
    return u8(S.PublicKey.deserialize(Buffer.from(publicKey)).seal(Buffer.from(plaintext), info));
  },
  async hpkeOpen(privateKey, ciphertext, info) {
    return u8(S.PrivateKey.deserialize(Buffer.from(privateKey)).open(Buffer.from(ciphertext), info));
  },
  async preKeyIds(body) {
    const m = S.PreKeySignalMessage.deserialize(Buffer.from(body));
    return { preKeyId: m.preKeyId(), signedPreKeyId: m.signedPreKeyId() };
  },
  async decrypt({ local, peer, session, type, body, preKey, signedPreKeys, kyberPreKeys }) {
    const pre = new Map<number, SL.PreKeyRecord>();
    if (preKey) { const r = S.PreKeyRecord.deserialize(Buffer.from(preKey)); pre.set(r.id(), r); }
    const signed = new Map(signedPreKeys.map((b) => { const r = S.SignedPreKeyRecord.deserialize(Buffer.from(b)); return [r.id(), r] as const; }));
    const kyber = new Map(kyberPreKeys.map((b) => { const r = S.KyberPreKeyRecord.deserialize(Buffer.from(b)); return [r.id(), r] as const; }));
    const st = new CallStores(S.IdentityKeyPair.deserialize(Buffer.from(local.identityKeyPair)), local.registrationId, session, pre, signed, kyber);
    const addr = address(peer);
    let plaintext: Uint8Array;
    if (type === 'prekey') {
      plaintext = await S.signalDecryptPreKey(S.PreKeySignalMessage.deserialize(Buffer.from(body)), addr,
        st.sessionStore(), st.identityStore(), st.preKeyStore(), st.signedStore(), st.kyberStore());
    } else {
      if (!st.session) throw new Error('no session');
      plaintext = await S.signalDecrypt(S.SignalMessage.deserialize(Buffer.from(body)), addr, st.sessionStore(), st.identityStore());
    }
    const peerIdentity = st.peerIdentity;
    if (!peerIdentity) throw new Error('peer identity unknown');
    return {
      plaintext: u8(plaintext), session: u8(st.session!.serialize()), peerIdentity: u8(peerIdentity.serialize()),
      usedPreKeyId: st.usedPreKeyId, usedKyberPreKeyId: st.usedKyberPreKeyId,
    };
  },
  async safetyNumber(i) {
    const f = fingerprint(i);
    return { digits: f.displayableFingerprint().toString(), scannable: u8(f.scannableFingerprint().toBuffer()) };
  },
  async compareScannable(i) {
    try {
      return fingerprint(i).scannableFingerprint().compare(S.ScannableFingerprint._fromBuffer(Buffer.from(i.scanned)));
    } catch { return false; }
  },
};
