/**
 * @jest-environment node
 *
 * SignalManager end to end on the official libsignal (Node) and SQLite, against an
 * in-memory directory that behaves like the server's (one-time keys claimed once).
 */
import { nodeSignalCore as core } from '../testsupport/nodeSignalCore';
import { memorySql } from '../testsupport/nodeSql';
import { migrate } from '@/storage/sql';
import { SignalStore } from '@/features/security/signal/store';
import { SignalManager, UntrustedIdentityError, type BundleDevice, type SignalApi } from '@/features/security/signal/manager';
import { createDeviceKey, signProof, verifyProof } from '@/features/identity/deviceKey';
import { b64url, fromB64url } from '@/lib/b64';
import { decodeEnvelope } from '@/features/security/signal/wire';

jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(require('crypto').randomBytes(n)) }));

type Stored = { reg: number; ik: string; sig: string; deviceKey: string; uuid: string; signed?: BundleDevice['signed_prekey']; last?: BundleDevice['kyber_prekey']; ec: { id: number; public_key: string }[]; ky: BundleDevice['kyber_prekey'][] };
class Directory {
  accounts = new Map<string, Map<number, Stored>>();
  api(username: string, deviceUuid: string, deviceKey: string): SignalApi {
    return {
      upload: async (b: any) => {
        const devs = this.accounts.get(username) ?? new Map<number, Stored>();
        this.accounts.set(username, devs);
        let id = [...devs.entries()].find(([, d]) => d.uuid === deviceUuid)?.[0];
        if (!id) { id = devs.size + 1; devs.set(id, { reg: b.registration_id, ik: b.identity_key, sig: b.identity_signature, deviceKey, uuid: deviceUuid, ec: [], ky: [] }); }
        const d = devs.get(id)!;
        if (b.signed_prekey) d.signed = b.signed_prekey;
        if (b.kyber_last_resort) d.last = b.kyber_last_resort;
        d.ec.push(...(b.prekeys ?? [])); d.ky.push(...(b.kyber_prekeys ?? []));
        return { device_id: id, prekeys: d.ec.length, kyber_prekeys: d.ky.length };
      },
      count: async () => {
        const d = [...(this.accounts.get(username)?.values() ?? [])].find((x) => x.uuid === deviceUuid);
        return { prekeys: d?.ec.length ?? 0, kyber_prekeys: d?.ky.length ?? 0, registered: !!d?.signed };
      },
      bundles: async (peer: string) => {
        const devs = this.accounts.get(peer);
        if (!devs) throw new Error('no_keys');
        return { devices: [...devs.entries()].map(([id, d]) => {
          const pre = d.ec.shift();
          return {
            device_id: id, registration_id: d.reg, identity_key: d.ik, identity_signature: d.sig, device_key: d.deviceKey, device_uuid: d.uuid,
            signed_prekey: d.signed!, kyber_prekey: d.ky.shift() ?? d.last!, ...(pre ? { prekey: pre } : {}),
          };
        }) };
      },
    };
  }
  /** A restore: the account's old devices are gone. */
  revoke(username: string) { this.accounts.delete(username); }
}

async function client(dir: Directory, username: string) {
  const db = memorySql(); await migrate(db);
  const key = createDeviceKey();
  const uuid = `dev-${username}-${Math.random()}`;
  let identity: string | null = null;
  const m = new SignalManager(core, new SignalStore(db), dir.api(username, uuid, b64url(key.publicKey)), {
    username, deviceUuid: uuid,
    sign: (parts) => signProof(key, parts),
    verify: (pk, parts, sig) => verifyProof(fromB64url(pk), parts, fromB64url(sig)),
    loadIdentity: async () => identity, saveIdentity: async (v) => { identity = v; },
  }, { enc: b64url, dec: fromB64url });
  const events: unknown[] = [];
  m.onIdentityChange = (e) => events.push(e);
  await m.ensureReady();
  return { m, db, events };
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);

