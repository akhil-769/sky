/**
 * Signal sessions for SKY: registering this device's keys, starting sessions from
 * bundles, encrypting for every device a person has, decrypting, topping up
 * prekeys, and the identity-key policy. All crypto is in `SignalCore` (libsignal).
 *
 * Operations run one at a time (a ratchet must never be advanced concurrently).
 */
import { strFromU8, strToU8 } from '@/features/messaging/utf8';
import { pad, unpad } from '@/features/security/padding';
import type { Bytes, CipherType, LocalIdentity, PeerAddress, PublicBundle, SignalCore } from './core';
import type { SignalStore } from './store';
import { decodeEnvelope, encodeEnvelope, type WireEntry } from './wire';

export type BundleDevice = {
  device_id: number; registration_id: number; identity_key: string; identity_signature: string; device_key: string;
  device_uuid: string;
  signed_prekey: { id: number; public_key: string; signature: string };
  kyber_prekey: { id: number; public_key: string; signature: string };
  prekey?: { id: number; public_key: string };
};

/** The server calls the manager needs (see server/src/routes/signal.rs). */
export type SignalApi = {
  upload(body: Record<string, unknown>): Promise<{ device_id: number; prekeys: number; kyber_prekeys: number }>;
  count(): Promise<{ prekeys: number; kyber_prekeys: number; registered: boolean }>;
  bundles(username: string): Promise<{ devices: BundleDevice[] }>;
};

export type Me = {
  username: string;
  /** This device's server id (uuid), for the identity binding signature. */
  deviceUuid: string;
  sign(parts: string[]): string;
  /** Check a "SKY-v1|…" Ed25519 proof against a device key (base64url). */
  verify(deviceKey: string, parts: string[], signature: string): boolean;
  loadIdentity(): Promise<string | null>;
  saveIdentity(v: string): Promise<void>;
};

export type IdentityEvent = { name: string; change: 'changed'; wasVerified: boolean };

export class UntrustedIdentityError extends Error {
  constructor(readonly name: string) { super(`identity for ${name} changed and needs approval`); }
}

/** A message from `from` that couldn't be decrypted. `duplicate`: already received
 * (a replay or a resend), which needs no retry. */
export class DecryptError extends Error {
  constructor(readonly from: string, readonly duplicate: boolean, cause: unknown) {
    super(`could not decrypt a message from ${from}`);
    this.cause = cause;
  }
}

/** libsignal's duplicate-message error, by name: Node (code), Java/Kotlin and Swift (class or message). */
export function isDuplicateError(e: unknown): boolean {
  const o = e as { code?: unknown; message?: unknown; name?: unknown } | null;
  return /duplicate/i.test(`${o?.code ?? ''} ${o?.name ?? ''} ${o?.message ?? ''}`);
}

const ONE_TIME = 100;      // EC one-time prekeys kept on the server
const KYBER_ONE_TIME = 20; // ML-KEM one-time prekeys (each record is ~5 KB)
const REFILL_BELOW = 25;
const KEEP_SIGNED = 3;
const ROTATE_SIGNED_MS = 2 * 86_400_000;

type B64 = { enc(b: Bytes): string; dec(s: string): Bytes };

export class SignalManager {
  private queue: Promise<unknown> = Promise.resolve();
  private local: (LocalIdentity & { identityKey: Bytes }) | null = null;
  private myDevice = 0;
  onIdentityChange: (e: IdentityEvent) => void = () => {};
  /** Sealed-sender trust root (33 bytes). Without it, sealed envelopes are refused. */
  trustRoot: Bytes | null = null;

  constructor(private core: SignalCore, private store: SignalStore, private api: SignalApi, private me: Me, private b64: B64) {}

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  get deviceId(): number { return this.myDevice; }

  /** Create this device's Signal identity if needed, publish keys, and top up prekeys. */
  ensureReady(): Promise<void> {
    return this.serial(async () => {
      await this.loadLocal();
      const c = await this.api.count();
      if (!c.registered) await this.uploadFresh();
      else {
        if (c.prekeys < REFILL_BELOW || c.kyber_prekeys < Math.min(REFILL_BELOW, KYBER_ONE_TIME / 2)) await this.topUp(c);
      }
    });
  }

