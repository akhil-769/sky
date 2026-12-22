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
import { signalSend } from '@/features/messaging/signalSend';
import { ApiError } from '@/net/api';
import { stripJpegMetadata, hasJpegMetadata } from '@/features/media/jpegClean';
import { openBlob, sealBlob } from '@/features/media/blobCrypto';
import { decodeWire, encodeWire, type Wire, type WireBody } from '@/features/messaging/protocol';
import { encodeLinkQr, newRegistrationId, openLinkPayload, parseLinkQr, sealLinkPayload } from '@/features/identity/linking';

jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n)) }));

const API = process.env.SKY_IT_API;
const it_ = API ? it : it.skip;

// jest-expo stubs fetch, so talk HTTP with Node's own module.
const http = jest.requireActual('http') as typeof import('http');
function call<T>(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T }> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(API + path, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data ? { 'content-length': Buffer.byteLength(data) } : {}), ...headers },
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

async function signalClient(a: Acct, linkedIdentity: string | null = null) {
  const db = memorySql(); await migrate(db);
  let identity: string | null = linkedIdentity;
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
  return Object.assign(m, { identityJson: () => identity! });
}

async function send(from: Acct, m: SignalManager, to: string, text: string) {
  // The app's own send path: on device_mismatch, fresh bundles and one retry.
  await signalSend(m, to, new TextEncoder().encode(text), async (body, devices) => {
    const r = await call<any>('POST', '/v1/messages', from.token, { to, kind: 'message', body: b64url(body), ttl: 300, devices });
    if (r.status !== 200) throw new ApiError(r.status, r.json.error);
    return r.json;
  });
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

async function connect(a: Acct, b: Acct) {
  await call('POST', '/v1/requests', a.token, { username: b.name });
  const req = (await call<any>('GET', '/v1/requests', b.token)).json.incoming[0].id;
  expect((await call('POST', `/v1/requests/${req}/accept`, b.token, {})).status).toBe(200);
}

async function inbox(me: Acct, m: SignalManager) {
  const r = await call<{ envelopes: { id: string; from: string | null; body: string }[] }>('GET', '/v1/messages', me.token);
  const out: { from: string; text: string; sealed: boolean; relayFrom: string | null }[] = [];
  for (const e of r.json.envelopes) {
    const x = await m.receive(e.from, fromB64url(e.body));
    if (x) out.push({ from: x.from, text: new TextDecoder().decode(x.plaintext), sealed: x.sealed, relayFrom: e.from });
  }
  await call('POST', '/v1/messages/ack', me.token, { ids: r.json.envelopes.map((e) => e.id) });
  return out;
}

it_('sealed sender with a server-issued certificate, then a linked device gets everything', async () => {
  const a = await register(uniq('isa')); const b = await register(uniq('isb'));
  await connect(a, b);
  const ma = await signalClient(a); const mb = await signalClient(b);

  // B's access key (shared with A end to end in the app; here directly).
  const key = b64url(new Uint8Array(16).fill(4));
  expect((await call('PUT', '/v1/access-key', b.token, { key })).status).toBe(200);
  // A's certificate, from the server (libsignal v0.110 there, v0.86 here).
  const cert = (await call<{ certificate: string; trust_root: string }>('GET', '/v1/certificate', a.token)).json;
  mb.trustRoot = fromB64url(cert.trust_root);
  const r = await signalSend(ma, b.name, new TextEncoder().encode('sealed through the relay'), async () => { throw new Error('should seal'); }, {
    certificate: fromB64url(cert.certificate),
    post: async (body, devices) => {
      const res = await call<any>('POST', '/v1/messages/sealed', undefined, { to: b.name, body: b64url(body), ttl: 300, devices }, { 'Unidentified-Access-Key': key });
      if (res.status !== 200) throw new ApiError(res.status, res.json.error);
      return res.json;
    },
  });
  expect(r.sealed).toBe(true);
  expect(await inbox(b, mb)).toEqual([{ from: a.name, text: 'sealed through the relay', sealed: true, relayFrom: null }]);

  // B links a laptop. New device: its own key, a provisioning key, a pending link.
  const lk = createDeviceKey(); const prov = await core.newKeyPair();
  const start = (await call<{ link_id: string; poll_token: string }>('POST', '/v1/links', undefined, { device_public_key: b64url(lk.publicKey), name: 'Laptop' })).json;
  const qr = encodeLinkQr({ linkId: start.link_id, deviceKey: b64url(lk.publicKey), provisioningKey: prov.publicKey });
  // Phone scans and approves, sealing the identity to the QR's key.
  const q = parseLinkQr(qr)!;
  const id = JSON.parse(mb.identityJson()) as { ikp: string; ik: string };
  const sealed = await sealLinkPayload(core, q.provisioningKey, { v: 1, username: b.name, skyId: 'x', ikp: id.ikp, ik: id.ik, peers: [] });
  const ok = await call('POST', `/v1/links/${q.linkId}/approve`, b.token, { device_public_key: q.deviceKey, signature: signProof(b.key, ['link', q.linkId, q.deviceKey]), sealed: b64url(sealed) });
  expect(ok.status).toBe(200);
  // Laptop polls, opens, signs in with its own key, keeps the shared identity.
  const poll = (await call<{ status: string; device_id: string; sealed: string }>('GET', `/v1/links/${start.link_id}?token=${encodeURIComponent(start.poll_token)}`)).json;
  expect(poll.status).toBe('approved');
  const payload = (await openLinkPayload(core, prov.privateKey, fromB64url(poll.sealed)))!;
  expect(payload.ik).toBe(id.ik);
  const c = (await call<{ challenge_id: string; nonce: string }>('POST', '/v1/auth/challenge', undefined, { purpose: 'login' })).json;
  const t = await call<{ access_token: string }>('POST', '/v1/auth/session', undefined, { device_id: poll.device_id, challenge_id: c.challenge_id, signature: signProof(lk, ['login', c.nonce, poll.device_id]) });
  expect(t.status).toBe(200);
  const laptop: Acct = { name: b.name, key: lk, token: t.json.access_token, device: poll.device_id };
  const ml = await signalClient(laptop, JSON.stringify({ ikp: payload.ikp, ik: payload.ik, reg: newRegistrationId((n) => new Uint8Array(n).fill(9)) }));
  expect(ml.deviceId).toBe(2);

  // A's next message reaches both of B's devices (stale list → refetch, no key-change warning).
  const changes: unknown[] = [];
  ma.onIdentityChange = (e) => changes.push(e);
  await send(a, ma, b.name, 'to every device');
  expect(changes).toEqual([]);
  expect((await inbox(b, mb)).map((x) => x.text)).toEqual(['to every device']);
  expect((await inbox(laptop, ml)).map((x) => x.text)).toEqual(['to every device']);
  // The phone's reply is copied to the laptop.
  await send(b, mb, b.name, 'sync: replied to a');
  expect(await inbox(laptop, ml)).toEqual([{ from: b.name, text: 'sync: replied to a', sealed: false, relayFrom: b.name }]);
}, 60_000);

function callBytes(method: string, path: string, token: string, body?: Uint8Array): Promise<{ status: number; bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(API + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/octet-stream', 'content-length': body.length } : {}) } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, bytes: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

it_('a view-once photo: metadata stripped, end-to-end encrypted, one look, then gone', async () => {
  const a = await register(uniq('ima')); const b = await register(uniq('imb'));
  await connect(a, b);
  const ma = await signalClient(a); const mb = await signalClient(b);

  // A camera JPEG with GPS in its EXIF block.
  const exif = Array.from(new TextEncoder().encode('Exif\0\0GPS 52.37N 4.89E Pixel 9'));
  const seg = (m: number, p: number[]) => [0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p];
  const original = new Uint8Array([0xff, 0xd8, ...seg(0xe1, exif), ...seg(0xdb, new Array(65).fill(1)), ...seg(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 3, 0xff, 0xd9]);
  const clean = stripJpegMetadata(original)!;
  expect(hasJpegMetadata(clean)).toBe(false);

  const { sealed, key } = sealBlob(clean);
  const up = await callBytes('POST', `/v1/blobs?to=${b.name}&ttl=300&views=1`, a.token, sealed);
  expect(up.status).toBe(200);
  const blob = JSON.parse(up.bytes.toString()).id as string;
  expect(up.bytes.includes(Buffer.from('GPS'))).toBe(false);
  const wire: Wire = { v: 1, t: 'msg', id: 'm'.repeat(22), body: { kind: 'image', blob, key: b64url(key), w: 1, h: 1, views: 1 } };
  await send(a, ma, b.name, new TextDecoder().decode(encodeWire(wire)));

  const got = decodeWire(new TextEncoder().encode((await receive(b, mb))[0]!));
  expect(got).toEqual(wire);
  const body = (got as Extract<Wire, { t: 'msg' }>).body as Extract<WireBody, { kind: 'image' }>;
  // The sender can't open a view-limited photo; the recipient opens it once.
  expect((await call('POST', `/v1/blobs/${blob}/open`, a.token, {})).status).toBe(403);
  const t = await call<{ ticket: string; ticket_expires: number; views_left: number }>('POST', `/v1/blobs/${blob}/open`, b.token, {});
  expect(t.json.views_left).toBe(0);
  const res = await callBytes('GET', `/v1/blobs/${blob}?t=${encodeURIComponent(t.json.ticket)}&e=${t.json.ticket_expires}`, b.token);
  expect(res.status).toBe(200);
  expect(openBlob(new Uint8Array(res.bytes), fromB64url(body.key))).toEqual(clean);
  // Gone from the server.
  expect((await call('POST', `/v1/blobs/${blob}/open`, b.token, {})).status).toBe(404);
}, 60_000);
