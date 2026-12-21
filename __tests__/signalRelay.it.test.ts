/**
 * @jest-environment node
 *
 * Integration: two clients made of SKY's real modules (SignalManager on Signal's
 * official libsignal, SQLite storage) talking through the real Rust server.
 * Runs when SKY_IT_API points at a server (CI starts one); skipped otherwise.
 */
import { nodeSignalCore as core } from '../testsupport/nodeSignalCore';
import { memorySql } from '../testsupport/nodeSql';
import { migrate } from '@/storage/sql';
import { SignalStore } from '@/features/security/signal/store';
import { SignalManager } from '@/features/security/signal/manager';
import { createDeviceKey, signProof, verifyProof, type DeviceKey } from '@/features/identity/deviceKey';
import { b64url, fromB64url } from '@/lib/b64';

jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n)) }));

const API = process.env.SKY_IT_API;
const it_ = API ? it : it.skip;

// jest-expo stubs fetch, so talk HTTP with Node's own module.
const http = jest.requireActual('http') as typeof import('http');
function call<T>(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; json: T }> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(API + path, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data ? { 'content-length': Buffer.byteLength(data) } : {}) },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { let json: unknown = {}; try { json = JSON.parse(buf); } catch { /* empty body */ } resolve({ status: res.statusCode ?? 0, json: json as T }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function register(name: string, key: DeviceKey = createDeviceKey()) {
  const c = (await call<{ challenge_id: string; nonce: string }>('POST', '/v1/auth/challenge', undefined, { purpose: 'register' })).json;
  const pk = b64url(key.publicKey);
  const r = await call<{ access_token: string; device_id: string }>('POST', '/v1/accounts', undefined, {
    challenge_id: c.challenge_id, username: name, public_key: pk,
    signature: signProof(key, ['register', c.nonce, name, pk]), recovery_verifier: b64url(new Uint8Array(32).fill(name.length)),
  });
  expect(r.status).toBe(200);
  return { name, key, token: r.json.access_token, device: r.json.device_id };
}
type Acct = Awaited<ReturnType<typeof register>>;

async function signalClient(a: Acct) {
  const db = memorySql(); await migrate(db);
  let identity: string | null = null;
  const m = new SignalManager(core, new SignalStore(db), {
    upload: async (b) => { const r = await call<any>('PUT', '/v1/keys', a.token, b); if (r.status !== 200) throw new Error(JSON.stringify(r.json)); return r.json; },
    count: async () => (await call<any>('GET', '/v1/keys/count', a.token)).json,
    bundles: async (u) => { const r = await call<any>('GET', `/v1/keys/${u}`, a.token); if (r.status !== 200) throw new Error(r.json.error); return r.json; },
  }, {
    username: a.name, deviceUuid: a.device, sign: (p) => signProof(a.key, p),
    verify: (pk, p, s) => verifyProof(fromB64url(pk), p, fromB64url(s)),
    loadIdentity: async () => identity, saveIdentity: async (v) => { identity = v; },
  }, { enc: b64url, dec: fromB64url });
  await m.ensureReady();
  return m;
}

async function send(from: Acct, m: SignalManager, to: string, text: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { body, devices } = await m.encrypt(to, new TextEncoder().encode(text));
    const r = await call<any>('POST', '/v1/messages', from.token, { to, kind: 'message', body: b64url(body), ttl: 300, devices });
    if (r.status === 200) return;
    if (r.json.error !== 'device_mismatch') throw new Error(JSON.stringify(r.json));
    await m.resetSession(to); // their devices changed: fetch fresh bundles and retry
  }
  throw new Error('send failed');
}

async function receive(me: Acct, m: SignalManager) {
  const r = await call<{ envelopes: { id: string; from: string; body: string }[] }>('GET', '/v1/messages', me.token);
  const out: string[] = [];
  for (const e of r.json.envelopes) {
    const pt = await m.decrypt(e.from, fromB64url(e.body));
    if (pt) out.push(new TextDecoder().decode(pt));
  }
  await call('POST', '/v1/messages/ack', me.token, { ids: r.json.envelopes.map((e) => e.id) });
  return out;
}

const uniq = (p: string) => p + Math.random().toString(36).slice(2, 8);

it_('two real clients exchange Signal messages through the server, across a restore', async () => {
  const a = await register(uniq('ita')); let b = await register(uniq('itb'));
  await call('POST', '/v1/requests', a.token, { username: b.name });
  const req = (await call<any>('GET', '/v1/requests', b.token)).json.incoming[0].id;
  expect((await call('POST', `/v1/requests/${req}/accept`, b.token, {})).status).toBe(200);

  const ma = await signalClient(a); let mb = await signalClient(b);
  await send(a, ma, b.name, 'hello over signal');
  expect(await receive(b, mb)).toEqual(['hello over signal']);
  await send(b, mb, a.name, 'hi back');
  await send(b, mb, a.name, 'and again');
  expect(await receive(a, ma)).toEqual(['hi back', 'and again']);

  // The server only ever held ciphertext: nothing it stored contains the text.
  // (Checked by sending a marker and reading the raw envelope.)
  await send(a, ma, b.name, 'MARKER-plaintext');
  const raw = (await call<any>('GET', '/v1/messages', b.token)).json.envelopes[0].body as string;
  expect(new TextDecoder('latin1').decode(fromB64url(raw))).not.toContain('MARKER');
  expect(await receive(b, mb)).toEqual(['MARKER-plaintext']);

  // B restores on a new phone (new device key, new Signal identity, device 2).
  const c = (await call<any>('POST', '/v1/auth/challenge', undefined, { purpose: 'recover' })).json;
  const nk = createDeviceKey(); const npk = b64url(nk.publicKey);
  const rec = await call<any>('POST', '/v1/recovery', undefined, {
    challenge_id: c.challenge_id, username: b.name, new_public_key: npk,
    signature: signProof(nk, ['recover', c.nonce, b.name, npk]),
    recovery_verifier: b64url(new Uint8Array(32).fill(b.name.length)),
  });
  expect(rec.status).toBe(200);
  b = { name: b.name, key: nk, token: rec.json.access_token, device: rec.json.device_id };
  mb = await signalClient(b);
  const changes: unknown[] = [];
  ma.onIdentityChange = (e) => changes.push(e);

  await send(a, ma, b.name, 'are you on a new phone?'); // stale device → mismatch → fresh bundle
  expect(changes).toEqual([{ name: b.name, change: 'changed', wasVerified: false }]);
  expect(await receive(b, mb)).toEqual(['are you on a new phone?']);
  await send(b, mb, a.name, 'yes');
  expect(await receive(a, ma)).toEqual(['yes']);
}, 60_000);