  private async loadLocal() {
    if (this.local) return;
    const saved = await this.me.loadIdentity();
    if (saved) {
      const j = JSON.parse(saved) as { ikp: string; ik: string; reg: number };
      this.local = { identityKeyPair: this.b64.dec(j.ikp), identityKey: this.b64.dec(j.ik), registrationId: j.reg };
    } else {
      const id = await this.core.newIdentity();
      await this.me.saveIdentity(JSON.stringify({ ikp: this.b64.enc(id.identityKeyPair), ik: this.b64.enc(id.identityKey), reg: id.registrationId }));
      this.local = id;
    }
    const d = await this.store.getKv('device_id');
    if (d) this.myDevice = Number(strFromU8(d));
  }

  private identityFields() {
    const ik = this.b64.enc(this.local!.identityKey);
    return { registration_id: this.local!.registrationId, identity_key: ik, identity_signature: this.me.sign(['signal-id', this.me.deviceUuid, ik]) };
  }

  private async uploadFresh() {
    const now = Date.now();
    const spk = await this.core.newSignedPreKey(this.local!.identityKeyPair, (await this.store.maxLocalKeyId('signed')) + 1, now);
    const last = await this.core.newKyberPreKey(this.local!.identityKeyPair, (await this.store.maxLocalKeyId('kyber_last')) + 1, now);
    await this.store.saveLocalKey('signed', spk.id, spk.record);
    await this.store.saveLocalKey('kyber_last', last.id, last.record);
    const { ec, ky } = await this.makeOneTime(ONE_TIME, KYBER_ONE_TIME);
    const r = await this.api.upload({
      ...this.identityFields(),
      signed_prekey: { id: spk.id, public_key: this.b64.enc(spk.publicKey), signature: this.b64.enc(spk.signature) },
      kyber_last_resort: { id: last.id, public_key: this.b64.enc(last.publicKey), signature: this.b64.enc(last.signature) },
      prekeys: ec, kyber_prekeys: ky,
    });
    await this.setDevice(r.device_id);
  }

  private async topUp(c: { prekeys: number; kyber_prekeys: number }) {
    const { ec, ky } = await this.makeOneTime(Math.max(0, ONE_TIME - c.prekeys), Math.max(0, KYBER_ONE_TIME - c.kyber_prekeys));
    const r = await this.api.upload({ ...this.identityFields(), prekeys: ec, kyber_prekeys: ky });
    await this.setDevice(r.device_id);
  }

  /** App start / return to foreground: register or top up, and rotate the signed prekey every 2 days. */
  async maintain(now = Date.now()): Promise<void> {
    await this.ensureReady();
    const last = await this.store.getKv('spk_rotated_at');
    const at = last ? Number(strFromU8(last)) : 0;
    if (!at) await this.store.setKv('spk_rotated_at', strToU8(String(now))); // first upload just made one
    else if (now - at > ROTATE_SIGNED_MS) await this.rotateSignedPreKey(now);
  }

  /** Rotate the signed prekey (Signal does this every few days). Old ones are kept briefly. */
  rotateSignedPreKey(now = Date.now()): Promise<void> {
    return this.serial(async () => {
      await this.loadLocal();
      await this.store.setKv('spk_rotated_at', strToU8(String(now)));
      const spk = await this.core.newSignedPreKey(this.local!.identityKeyPair, (await this.store.maxLocalKeyId('signed')) + 1, Date.now());
      await this.store.saveLocalKey('signed', spk.id, spk.record);
      await this.api.upload({ ...this.identityFields(), signed_prekey: { id: spk.id, public_key: this.b64.enc(spk.publicKey), signature: this.b64.enc(spk.signature) } });
      await this.store.pruneSigned(KEEP_SIGNED);
    });
  }

  private async makeOneTime(nEc: number, nKy: number) {
    const ecStart = (await this.store.maxLocalKeyId('ec')) + 1;
    const ecKeys = nEc ? await this.core.newPreKeys(ecStart, nEc) : [];
    for (const k of ecKeys) await this.store.saveLocalKey('ec', k.id, k.record);
    const kyStart = (await this.store.maxLocalKeyId('kyber')) + 1;
    const ky = [];
    for (let i = 0; i < nKy; i++) {
      const k = await this.core.newKyberPreKey(this.local!.identityKeyPair, kyStart + i, Date.now());
      await this.store.saveLocalKey('kyber', k.id, k.record);
      ky.push({ id: k.id, public_key: this.b64.enc(k.publicKey), signature: this.b64.enc(k.signature) });
    }
    return { ec: ecKeys.map((k) => ({ id: k.id, public_key: this.b64.enc(k.publicKey) })), ky };
  }

  private async setDevice(id: number) {
    this.myDevice = id;
    await this.store.setKv('device_id', strToU8(String(id)));
  }

  private same(a: Bytes, b: Bytes) { return a.length === b.length && a.every((x, i) => x === b[i]); }