describe('SignalManager', () => {
  it('registers, then talks both ways over Signal sessions', async () => {
    const dir = new Directory();
    const alice = await client(dir, 'alice'), bob = await client(dir, 'bob');
    expect(await dir.api('bob', '', '').count()).toBeDefined();
    const e1 = await alice.m.encrypt('bob', enc('hi bob'));
    expect(e1.devices).toEqual([1]);
    expect(decodeEnvelope(e1.body)!.entries[0]!.type).toBe('prekey');
    expect(dec(await bob.m.decrypt('alice', e1.body))).toBe('hi bob');
    for (let i = 0; i < 3; i++) {
      const r = await bob.m.encrypt('alice', enc(`reply ${i}`));
      expect(decodeEnvelope(r.body)!.entries[0]!.type).toBe('whisper');
      expect(dec(await alice.m.decrypt('bob', r.body))).toBe(`reply ${i}`);
    }
    // Bob's used one-time keys are gone from his phone.
    const left = await bob.db.all<{ kind: string; n: number }>("SELECT kind, count(*) AS n FROM signal_local_keys GROUP BY kind ORDER BY kind");
    expect(left).toEqual([{ kind: 'ec', n: 99 }, { kind: 'kyber', n: 19 }, { kind: 'kyber_last', n: 1 }, { kind: 'signed', n: 1 }]);
  });

  it('pads lengths, and refuses tampered envelopes', async () => {
    const dir = new Directory();
    const alice = await client(dir, 'alice'), bob = await client(dir, 'bob');
    const short = await alice.m.encrypt('bob', enc('a'));
    await bob.m.decrypt('alice', short.body);
    // Once Bob replies, Alice sends ordinary (whisper) messages, whose last bytes are the MAC.
    await alice.m.decrypt('bob', (await bob.m.encrypt('alice', enc('ack'))).body);
    const s1 = await alice.m.encrypt('bob', enc('b'));
    const s2 = await alice.m.encrypt('bob', enc('x'.repeat(200)));
    expect(s1.body.length).toBe(s2.body.length); // same 256-byte bucket
    expect(decodeEnvelope(s1.body)!.entries[0]!.type).toBe('whisper');
    const bad = new Uint8Array(s1.body); bad[bad.length - 5]! ^= 0xff;
    await expect(bob.m.decrypt('alice', bad)).rejects.toThrow();
    expect(dec(await bob.m.decrypt('alice', s2.body))).toBe('x'.repeat(200));
  });

  it('safety numbers match, and scanning verifies', async () => {
    const dir = new Directory();
    const alice = await client(dir, 'alice'), bob = await client(dir, 'bob');
    await bob.m.decrypt('alice', (await alice.m.encrypt('bob', enc('hi'))).body);
    const a = await alice.m.safetyNumber('bob'), b = await bob.m.safetyNumber('alice');
    expect(a!.digits).toBe(b!.digits);
    expect(a!.verified).toBe(false);
    expect(await alice.m.verifyScanned('bob', b!.scannable)).toBe(true);
    expect((await alice.m.safetyNumber('bob'))!.verified).toBe(true);
  });

  it('a key change is reported, and blocks sending if they were verified', async () => {
    const dir = new Directory();
    const alice = await client(dir, 'alice'); let bob = await client(dir, 'bob');
    await bob.m.decrypt('alice', (await alice.m.encrypt('bob', enc('hi'))).body);
    await alice.m.setVerified('bob', true);

    // Bob restores on a new phone: new identity, new device.
    dir.revoke('bob');
    bob = await client(dir, 'bob');
    await alice.m.resetSession('bob'); // what the app does on `device_mismatch`
    await expect(alice.m.encrypt('bob', enc('still you?'))).rejects.toBeInstanceOf(UntrustedIdentityError);
    expect(alice.events).toEqual([{ name: 'bob', change: 'changed', wasVerified: true }]);
    expect((await alice.m.peerIdentity('bob'))!.verified).toBe(false);

    await alice.m.approveIdentity('bob');
    const e = await alice.m.encrypt('bob', enc('ok, new phone'));
    expect(dec(await bob.m.decrypt('alice', e.body))).toBe('ok, new phone');
  });

  it('an unverified key change is reported but does not block', async () => {
    const dir = new Directory();
    const alice = await client(dir, 'alice'); let bob = await client(dir, 'bob');
    await bob.m.decrypt('alice', (await alice.m.encrypt('bob', enc('hi'))).body);
    dir.revoke('bob'); bob = await client(dir, 'bob');
    await alice.m.resetSession('bob');
    const e = await alice.m.encrypt('bob', enc('hello again'));
    expect(alice.events).toEqual([{ name: 'bob', change: 'changed', wasVerified: false }]);
    expect(dec(await bob.m.decrypt('alice', e.body))).toBe('hello again');
  });

  it('refuses a bundle whose identity is not signed by that device', async () => {
    const dir = new Directory();
    const alice = await client(dir, 'alice'); await client(dir, 'bob');
    const d = dir.accounts.get('bob')!.get(1)!;
    d.sig = signProof(createDeviceKey(), ['signal-id', d.uuid, d.ik]);
    await expect(alice.m.encrypt('bob', enc('x'))).rejects.toThrow('no usable keys');
  });

  it('tops up one-time prekeys when they run low', async () => {
    const dir = new Directory();
    const bob = await client(dir, 'bob');
    const store = dir.accounts.get('bob')!.get(1)!;
    store.ec.splice(0, 90); store.ky.splice(0, 15);
    await bob.m.ensureReady();
    expect([store.ec.length, store.ky.length]).toEqual([100, 20]);
  });

  it('rotates the signed prekey every two days, and old messages still decrypt', async () => {
    const dir = new Directory();
    const alice = await client(dir, 'alice'), bob = await client(dir, 'bob');
    const t0 = Date.now();
    await bob.m.maintain(t0);
    const first = dir.accounts.get('bob')!.get(1)!.signed!.id;
    const m1 = await alice.m.encrypt('bob', enc('sent before rotation'));
    await bob.m.maintain(t0 + 86_400_000); // one day: no rotation
    expect(dir.accounts.get('bob')!.get(1)!.signed!.id).toBe(first);
    await bob.m.maintain(t0 + 3 * 86_400_000);
    expect(dir.accounts.get('bob')!.get(1)!.signed!.id).toBeGreaterThan(first);
    expect(dec(await bob.m.decrypt('alice', m1.body))).toBe('sent before rotation'); // old signed key kept
  });
});