  /** Identity policy, applied to every key we see for a person. My own other devices
   * must carry my identity key: anything else is refused, never approved. */
  private async observe(name: string, key: Bytes) {
    if (name === this.me.username) {
      if (!this.same(key, this.local!.identityKey)) throw new Error('own device with a different identity');
      return;
    }
    const before = await this.store.peer(name);
    const r = await this.store.observeIdentity(name, key);
    if (r === 'changed') this.onIdentityChange({ name, change: 'changed', wasVerified: !!before?.verified });
  }

  /**
   * Encrypt one message for every device `name` has. Returns the envelope body and
   * the device ids it was encrypted for: the server refuses the send if that list is
   * out of date (`device_mismatch`), and the caller then calls `resetSession` and
   * tries again, which fetches fresh bundles.
   */
  encrypt(name: string, plaintext: Bytes, opts: { senderCertificate?: Bytes } = {}): Promise<{ body: Bytes; devices: number[]; sealed: boolean }> {
    return this.serial(async () => {
      await this.loadLocal();
      const peer = await this.store.peer(name);
      if (peer?.needsApproval) throw new UntrustedIdentityError(name);
      let devices = await this.store.sessionDevices(name);
      const bundles = new Map<number, PublicBundle>();
      if (devices.length === 0) {
        const r = await this.api.bundles(name);
        for (const d of r.devices) {
          // The identity must be signed by that device's SKY key.
          if (!this.me.verify(d.device_key, ['signal-id', d.device_uuid, d.identity_key], d.identity_signature)) continue;
          bundles.set(d.device_id, this.toBundle(d));
        }
        if (bundles.size === 0) {
          if (name === this.me.username) return { body: new Uint8Array(), devices: [], sealed: false }; // no other devices
          throw new Error('no usable keys');
        }
        // Linked devices share the account's identity key, as in Signal (the server
        // refuses a different one), so every bundle must carry the same key.
        const keys = [...bundles.values()].map((b) => b.identityKey);
        if (keys.some((k) => !this.same(k, keys[0]!))) throw new Error('devices disagree on identity');
        await this.observe(name, keys[0]!);
        const after = await this.store.peer(name);
        if (after?.needsApproval) throw new UntrustedIdentityError(name);
        devices = [...bundles.keys()];
      }
      const entries: WireEntry[] = [];
      const padded = pad(plaintext);
      for (const deviceId of devices) {
        const out = await this.core.encrypt({
          local: this.local!, peer: { name, deviceId }, session: await this.store.session(name, deviceId),
          bundle: bundles.get(deviceId), plaintext: padded, now: Date.now(),
          ...(opts.senderCertificate ? { senderCertificate: opts.senderCertificate } : {}),
        });
        await this.store.saveSession(name, deviceId, out.session);
        entries.push({ deviceId, type: out.type, body: out.body });
      }
      return { body: encodeEnvelope({ senderDevice: this.myDevice, entries }), devices, sealed: !!opts.senderCertificate };
    });
  }

  /** Decrypt an envelope body from `name`. Returns null if it isn't for this device. */
  async decrypt(name: string, body: Bytes): Promise<Bytes | null> {
    return (await this.receive(name, body))?.plaintext ?? null;
  }

  /**
   * Decrypt an envelope. `from` is the sender the relay named, or null for a sealed
   * envelope, whose sender comes from its certificate (checked against the trust
   * root and expiry, and bound by libsignal to the key that sealed it). Returns null
   * if the envelope has nothing for this device, or if `acceptSealedFrom` refuses the
   * sealed sender: that check runs before the inner message is touched, so a stranger
   * can't create sessions, use up prekeys or pin an identity here.
   */
  receive(from: string | null, body: Bytes, opts: { acceptSealedFrom?: (name: string) => Promise<boolean> } = {}): Promise<{ from: string; plaintext: Bytes; sealed: boolean } | null> {
    return this.serial(async () => {
      await this.loadLocal();
      const w = decodeEnvelope(body);
      if (!w) throw new Error('malformed envelope');
      const mine = w.entries.find((e) => e.deviceId === this.myDevice);
      if (!mine) return null;
      if (mine.type !== 'sealed') {
        if (from === null) throw new Error('unsealed envelope without a sender');
        const peer = { name: from, deviceId: w.senderDevice };
        return { from, plaintext: await this.guard(from, () => this.openInner(peer, mine.type as CipherType, mine.body)), sealed: false };
      }
      if (!this.trustRoot) throw new Error('no trust root for sealed sender');
      const o = await this.core.openSealed({ local: this.local!, body: mine.body, trustRoot: this.trustRoot, now: Date.now() });
      if (from !== null && from !== o.sender.name) throw new Error('sealed sender does not match the relay');
      if (opts.acceptSealedFrom && !(await opts.acceptSealedFrom(o.sender.name))) return null;
      const plaintext = await this.guard(o.sender.name, () => this.openInner(o.sender, o.type, o.body, o.senderIdentity));
      return { from: o.sender.name, plaintext, sealed: true };
    });
  }

  private async guard<T>(from: string, fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) { throw new DecryptError(from, isDuplicateError(e), e); }
  }

  /** This device's small key–value store in the encrypted database (sealed-sender state). */
  get kv(): { getKv(k: string): Promise<Bytes | null>; setKv(k: string, v: Bytes): Promise<void> } {
    return { getKv: (k) => this.store.getKv(k), setKv: (k, v) => this.store.setKv(k, v) };
  }

  private async openInner(peer: PeerAddress, type: CipherType, body: Bytes, certIdentity?: Bytes): Promise<Bytes> {
    const name = peer.name;
    if (name === this.me.username && peer.deviceId === this.myDevice) throw new Error('message from this device');
    let preKey: Bytes | undefined;
    if (type === 'prekey') {
      const ids = await this.core.preKeyIds(body);
      if (ids.preKeyId != null) preKey = (await this.store.localKey('ec', ids.preKeyId)) ?? undefined;
    }
    const out = await this.core.decrypt({
      local: this.local!, peer, session: await this.store.session(name, peer.deviceId), type, body,
      preKey, signedPreKeys: await this.store.localKeys('signed'),
      kyberPreKeys: type === 'prekey' ? [...await this.store.localKeys('kyber'), ...await this.store.localKeys('kyber_last')] : [],
    });
    if (certIdentity && !this.same(certIdentity, out.peerIdentity)) throw new Error('certificate identity does not match the session');
    // Apply the identity policy before keeping anything from this message.
    await this.observe(name, out.peerIdentity);
    await this.store.saveSession(name, peer.deviceId, out.session);
    // One-time keys are used once: delete their private halves now.
    if (out.usedPreKeyId != null) await this.store.deleteLocalKey('ec', out.usedPreKeyId);
    if (out.usedKyberPreKeyId != null) await this.store.deleteLocalKey('kyber', out.usedKyberPreKeyId);
    const plain = unpad(out.plaintext);
    if (!plain) throw new Error('bad padding');
    return plain;
  }

  /** Their key changed or they reinstalled: start fresh from new bundles next time. */
  resetSession(name: string): Promise<void> {
    return this.serial(() => this.store.dropSessions(name));
  }

  async safetyNumber(name: string): Promise<{ digits: string; scannable: Bytes; verified: boolean } | null> {
    await this.loadLocal();
    const p = await this.store.peer(name);
    if (!p) return null;
    const n = await this.core.safetyNumber({ localName: this.me.username, localIdentity: this.local!.identityKey, peerName: name, peerIdentity: p.identityKey });
    return { ...n, verified: p.verified };
  }
  async verifyScanned(name: string, scanned: Bytes): Promise<boolean> {
    await this.loadLocal();
    const p = await this.store.peer(name);
    if (!p) return false;
    const ok = await this.core.compareScannable({ localName: this.me.username, localIdentity: this.local!.identityKey, peerName: name, peerIdentity: p.identityKey, scanned });
    if (ok) await this.store.setVerified(name, true);
    return ok;
  }
  setVerified(name: string, v: boolean) { return this.store.setVerified(name, v); }
  approveIdentity(name: string) { return this.store.approve(name); }
  peerIdentity(name: string) { return this.store.peer(name); }
  /** This account's identity public key (33 bytes), once loaded. */
  localIdentityKey(): Bytes | null { return this.local?.identityKey ?? null; }
  forget(name: string) { return this.serial(() => this.store.forgetPeer(name)); }

  private toBundle(d: BundleDevice): PublicBundle {
    const k = this.b64.dec;
    return {
      registrationId: d.registration_id, deviceId: d.device_id, identityKey: k(d.identity_key),
      signedPreKey: { id: d.signed_prekey.id, publicKey: k(d.signed_prekey.public_key), signature: k(d.signed_prekey.signature) },
      kyberPreKey: { id: d.kyber_prekey.id, publicKey: k(d.kyber_prekey.public_key), signature: k(d.kyber_prekey.signature) },
      ...(d.prekey ? { preKey: { id: d.prekey.id, publicKey: k(d.prekey.public_key) } } : {}),
    };
  }
}
