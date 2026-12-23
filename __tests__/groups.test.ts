/**
 * The group engine's decisions, with a scripted MLS core and server. The real MLS
 * (OpenMLS) is tested in native/sky-mls and, against the real server, in
 * server/tests/api.rs; here: ordering, validation, roles and membership repair.
 */
import { b64url, fromB64url } from '@/lib/b64';
import { encodeWire, decodeWire, type Wire } from '@/features/messaging/protocol';
import { GroupEngine, gidB64, newGroupId, type GroupSink, type Roster } from '@/features/groups/engine';
import { MlsError, bridgeMls } from '@/features/groups/mlsCore';
import { identityOf, makeJoinLink, openPreview, parseIdentity, parseJoinLink, sealPreview } from '@/features/groups/links';
import { addPayload, APPROVAL_TTL_MS, approves, linkKeys, linkPayload, parseApproval, proveJoin, type LinkApproval } from '@/features/groups/approvals';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';

const ME = { username: 'alice', deviceId: '00000000-0000-4000-8000-00000000000a' };
const BOB_DEV = '00000000-0000-4000-8000-00000000000b';
const ALICE_TABLET = '00000000-0000-4000-8000-0000000000a2';
const GID = '11111111-2222-4333-8444-555555555555';

/** Each pretend device's MLS signing key, derived from its identity. */
const secretOf = (identity: string) => sha256(utf8ToBytes(`test-key|${identity}`));
const pubOf = (identity: string) => b64url(ed25519.getPublicKey(secretOf(identity)));
const signAs = (identity: string, payload: string) => b64url(ed25519.sign(utf8ToBytes(payload), secretOf(identity)));
const ME_ID = identityOf(ME.username, ME.deviceId);
/** An admin's approval for `u`, signed by my device (in the tree as the creator). */
const approval = (u: string, over: { e?: number; at?: number; by?: string } = {}) => {
  const body = { g: GID, u, by: over.by ?? ME_ID, e: over.e ?? 0, at: over.at ?? Date.now() };
  return JSON.stringify({ v: 1, k: 'add', ...body, sig: signAs(body.by, addPayload(body)) });
};

const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
const dec = (s: string) => JSON.parse(new TextDecoder().decode(fromB64url(s))) as Record<string, unknown>;

/** Test key packages look like `pkg-<device>` (Bob's) or `pkg-<user>:<device>`. */
const kpIdentity = (kp: string) => {
  const raw = kp.replace(/^pkg-/, '');
  const [user, dev] = raw.includes(':') ? raw.split(':') : ['bob', raw];
  return identityOf(user!, dev!);
};

/** A pretend MLS core: just enough state to see what the engine asks of it. */
function fakeCore() {
  const log: string[] = [];
  let identity: string | null = null;
  const groups = new Map<string, { epoch: number; members: string[]; pending?: { epoch: number; members: string[] } }>();
  const call = async (op: string, a: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    log.push(op);
    const g = groups.get(a.group_id as string);
    switch (op) {
      case 'load': identity = null; groups.clear(); if (a.state) { const s = dec(a.state as string); identity = s.identity as string; for (const [k, v] of Object.entries(s.groups as object)) groups.set(k, v); } return { identity };
      case 'save': return { state: enc({ identity, groups: Object.fromEntries(groups) }) };
      case 'identity': return { identity };
      case 'init': identity = identity ?? (a.identity as string); return { identity };
      case 'key_packages': return { packages: Array.from({ length: (a.count as number) + (a.last_resort ? 1 : 0) }, (_, i) => `kp${i}`) };
      case 'create': groups.set(a.group_id as string, { epoch: 0, members: [identity!] }); return { epoch: 0 };
      case 'members': if (!g) throw new MlsError('unknown_group'); return { epoch: g.epoch, members: g.members, member_keys: g.members.map((m) => ({ identity: m, signature_key: pubOf(m) })) };
      case 'sign_auth': if (!identity || !String(a.payload).startsWith('SKY-gauth-v1|')) throw new MlsError('bad_args'); return { identity, signature: signAs(identity, a.payload as string) };
      case 'add': g!.pending = { epoch: g!.epoch + 1, members: [...g!.members, ...(a.key_packages as string[]).map(kpIdentity)] }; return { commit: 'C-add', welcome: 'W' };
      case 'remove': g!.pending = { epoch: g!.epoch + 1, members: g!.members.filter((m) => !(a.identities as string[]).includes(m)) }; return { commit: 'C-rm' };
      case 'confirm': if (!g?.pending) throw new MlsError('no_pending_commit'); g.epoch = g.pending.epoch; g.members = g.pending.members; delete g.pending; return { epoch: g.epoch };
      case 'discard': if (g) delete g.pending; return {};
      case 'encrypt': if (!g) throw new MlsError('unknown_group'); return { message: enc({ app: true, g: a.group_id, e: g.epoch, pt: a.plaintext }) };
      case 'forget': groups.delete(a.group_id as string); return { ok: true };
      case 'key_package_info': return { identity: kpIdentity(a.key_package as string), signature_key: `key-${parseIdentity(kpIdentity(a.key_package as string))!.device}` };
      case 'join': { const w = dec(a.welcome as string); groups.set(w.g as string, { epoch: w.e as number, members: w.m as string[] }); return { group_id: w.g, epoch: w.e, members: w.m }; }
      case 'process': {
        const m = dec(a.message as string);
        const gg = groups.get(m.g as string);
        if (!gg) throw new MlsError('unknown_group');
        if (m.kind === 'commit') { gg.epoch += 1; return { kind: 'commit', epoch: gg.epoch, added: m.added ?? [], added_keys: m.added_keys ?? [], removed: m.removed ?? [], members: m.members ?? gg.members, self_removed: !!m.self }; }
        if (m.garbage) throw new MlsError('invalid');
        return { kind: 'app', sender: m.sender, plaintext: m.pt };
      }
    }
    throw new MlsError('unknown_op');
  };
  return { call, log, groups, epoch: (gid: string) => groups.get(gidB64(gid))?.epoch };
}

type Route = (body: unknown) => unknown;

class ApiErr extends Error {
  constructor(readonly status: number, readonly code?: string) { super(code ?? String(status)); }
}

function fakeServer(routes: Record<string, Route>) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const api = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    calls.push({ method, path, body });
    const r = routes[`${method} ${path}`];
    if (!r) throw new Error(`no route ${method} ${path}`);
    return r(body) as T;
  };
  return { api, calls };
}

function sink() {
  const s = {
    upserts: [] as [string, Roster | null][], metas: [] as [string, string, string][], messages: [] as [string, string, Wire][],
    events: [] as [string, string][], gone: [] as [string, string][], status: [] as [string, string[], string][], invites: [] as unknown[],
    known: [] as string[], meta: null as { name: string } | null,
  };
  const api: GroupSink = {
    upsert: (g, r) => { s.upserts.push([g, r]); },
    meta: (g, m, by) => { s.metas.push([g, m.name, by]); },
    currentMeta: () => s.meta,
    message: (g, from, w) => { s.messages.push([g, from, w]); },
    event: (g, t) => { s.events.push([g, t]); },
    gone: (g, why) => { s.gone.push([g, why]); },
    invites: (l) => { s.invites.push(l); },
    status: (g, ids, st) => { s.status.push([g, ids, st]); },
    known: () => s.known,
  };
  return { s, api };
}

type DeviceAnswer = 'logged' | 'unlogged' | 'pending' | 'unknown';
function engine(routes: Record<string, Route>, core = fakeCore(), devices?: (u: string, keys: string[]) => Promise<DeviceAnswer>) {
  const server = fakeServer({
    'GET /v1/mls/key-packages/count': () => ({ one_time: 30, last_resort: true }),
    ...routes,
  });
  const out = sink();
  const kvLog: string[] = [];
  let saved: Uint8Array | null = null;
  const e = new GroupEngine({
    core: core.call,
    api: server.api,
    failure: (x) => (x instanceof ApiErr ? { status: x.status, code: x.code } : null),
    kv: { get: async () => saved, set: async (v) => { saved = v; kvLog.push(`saved@${server.calls.length}`); } },
    me: ME,
    sink: out.api,
    ...(devices ? { devices } : {}),
  });
  return { e, core, server, out, kvLog };
}

const roster = (over: Partial<Roster> = {}): Roster => ({
  id: GID, role: 'admin', epoch: 0, timer_s: 86400, approval: false,
  members: [{ username: 'alice', role: 'admin', joined_at: 1, devices: [{ id: ME.deviceId, in_group: true, has_key_packages: true }] }],
  stale: [], ...over,
});

const appMsg = (id: string, sender: string, w: unknown, extra: Record<string, unknown> = {}) =>
  ({ id, group: GID, kind: 'app', epoch: 0, sent_at: 1000, expires_at: 9000, body: enc({ g: gidB64(GID), sender, pt: b64url(new TextEncoder().encode(JSON.stringify(w))), ...extra }) });

describe('links and identities', () => {
  it('parses only sky:<username>:<device uuid>', () => {
    expect(parseIdentity(identityOf('alice', ME.deviceId))).toEqual({ username: 'alice', device: ME.deviceId });
    for (const bad of ['alice', 'sky:Alice:' + ME.deviceId, 'sky:al:' + ME.deviceId, 'sky:alice:nope', `sky:alice:${ME.deviceId}:x`, 42]) {
      expect(parseIdentity(bad)).toBeNull();
    }
  });

  it('seals a preview only the link holder can open, and parses links strictly', () => {
    const { sealed, key } = sealPreview({ name: 'Climbing', desc: 'Sundays' });
    expect(sealed).not.toContain('Climbing');
    expect(openPreview(sealed, key)).toEqual({ name: 'Climbing', desc: 'Sundays' });
    const other = sealPreview({ name: 'x' }).key;
    expect(openPreview(sealed, other)).toBeNull();
    const token = 'A'.repeat(32);
    const link = makeJoinLink(token, key);
    expect(parseJoinLink(link)).toEqual({ token, key });
    expect(parseJoinLink(`${token}.${key}`)).toEqual({ token, key });
    expect(parseJoinLink('sky://add/sky_qr_abcdefghijklmnopqrstu')).toBeNull();
    expect(parseJoinLink(`sky://join/${token}`)).toBeNull();
  });

  it('makes RFC 4122 v4 group ids', () => {
    const id = newGroupId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(fromB64url(gidB64(id))).toHaveLength(16);
  });

  it('accepts group names only as top-level group metadata, within limits', () => {
    const ok = decodeWire(encodeWire({ v: 1, t: 'gmeta', name: 'Climbing', desc: 'Sundays' }));
    expect(ok).toEqual({ v: 1, t: 'gmeta', name: 'Climbing', desc: 'Sundays' });
    const raw = (o: unknown) => decodeWire(new TextEncoder().encode(JSON.stringify(o)));
    expect(raw({ v: 1, t: 'gmeta', name: '' })).toBeNull();
    expect(raw({ v: 1, t: 'gmeta', name: 'x'.repeat(41) })).toBeNull();
    expect(raw({ v: 1, t: 'gmeta', name: 'ok', desc: 'x'.repeat(301) })).toBeNull();
    expect(raw({ v: 1, t: 'sync', to: 'bob', w: { v: 1, t: 'gmeta', name: 'x' } })).toBeNull();
  });

  it('turns core error codes into MlsError', async () => {
    const call = bridgeMls(async (op) => (op === 'bad' ? '{"error":"invalid"}' : '{"ok":true}'));
    await expect(call('good')).resolves.toEqual({ ok: true });
    await expect(call('bad')).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('GroupEngine', () => {
  it('stores new key packages before uploading them, and only when running low', async () => {
    const { e, server, kvLog } = engine({
      'GET /v1/mls/key-packages/count': () => ({ one_time: 3, last_resort: false }),
      'PUT /v1/mls/key-packages': () => ({ stored: 22 }),
    });
    await e.start();
    const put = server.calls.findIndex((c) => c.path === '/v1/mls/key-packages' && c.method === 'PUT');
    expect(put).toBeGreaterThan(0);
    expect(server.calls[put]!.body).toEqual({ packages: Array.from({ length: 22 }, (_, i) => `kp${i}`), last_resort: 'kp22' });
    // The last save before the upload happened after the count was read.
    expect(kvLog.some((x) => Number(x.split('@')[1]) === put)).toBe(true);

    const full = engine({});
    await full.e.start();
    expect(full.server.calls.map((c) => c.path)).toEqual(['/v1/mls/key-packages/count']);
  });

  it('processes the queue in order, maps senders, and acknowledges only after saving', async () => {
    const queue = [
      { id: 'w1', group: GID, kind: 'welcome', epoch: 1, sent_at: 1, expires_at: 2, body: enc({ g: gidB64(GID), e: 1, m: [identityOf('bob', BOB_DEV), identityOf('alice', ME.deviceId)] }) },
      appMsg('m1', identityOf('bob', BOB_DEV), { v: 1, t: 'msg', id: 'AAAAAAAAAAAAAAAAAAAAAA', body: { kind: 'text', text: 'hi' } }),
      appMsg('m2', identityOf('alice', ALICE_TABLET), { v: 1, t: 'msg', id: 'BBBBBBBBBBBBBBBBBBBBBB', body: { kind: 'text', text: 'from my tablet' } }),
      appMsg('m3', identityOf('bob', BOB_DEV), { v: 1, t: 'gmeta', name: 'Bob renames it' }), // bob isn't admin
      appMsg('m4', identityOf('carol', BOB_DEV), { v: 1, t: 'gmeta', name: 'Climbing' }), // carol is
      appMsg('m5', identityOf('bob', BOB_DEV), { v: 1, t: 'ak', k: 'A'.repeat(22) }), // not a group kind
      appMsg('m6', identityOf('bob', BOB_DEV), { v: 1, t: 'msg', id: 'short', body: { kind: 'text', text: 'x' } }), // invalid
      appMsg('m7', 'not-an-identity', { v: 1, t: 'msg', id: 'CCCCCCCCCCCCCCCCCCCCCC', body: { kind: 'text', text: 'x' } }),
      appMsg('m8', identityOf('bob', BOB_DEV), {}, { garbage: true }),
    ];
    let served = false;
    const r = roster({ role: 'member', epoch: 1, members: [
      { username: 'alice', role: 'member', joined_at: 1, devices: [{ id: ME.deviceId, in_group: true, has_key_packages: true }] },
      { username: 'bob', role: 'member', joined_at: 1, devices: [{ id: BOB_DEV, in_group: true, has_key_packages: true }] },
      { username: 'carol', role: 'admin', joined_at: 0, devices: [] },
    ] });
    const { e, server, out } = engine({
      'GET /v1/groups/inbox': () => ({ messages: served ? [] : ((served = true), queue) }),
      'POST /v1/groups/ack': () => ({}),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => r,
    });
    await e.start();
    await e.sync();
    expect(out.s.upserts[0]).toEqual([GID, null]);
    expect(out.s.events[0]![1]).toMatch(/You joined/);
    expect(out.s.messages.map(([, from, w]) => [from, w.t])).toEqual([['bob', 'msg'], ['me', 'msg']]);
    expect(out.s.metas).toEqual([[GID, 'Climbing', 'carol']]);
    const ack = server.calls.find((c) => c.path === '/v1/groups/ack')!;
    expect(ack.body).toEqual({ ids: queue.map((q) => q.id) });
  });

  it('removes stale leaves (anyone), adds pending devices (admins), and tells new members the name', async () => {
    const core = fakeCore();
    const posted: unknown[] = [];
    const r = roster({
      members: [
        { username: 'alice', role: 'admin', joined_at: 1, devices: [{ id: ME.deviceId, in_group: true, has_key_packages: true }] },
        { username: 'bob', role: 'member', joined_at: 2, devices: [{ id: BOB_DEV, in_group: false, has_key_packages: true }], auths: [approval('bob', { e: 1 })] },
      ],
      stale: [{ device: 'dddddddd-0000-4000-8000-000000000000', username: 'dave' }],
    });
    const { e, out } = engine({
      'GET /v1/groups/inbox': () => ({ messages: [] }),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => r,
      [`POST /v1/groups/${GID}/commit`]: (b) => { posted.push(b); return { epoch: posted.length }; },
      [`POST /v1/groups/${GID}/key-packages`]: (b) => ({ packages: (b as { devices: string[] }).devices.map((d) => ({ device: d, username: 'bob', package: `pkg-${d}` })) }),
      [`POST /v1/groups/${GID}/messages`]: () => ({ id: 'x' }),
    }, core);
    out.s.meta = { name: 'Climbing' };
    await e.start();
    await core.call('create', { group_id: gidB64(GID) });
    await e.sync();
    expect(posted).toEqual([
      { epoch: 0, commit: 'C-rm', removes: ['dddddddd-0000-4000-8000-000000000000'] },
      { epoch: 1, commit: 'C-add', welcome: 'W', adds: [BOB_DEV] },
    ]);
    expect(core.epoch(GID)).toBe(2);
    expect(core.log.filter((x) => x === 'confirm')).toHaveLength(2);
    // The name follows, encrypted in the group.
    expect(core.log.lastIndexOf('encrypt')).toBeGreaterThan(core.log.lastIndexOf('confirm'));
  });

  it('as a member, adds only its own new devices', async () => {
    const core = fakeCore();
    const claimed: unknown[] = [];
    const r = roster({
      role: 'member',
      members: [
        { username: 'alice', role: 'member', joined_at: 1, devices: [{ id: ME.deviceId, in_group: true, has_key_packages: true }, { id: ALICE_TABLET, in_group: false, has_key_packages: true }] },
        { username: 'bob', role: 'admin', joined_at: 0, devices: [{ id: BOB_DEV, in_group: false, has_key_packages: true }] },
      ],
    });
    const { e } = engine({
      'GET /v1/groups/inbox': () => ({ messages: [] }),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => r,
      [`POST /v1/groups/${GID}/key-packages`]: (b) => { claimed.push(b); return { packages: [] }; },
    }, core);
    await e.start();
    await core.call('create', { group_id: gidB64(GID) });
    await e.sync();
    expect(claimed).toEqual([{ devices: [ALICE_TABLET] }]);
  });

  it('discards a commit the server refused, and does nothing while behind', async () => {
    const core = fakeCore();
    const r = roster({ stale: [{ device: BOB_DEV, username: 'bob' }] });
    const { e } = engine({
      'GET /v1/groups/inbox': () => ({ messages: [] }),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => r,
      [`POST /v1/groups/${GID}/commit`]: () => { throw new ApiErr(409, 'stale_epoch'); },
    }, core);
    await e.start();
    await core.call('create', { group_id: gidB64(GID) });
    await e.sync();
    expect(core.log).toContain('discard');
    expect(core.log).not.toContain('confirm');
    expect(core.epoch(GID)).toBe(0);

    // Server ahead of this device: wait for the inbox, don't commit on old state.
    core.log.length = 0;
    r.epoch = 5;
    await e.sync();
    expect(core.log).not.toContain('remove');
  });

  it('re-encrypts once after catching up when the epoch moved, and reports failures', async () => {
    const core = fakeCore();
    let attempts = 0;
    let inbox: unknown[] = [];
    const { e, out } = engine({
      'GET /v1/groups/inbox': () => { const m = inbox; inbox = []; return { messages: m }; },
      'POST /v1/groups/ack': () => ({}),
      [`POST /v1/groups/${GID}/messages`]: () => {
        attempts++;
        if (attempts === 1) {
          inbox = [{ id: 'c1', group: GID, kind: 'commit', epoch: 0, sent_at: 1, expires_at: 2, body: enc({ kind: 'commit', g: gidB64(GID), added: [identityOf('bob', BOB_DEV)] }) }];
          throw new ApiErr(409, 'stale_epoch');
        }
        if (attempts >= 3) throw new ApiErr(409, 'stale_epoch'); // second scenario: refused every time
        return { id: 'ok' };
      },
    }, core);
    await e.start();
    await core.call('create', { group_id: gidB64(GID) });
    await e.send(GID, { v: 1, t: 'msg', id: 'AAAAAAAAAAAAAAAAAAAAAA', body: { kind: 'text', text: 'hi' } }, 'AAAAAAAAAAAAAAAAAAAAAA');
    expect(attempts).toBe(2);
    expect(core.epoch(GID)).toBe(1);
    expect(out.s.events.map(([, t]) => t)).toContain('@bob joined.');
    expect(out.s.status.at(-1)).toEqual([GID, ['AAAAAAAAAAAAAAAAAAAAAA'], 'sent']);
    // Fails again after catching up: not retried forever, marked failed.
    attempts = 2;
    await e.send(GID, { v: 1, t: 'msg', id: 'BBBBBBBBBBBBBBBBBBBBBB', body: { kind: 'text', text: 'again' } }, 'BBBBBBBBBBBBBBBBBBBBBB');
    expect(out.s.status.at(-1)).toEqual([GID, ['BBBBBBBBBBBBBBBBBBBBBB'], 'failed']);
  });

  it('warns about members MLS added who are not on the roster, and forgets groups it is no longer in', async () => {
    const core = fakeCore();
    let inbox: unknown[] = [{ id: 'c1', group: GID, kind: 'commit', epoch: 0, sent_at: 1, expires_at: 2, body: enc({ kind: 'commit', g: gidB64(GID), added: [identityOf('mallory', BOB_DEV)] }) }];
    let inGroup = true;
    const { e, out } = engine({
      'GET /v1/groups/inbox': () => { const m = inbox; inbox = []; return { messages: m }; },
      'POST /v1/groups/ack': () => ({}),
      'GET /v1/groups': () => ({ groups: inGroup ? [{ id: GID }] : [], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => roster({ epoch: 1 }),
    }, core);
    await e.start();
    await core.call('create', { group_id: gidB64(GID) });
    out.s.known = [GID];
    await e.sync();
    expect(out.s.events.map(([, t]) => t).find((t) => t.startsWith('Warning'))).toMatch(/@mallory/);
    inGroup = false;
    await e.sync();
    expect(out.s.gone).toEqual([[GID, 'removed']]);
    expect(core.groups.has(gidB64(GID))).toBe(false);
  });

  it('creates a group on the server after the core, and undoes the core if the server refuses', async () => {
    const core = fakeCore();
    const { e, out, server } = engine({
      'POST /v1/groups': () => { throw new ApiErr(429); },
    }, core);
    await e.start();
    await expect(e.create({ name: 'x' }, { timerS: 86400, approval: false }, [])).rejects.toBeInstanceOf(ApiErr);
    expect(core.groups.size).toBe(0);
    expect(out.s.metas).toEqual([]);
    expect(server.calls.find((c) => c.path === '/v1/groups')!.body).toMatchObject({ timer_s: 86400, approval: false });
  });

  it('makes links whose preview key stays out of the request', async () => {
    let sent: Record<string, unknown> = {};
    const { e, out, core } = engine({
      [`POST /v1/groups/${GID}/links`]: (b) => { sent = b as Record<string, unknown>; return { id: 'l1', token: 'T'.repeat(32), expires_at: 5 }; },
      'POST /v1/group-links/resolve': () => ({ from: 'alice', members: 3, approval: true, already_member: false, preview: sent.preview }),
    });
    out.s.meta = { name: 'Climbing' };
    await core.call('init', { identity: ME_ID });
    await core.call('create', { group_id: gidB64(GID) });
    const l = await e.createLink(GID, 3600, 5);
    const key = parseJoinLink(l.link)!.key;
    expect(JSON.stringify(sent)).not.toContain(key);
    expect(sent).toMatchObject({ ttl_s: 3600, max_uses: 5 });
    const r = await e.resolveLink(l.link);
    expect(r).toEqual({ from: 'alice', members: 3, approval: true, alreadyMember: false, preview: { name: 'Climbing' } });
  });
});

describe('group chats in the store', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { initialState, makeActions, groupChatId: chatIdOf } = require('@/state/store') as typeof import('@/state/store');
  const { takeSnapshot, mergeSnapshot } = require('@/state/persist') as typeof import('@/state/persist');
  const { applyGroupWire } = require('@/features/groups/GroupProvider') as typeof import('@/features/groups/GroupProvider');
  /* eslint-enable @typescript-eslint/no-require-imports */

  function store() {
    let st = initialState();
    const a = makeActions((fn) => { st = typeof fn === 'function' ? fn(st) : fn; });
    return { a, get: () => st };
  }
  const roster = { role: 'member' as const, approval: true, timerS: 3600, members: ['bob', 'carol'], admins: ['carol'], meAdmin: false, pending: false };
  const cid = chatIdOf(GID);

  it('group read receipts are reciprocal and survive roster refreshes (ADR-035)', () => {
    const { a, get } = store();
    a.upsertGroup(GID, roster);
    const now = Date.now();
    applyGroupWire(a, cid, 'me', { v: 1, t: 'msg', id: 'MMMMMMMMMMMMMMMMMMMMMM', body: { kind: 'text', text: 'hi' } }, now, now + 3_600_000);
    const readBy = () => get().messages[cid]!.find((m) => m.id === 'MMMMMMMMMMMMMMMMMMMMMM')!.readBy;
    // Not sharing myself: their receipt is ignored.
    applyGroupWire(a, cid, 'bob', { v: 1, t: 'read', ids: ['MMMMMMMMMMMMMMMMMMMMMM'] }, now, now);
    expect(readBy()).toBeUndefined();
    a.patchChat(cid, { group: { ...get().chats[cid]!.group!, share: true } });
    a.upsertGroup(GID, roster); // the server's roster refresh keeps my choice
    expect(get().chats[cid]!.group!.share).toBe(true);
    applyGroupWire(a, cid, 'bob', { v: 1, t: 'read', ids: ['MMMMMMMMMMMMMMMMMMMMMM'] }, now, now);
    applyGroupWire(a, cid, 'bob', { v: 1, t: 'read', ids: ['MMMMMMMMMMMMMMMMMMMMMM'] }, now, now);
    applyGroupWire(a, cid, 'carol', { v: 1, t: 'read', ids: ['MMMMMMMMMMMMMMMMMMMMMM', 'unknown'] }, now, now);
    applyGroupWire(a, cid, 'me', { v: 1, t: 'read', ids: ['MMMMMMMMMMMMMMMMMMMMMM'] }, now, now); // my tablet isn't a reader
    expect(readBy()).toEqual(['u_bob', 'u_carol']);
    // Typing is a bare signal on the wire: nothing in it but the kind.
    expect(decodeWire(encodeWire({ v: 1, t: 'typing' }))).toEqual({ v: 1, t: 'typing' });
  });

  const msg = (id: string, text: string): Wire => ({ v: 1, t: 'msg', id, body: { kind: 'text', text } });

  it('builds the chat from the roster, applies members’ messages, and keeps it on restart', () => {
    const { a, get } = store();
    a.upsertGroup(GID, null);
    expect(get().chats[cid]!.group).toMatchObject({ id: GID, pending: false });
    a.upsertGroup(GID, roster);
    a.groupMeta(GID, 'Climbing', 'Sundays');
    const c = get().chats[cid]!;
    expect(c).toMatchObject({ kind: 'group', name: 'Climbing', description: 'Sundays', members: ['u_bob', 'u_carol'], admins: ['u_carol'], ttlMs: 3_600_000 });
    expect(c.peer).toBeUndefined();

    const now = Date.now();
    applyGroupWire(a, cid, 'bob', msg('AAAAAAAAAAAAAAAAAAAAAA', 'hi'), now, now + 3_600_000);
    applyGroupWire(a, cid, 'me', msg('BBBBBBBBBBBBBBBBBBBBBB', 'from my tablet'), now + 1, now + 3_600_000);
    // Media: just a group blob id and its key, carried inside MLS.
    applyGroupWire(a, cid, 'bob', { v: 1, t: 'msg', id: 'CCCCCCCCCCCCCCCCCCCCCC', body: { kind: 'image', blob: 'b', key: 'k', w: 1, h: 1, views: 1 } }, now, now + 1000);
    // Duo stickers need two people's consent: never in groups.
    applyGroupWire(a, cid, 'bob', { v: 1, t: 'msg', id: 'DDDDDDDDDDDDDDDDDDDDDD', body: { kind: 'duo', mine: 'x', yours: 'y', caption: '' } }, now, now + 1000);
    // Only the sender can edit or delete their message.
    applyGroupWire(a, cid, 'carol', { v: 1, t: 'delete', id: 'AAAAAAAAAAAAAAAAAAAAAA' }, now, now);
    applyGroupWire(a, cid, 'bob', { v: 1, t: 'edit', id: 'AAAAAAAAAAAAAAAAAAAAAA', text: 'hi all' }, now, now);
    const list = get().messages[cid]!;
    expect(list.map((m) => [m.from, m.kind === 'text' ? m.text : m.kind])).toEqual([['u_bob', 'hi all'], ['u_bob', 'image'], ['me', 'from my tablet']]);
    expect(list[1]).toMatchObject({ blob: 'b', maxViews: 1 });
    expect(get().chats[cid]!.unread).toBe(2);

    const back = mergeSnapshot(initialState(), takeSnapshot(get(), now), now);
    expect(back.chats[cid]!.group!.id).toBe(GID);
    expect(back.messages[cid]!.map((m) => m.id)).toEqual(['AAAAAAAAAAAAAAAAAAAAAA', 'CCCCCCCCCCCCCCCCCCCCCC', 'BBBBBBBBBBBBBBBBBBBBBB']);
  });

  it('closes the chat when I am removed, once', () => {
    const { a, get } = store();
    a.upsertGroup(GID, roster);
    a.groupGone(GID, 'You’re no longer in this group.');
    a.groupGone(GID, 'again');
    expect(get().chats[cid]!.group!.left).toBe(true);
    expect(get().messages[cid]!.filter((m) => m.kind === 'event')).toHaveLength(1);
  });
});

describe('GroupEngine and key transparency for device keys (ADR-030)', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const setup = (answer: (u: string, keys: string[]) => DeviceAnswer, pkg: (d: string) => string = (d) => `pkg-${d}`) => {
    const core = fakeCore();
    const posted: unknown[] = [];
    const asked: [string, string[]][] = [];
    const r = roster({
      members: [
        { username: 'alice', role: 'admin', joined_at: 1, devices: [{ id: ME.deviceId, in_group: true, has_key_packages: true }] },
        { username: 'bob', role: 'member', joined_at: 2, devices: [{ id: BOB_DEV, in_group: false, has_key_packages: true }], auths: [approval('bob')] },
      ],
    });
    const t = engine({
      'GET /v1/groups/inbox': () => ({ messages: [] }),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => r,
      [`POST /v1/groups/${GID}/commit`]: (b) => { posted.push(b); return { epoch: posted.length }; },
      [`POST /v1/groups/${GID}/key-packages`]: (b) => ({ packages: (b as { devices: string[] }).devices.map((d) => ({ device: d, username: 'bob', package: pkg(d) })) }),
      [`POST /v1/groups/${GID}/messages`]: () => ({ id: 'x' }),
    }, core, async (u, keys) => { asked.push([u, keys]); return answer(u, keys); });
    return { ...t, posted, asked };
  };
  const run = async (t: ReturnType<typeof setup>) => {
    await t.e.start();
    await t.core.call('create', { group_id: gidB64(GID) });
    await t.e.sync();
  };

  it('adds a device only when its key is logged, or when this phone cannot check', async () => {
    for (const answer of ['logged', 'unknown'] as const) {
      const t = setup(() => answer);
      await run(t);
      expect(t.asked).toEqual([['bob', [`key-${BOB_DEV}`]]]);
      expect(t.posted).toEqual([{ epoch: 0, commit: 'C-add', welcome: 'W', adds: [BOB_DEV] }]);
    }
  });

  it('refuses an unlogged device with a warning, once; waits on a pending one', async () => {
    const t = setup(() => 'unlogged');
    await run(t);
    expect(t.posted).toEqual([]);
    expect(t.out.s.events.map(([, x]) => x)).toEqual(['SKY didn’t add a device of @bob: its key isn’t in SKY’s public key log.']);
    await t.e.sync();
    expect(t.out.s.events).toHaveLength(1);
    const p = setup(() => 'pending');
    await run(p);
    expect(p.posted).toEqual([]);
    expect(p.out.s.events).toEqual([]);
  });

  it('skips a key package that belongs to someone else than the server says', async () => {
    const t = setup(() => 'logged', (d) => `pkg-mallory:${d}`);
    await run(t);
    expect(t.asked).toEqual([]);
    expect(t.posted).toEqual([]);
  });

  it('checks devices someone else added and warns about an unlogged one', async () => {
    const core = fakeCore();
    const ghost = identityOf('bob', BOB_DEV);
    let inbox: unknown[] = [{
      id: 'c1', group: GID, kind: 'commit', epoch: 0, sent_at: 1, expires_at: 2,
      body: enc({ kind: 'commit', g: gidB64(GID), added: [ghost], added_keys: [{ identity: ghost, signature_key: 'GHOSTKEY' }] }),
    }];
    const asked: [string, string[]][] = [];
    const { e, out } = engine({
      'GET /v1/groups/inbox': () => { const m = inbox; inbox = []; return { messages: m }; },
      'POST /v1/groups/ack': () => ({}),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => roster({ epoch: 1, members: [
        { username: 'alice', role: 'admin', joined_at: 1, devices: [{ id: ME.deviceId, in_group: true, has_key_packages: true }] },
        { username: 'bob', role: 'member', joined_at: 2, devices: [{ id: BOB_DEV, in_group: true, has_key_packages: true }] },
      ] }),
    }, core, async (u, keys) => { asked.push([u, keys]); return 'unlogged'; });
    await e.start();
    await core.call('create', { group_id: gidB64(GID) });
    out.s.known = [GID];
    await e.sync();
    for (let i = 0; i < 5; i++) await tick();
    expect(asked[0]).toEqual(['bob', ['GHOSTKEY']]);
    expect(out.s.events.map(([, x]) => x).filter((x) => x.includes('public key log'))).toEqual([
      'Warning: a device of @bob in this group has a key that isn’t in SKY’s public key log. Someone may be listening in. If you can’t check with them, leave the group.',
    ]);
  });
});


describe('signed membership approvals (ADR-031)', () => {
  const NOW = 1_800_000_000_000;
  const BOB_ID = identityOf('bob', BOB_DEV);
  const tree = new Map([[ME_ID, pubOf(ME_ID)], [BOB_ID, pubOf(BOB_ID)]]);
  const ctx = (over: Partial<Parameters<typeof approves>[1]> = {}) => ({
    gid: GID, username: 'carol', tree, isAdmin: (u: string) => u === 'alice', removedAt: 0, now: NOW, ...over,
  });
  const ok = (raw: string, over: Partial<Parameters<typeof approves>[1]> = {}) => {
    const a = parseApproval(raw);
    return !!a && approves(a, ctx(over));
  };
  const signedLink = (over: Partial<LinkApproval> = {}, secret = 'K'.repeat(43)): LinkApproval => {
    const body = { g: GID, by: ME_ID, e: 3, pub: linkKeys(secret).pub, exp: NOW + 3_600_000, max: 0, ...over } as Omit<LinkApproval, 'v' | 'k' | 'sig'>;
    return { v: 1, k: 'link', ...body, sig: signAs(body.by, linkPayload(body)) };
  };

  it('accepts an admin device’s approval and nothing that differs from it', () => {
    expect(ok(approval('carol', { at: NOW }))).toBe(true);
    expect(ok(approval('carol', { at: NOW }), { username: 'mallory' })).toBe(false);
    expect(ok(approval('carol', { at: NOW }), { gid: '99999999-2222-4333-8444-555555555555' })).toBe(false);
    // Signed by a member who isn't an admin, or by a device that isn't in the tree.
    expect(ok(approval('carol', { at: NOW, by: BOB_ID }))).toBe(false);
    expect(ok(approval('carol', { at: NOW, by: identityOf('alice', ALICE_TABLET) }))).toBe(false);
    // Made before carol was last removed, too old, or from the future.
    expect(ok(approval('carol', { at: NOW, e: 4 }), { removedAt: 5 })).toBe(false);
    expect(ok(approval('carol', { at: NOW, e: 5 }), { removedAt: 5 })).toBe(true);
    expect(ok(approval('carol', { at: NOW - APPROVAL_TTL_MS - 1 }))).toBe(false);
    expect(ok(approval('carol', { at: NOW + 3_600_000 }))).toBe(false);
    // Tampered.
    const t = JSON.parse(approval('carol', { at: NOW })) as Record<string, unknown>;
    expect(ok(JSON.stringify({ ...t, u: 'mallory' }), { username: 'mallory' })).toBe(false);
    expect(ok(JSON.stringify({ ...t, e: 99 }))).toBe(false);
    for (const junk of ['', 'null', '[]', '{"v":1}', JSON.stringify({ ...t, k: 'other' }), JSON.stringify({ ...t, sig: 'x' }), 'x'.repeat(3000)]) {
      expect(parseApproval(junk)).toBeNull();
    }
  });

  it('accepts a join proof only from the holder of an admin-signed link, while the link lasts', () => {
    const link = signedLink();
    const proof = proveJoin('K'.repeat(43), link, 'carol', NOW)!;
    expect(ok(JSON.stringify(proof))).toBe(true);
    // Someone else's name, a different link secret, an unsigned or non-admin link.
    expect(ok(JSON.stringify({ ...proof, u: 'mallory' }), { username: 'mallory' })).toBe(false);
    expect(proveJoin('L'.repeat(43), link, 'carol', NOW)).toBeNull();
    expect(ok(JSON.stringify({ ...proof, link: { ...link, exp: link.exp + 1 } }))).toBe(false);
    expect(ok(JSON.stringify(proveJoin('K'.repeat(43), signedLink({ by: BOB_ID }), 'carol', NOW)))).toBe(false);
    // Joined after the link ran out; a link made before carol was removed.
    expect(ok(JSON.stringify(proveJoin('K'.repeat(43), signedLink({ exp: NOW - 3_600_000 }), 'carol', NOW)))).toBe(false);
    expect(ok(JSON.stringify(proof), { removedAt: 4 })).toBe(false);
  });

  const setup = (bob: Partial<Roster['members'][number]>, routes: Record<string, Route> = {}) => {
    const core = fakeCore();
    const posted: unknown[] = [];
    const auths: unknown[] = [];
    let r = roster({
      members: [
        { username: 'alice', role: 'admin', joined_at: 1, devices: [{ id: ME.deviceId, in_group: true, has_key_packages: true }] },
        { username: 'bob', role: 'member', joined_at: 2, devices: [{ id: BOB_DEV, in_group: false, has_key_packages: true }], ...bob },
      ],
    });
    const t = engine({
      'GET /v1/groups/inbox': () => ({ messages: [] }),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => r,
      [`POST /v1/groups/${GID}/commit`]: (b) => { posted.push(b); return { epoch: posted.length }; },
      [`POST /v1/groups/${GID}/key-packages`]: (b) => ({ packages: (b as { devices: string[] }).devices.map((d) => ({ device: d, username: 'bob', package: `pkg-${d}` })) }),
      [`POST /v1/groups/${GID}/messages`]: () => ({ id: 'x' }),
      [`POST /v1/groups/${GID}/auths`]: (b) => { auths.push(b); return { ok: true }; },
      ...routes,
    }, core);
    return { ...t, posted, auths, setRoster: (x: Roster) => { r = x; }, roster: () => r };
  };
  const run = async (t: ReturnType<typeof setup>) => {
    await t.e.start();
    await t.core.call('create', { group_id: gidB64(GID) });
    await t.e.sync();
  };

  it('an admin’s phone doesn’t add someone the server put on the list without an approval', async () => {
    const t = setup({});
    await run(t);
    expect(t.posted).toEqual([]);
    expect(t.out.s.events.map(([, x]) => x)).toEqual([
      '@bob is on the member list, but no admin approved them on a phone in this group, so SKY didn’t add them. If an admin meant them to be here: group info, tap their name, Approve and add.',
    ]);
    await t.e.sync();
    expect(t.out.s.events).toHaveLength(1);
    // A forged or someone else's approval changes nothing.
    const u = setup({ auths: ['{"v":1}', approval('carol'), approval('bob', { by: BOB_DEV })] });
    await run(u);
    expect(u.posted).toEqual([]);
  });

  it('with an approval it adds them; once they’re in, it keeps a fresh approval on file', async () => {
    const t = setup({ auths: [approval('bob')] });
    await run(t);
    expect(t.posted).toEqual([{ epoch: 0, commit: 'C-add', welcome: 'W', adds: [BOB_DEV] }]);
    // Bob now in the tree with only an old approval: renewed.
    t.setRoster(roster({ epoch: 1, members: [
      t.roster().members[0]!,
      { username: 'bob', role: 'member', joined_at: 2, devices: [{ id: BOB_DEV, in_group: true, has_key_packages: true }], auths: [approval('bob', { at: Date.now() - 8 * 86_400_000 })] },
    ] }));
    await t.e.sync();
    expect(t.auths).toHaveLength(1);
    const renewed = (t.auths[0] as { username: string; auth: string });
    expect(renewed.username).toBe('bob');
    expect(approves(parseApproval(renewed.auth)!, { gid: GID, username: 'bob', tree: new Map([[ME_ID, pubOf(ME_ID)]]), isAdmin: () => true, removedAt: 0, now: Date.now() })).toBe(true);
  });

  it('an approval from before someone was removed doesn’t let the server put them back', async () => {
    const core = fakeCore();
    const old = approval('bob', { e: 0 });
    let inbox: unknown[] = [];
    let r = roster({ epoch: 0 });
    const posted: unknown[] = [];
    const { e, out } = engine({
      'GET /v1/groups/inbox': () => { const m = inbox; inbox = []; return { messages: m }; },
      'POST /v1/groups/ack': () => ({}),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => r,
      [`POST /v1/groups/${GID}/commit`]: (b) => { posted.push(b); return { epoch: 9 }; },
      [`POST /v1/groups/${GID}/key-packages`]: () => ({ packages: [{ device: BOB_DEV, username: 'bob', package: `pkg-${BOB_DEV}` }] }),
      [`POST /v1/groups/${GID}/auths`]: () => ({ ok: true }),
    }, core);
    await e.start();
    await core.call('create', { group_id: gidB64(GID) });
    out.s.known = [GID];
    // Another admin's commit removes bob (epoch 0 -> 1); the roster agrees he's gone.
    inbox = [{ id: 'c1', group: GID, kind: 'commit', epoch: 0, sent_at: 1, expires_at: 2, body: enc({ kind: 'commit', g: gidB64(GID), removed: [identityOf('bob', BOB_DEV)], members: [ME_ID] }) }];
    r = roster({ epoch: 1 });
    await e.sync();
    // Later the server puts bob back with his old approval.
    r = roster({ epoch: 1, members: [
      roster().members[0]!,
      { username: 'bob', role: 'member', joined_at: 3, devices: [{ id: BOB_DEV, in_group: false, has_key_packages: true }], auths: [old] },
    ] });
    await e.sync();
    expect(posted).toEqual([]);
    expect(out.s.events.some(([, x]) => x.startsWith('@bob is on the member list'))).toBe(true);
  });

  it('signs before inviting or approving, so other admins can add the person', async () => {
    const order: string[] = [];
    const t = setup({}, {
      [`POST /v1/groups/${GID}/invites`]: () => { order.push('invite'); return { ok: true }; },
      [`POST /v1/groups/${GID}/requests/dave/approve`]: () => { order.push('approve'); return { ok: true }; },
      [`POST /v1/groups/${GID}/auths`]: (b) => { order.push(`auth:${(b as { username: string }).username}`); return { ok: true }; },
    });
    await run(t);
    await t.e.invite(GID, ['carol']);
    await t.e.approve(GID, 'dave', true);
    expect(order.filter((x) => x !== 'auth:bob')).toEqual(['auth:carol', 'invite', 'auth:dave', 'approve']);
  });

  it('a link carries its signed key; joining with it sends a proof admins accept', async () => {
    let created: Record<string, unknown> = {};
    let joined: Record<string, unknown> = {};
    const t = setup({}, {
      [`POST /v1/groups/${GID}/links`]: (b) => { created = b as Record<string, unknown>; return { id: 'l1', token: 'T'.repeat(32), expires_at: 5 }; },
      'POST /v1/group-links/resolve': () => ({ from: 'alice', members: 1, approval: false, already_member: false, preview: created.preview, auth: created.auth }),
      'POST /v1/group-links/join': (b) => { joined = b as Record<string, unknown>; return { status: 'requested' }; },
    });
    await run(t);
    const l = await t.e.createLink(GID, 3600);
    const key = parseJoinLink(l.link)!.key;
    expect(JSON.stringify(created)).not.toContain(key);
    // As the joiner (the same engine, for the test): resolve, then join.
    await t.e.joinLink(l.link, null);
    const proof = parseApproval(joined.proof)!;
    expect(proof).toMatchObject({ k: 'join', u: 'alice' });
    expect(approves(proof, { gid: GID, username: 'alice', tree: new Map([[ME_ID, pubOf(ME_ID)]]), isAdmin: () => true, removedAt: 0, now: Date.now() })).toBe(true);
    // A link whose signed key isn't this link's: no proof is sent.
    const other = setup({}, {
      'POST /v1/group-links/resolve': () => ({ from: 'alice', members: 1, approval: false, already_member: false, preview: null, auth: created.auth }),
      'POST /v1/group-links/join': (b) => { joined = b as Record<string, unknown>; return { status: 'requested' }; },
    });
    await other.e.joinLink(makeJoinLink('T'.repeat(32), 'Z'.repeat(43)), null);
    expect(joined.proof).toBeUndefined();
  });
});

describe('approving someone already on the list (ADR-031)', () => {
  it('signs an approval, then the same phone adds them', async () => {
    const core = fakeCore();
    const posted: unknown[] = [];
    let auths: string[] = [];
    const { e } = engine({
      'GET /v1/groups/inbox': () => ({ messages: [] }),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => roster({ members: [
        roster().members[0]!,
        { username: 'bob', role: 'member', joined_at: 2, devices: [{ id: BOB_DEV, in_group: false, has_key_packages: true }], auths },
      ] }),
      [`POST /v1/groups/${GID}/auths`]: (b) => { auths = [...auths, (b as { auth: string }).auth]; return { ok: true }; },
      [`POST /v1/groups/${GID}/commit`]: (b) => { posted.push(b); return { epoch: 1 }; },
      [`POST /v1/groups/${GID}/key-packages`]: () => ({ packages: [{ device: BOB_DEV, username: 'bob', package: `pkg-${BOB_DEV}` }] }),
      [`POST /v1/groups/${GID}/messages`]: () => ({ id: 'x' }),
    }, core);
    await e.start();
    await core.call('create', { group_id: gidB64(GID) });
    await e.sync();
    expect(posted).toEqual([]);
    await e.approveMember(GID, 'bob');
    expect(posted).toEqual([{ epoch: 0, commit: 'C-add', welcome: 'W', adds: [BOB_DEV] }]);
  });
});

describe('group state on the phones (ADR-032)', () => {
  const MAL_DEV = '00000000-0000-4000-8000-0000000000cc';
  const DAVE_DEV = '00000000-0000-4000-8000-0000000000dd';
  const MAL_ID = identityOf('mallory', MAL_DEV);
  const DAVE_ID = identityOf('dave', DAVE_DEV);
  const CAROL_DEV = '00000000-0000-4000-8000-0000000000ca';
  const member = (username: string, role: Role, dev: string, inGroup: boolean, auths: string[] = []) =>
    ({ username, role, joined_at: 1, devices: [{ id: dev, in_group: inGroup, has_key_packages: true }], auths });
  const ALICE = () => roster().members[0]!;
  type Role = 'admin' | 'member';

  /** A group with me (alice, admin), dave and mallory already in the tree. */
  const world = (first: Roster) => {
    const core = fakeCore();
    let inbox: unknown[] = [];
    let r = first;
    const posted: unknown[] = [];
    const sent: unknown[] = [];
    const order: string[] = [];
    const t = engine({
      'GET /v1/groups/inbox': () => { const m = inbox; inbox = []; return { messages: m }; },
      'POST /v1/groups/ack': () => ({}),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: () => r,
      [`POST /v1/groups/${GID}/commit`]: (b) => { posted.push(b); return { epoch: 1 }; },
      [`POST /v1/groups/${GID}/key-packages`]: (b) => ({ packages: (b as { devices: string[] }).devices.map((d) => ({ device: d, username: 'carol', package: `pkg-carol:${d}` })) }),
      [`POST /v1/groups/${GID}/messages`]: (b) => { sent.push(b); order.push('state'); return { id: 'x' }; },
      [`POST /v1/groups/${GID}/auths`]: () => ({ ok: true }),
      [`PUT /v1/groups/${GID}/members/bob`]: () => { order.push('role'); return { ok: true }; },
      [`DELETE /v1/groups/${GID}/links/l1`]: () => { order.push('revoke'); return { ok: true }; },
    }, core);
    const start = async () => {
      await t.e.start();
      await core.call('create', { group_id: gidB64(GID) });
      core.groups.get(gidB64(GID))!.members.push(MAL_ID, DAVE_ID);
      t.out.s.known = [GID];
      await t.e.sync();
    };
    return { ...t, posted, sent, order, start, setRoster: (x: Roster) => { r = x; }, deliver: (m: unknown[]) => { inbox = m; } };
  };
  const signedBy = (identity: string, u: string, e = 0) => approval(u, { by: identity, e });
  const gstate = (o: Partial<Extract<Wire, { t: 'gstate' }>>) => ({ v: 1, t: 'gstate', admins: [], removed: [], revoked: [], used: [], ...o });

  it('only accepts well-formed state messages', () => {
    const ok = gstate({ admins: ['alice'], removed: [['bob', 3]], revoked: ['K'.repeat(43)], used: [['K'.repeat(43), ['carol']]] });
    expect(decodeWire(encodeWire(ok as Wire))).toEqual(ok);
    for (const bad of [{ admins: ['Bad!'] }, { removed: [['bob', -1]] }, { revoked: ['short'] }, { admins: Array.from({ length: 300 }, (_, i) => `user${i}`) }, { used: [['K'.repeat(43), ['X']]] }]) {
      expect(decodeWire(new TextEncoder().encode(JSON.stringify(gstate(bad as never))))).toBeNull();
    }
  });

  it('an admin the server made up doesn’t count, and the chat says so', async () => {
    const w = world(roster({ members: [ALICE(), member('dave', 'admin', DAVE_DEV, true), member('mallory', 'member', MAL_DEV, true)] }));
    await w.start(); // this phone's list: alice and dave
    // The server now says mallory is an admin, and she "approved" carol.
    w.setRoster(roster({ members: [ALICE(), member('dave', 'admin', DAVE_DEV, true), member('mallory', 'admin', MAL_DEV, true), member('carol', 'member', CAROL_DEV, false, [signedBy(MAL_ID, 'carol')])] }));
    await w.e.sync();
    expect(w.posted).toEqual([]);
    const events = w.out.s.events.map(([, x]) => x);
    expect(events).toContain('SKY’s server lists @mallory as an admin, but no admin made them one in this group, so this phone doesn’t treat them as one.');
    expect(events.some((x) => x.startsWith('@carol is on the member list'))).toBe(true);
  });

  it('an admin makes someone an admin inside the group; non-admins can’t', async () => {
    const w = world(roster({ members: [ALICE(), member('dave', 'admin', DAVE_DEV, true), member('mallory', 'member', MAL_DEV, true)] }));
    await w.start();
    // Mallory (not an admin) declares herself one: ignored.
    w.deliver([appMsg('m1', MAL_ID, gstate({ admins: ['alice', 'dave', 'mallory'] }))]);
    await w.e.sync();
    expect(w.out.s.events.map(([, x]) => x)).not.toContain('@mallory is now an admin.');
    // Dave (an admin) makes her one: now her approvals count.
    w.deliver([appMsg('m2', DAVE_ID, gstate({ admins: ['alice', 'dave', 'mallory'] }))]);
    w.setRoster(roster({ members: [ALICE(), member('dave', 'admin', DAVE_DEV, true), member('mallory', 'admin', MAL_DEV, true), member('carol', 'member', CAROL_DEV, false, [signedBy(MAL_ID, 'carol')])] }));
    await w.e.sync();
    expect(w.out.s.events.map(([, x]) => x)).toContain('@mallory is now an admin.');
    expect(w.posted).toEqual([{ epoch: 0, commit: 'C-add', welcome: 'W', adds: [CAROL_DEV] }]);
  });

  it('removals learned from another admin stop old approvals, even on a phone that wasn’t there', async () => {
    const w = world(roster({ members: [ALICE(), member('dave', 'admin', DAVE_DEV, true)] }));
    await w.start();
    w.deliver([appMsg('m1', DAVE_ID, gstate({ admins: ['alice', 'dave'], removed: [['carol', 5]] }))]);
    w.setRoster(roster({ members: [ALICE(), member('dave', 'admin', DAVE_DEV, true), member('carol', 'member', CAROL_DEV, false, [signedBy(DAVE_ID, 'carol', 4)])] }));
    await w.e.sync();
    expect(w.posted).toEqual([]);
  });

  it('links revoked by an admin, or used up, let no one else in', async () => {
    const secret = 'K'.repeat(43);
    const link = (max: number): LinkApproval => {
      const body = { g: GID, by: ME_ID, e: 0, pub: linkKeys(secret).pub, exp: Date.now() + 3_600_000, max };
      return { v: 1, k: 'link', ...body, sig: signAs(ME_ID, linkPayload(body)) };
    };
    const join = (u: string, max: number) => JSON.stringify(proveJoin(secret, link(max), u, Date.now()));
    // Use limit 1: carol gets in; erin doesn't.
    const w = world(roster({ members: [ALICE(), member('carol', 'member', CAROL_DEV, false, [join('carol', 1)])] }));
    await w.start();
    expect(w.posted).toHaveLength(1);
    w.setRoster(roster({ epoch: 1, members: [ALICE(), member('carol', 'member', CAROL_DEV, true), member('erin', 'member', '00000000-0000-4000-8000-0000000000ee', false, [join('erin', 1)])] }));
    await w.e.sync();
    expect(w.posted).toHaveLength(1);
    // Revoked by another admin: refused, even with no limit.
    const v = world(roster({ members: [ALICE(), member('dave', 'admin', DAVE_DEV, true)] }));
    await v.start();
    v.deliver([appMsg('m1', DAVE_ID, gstate({ admins: ['alice', 'dave'], revoked: [linkKeys(secret).pub] }))]);
    v.setRoster(roster({ members: [ALICE(), member('dave', 'admin', DAVE_DEV, true), member('carol', 'member', CAROL_DEV, false, [join('carol', 0)])] }));
    await v.e.sync();
    expect(v.posted).toEqual([]);
  });

  it('tells the group before the server: role changes and link revocations', async () => {
    const secret = 'K'.repeat(43);
    const body = { g: GID, by: ME_ID, e: 0, pub: linkKeys(secret).pub, exp: Date.now() + 3_600_000, max: 0 };
    const linkAuth = JSON.stringify({ v: 1, k: 'link', ...body, sig: signAs(ME_ID, linkPayload(body)) });
    const w = world(roster({ members: [ALICE(), member('bob', 'member', BOB_DEV, true)], links: [{ id: 'l1', expires_at: 0, uses: 0, max_uses: null, auth: linkAuth }] }));
    await w.start();
    w.order.length = 0;
    await w.e.setRole(GID, 'bob', 'admin');
    await w.e.revokeLink(GID, 'l1');
    expect(w.order).toEqual(['state', 'role', 'state', 'revoke']);
  });
});

describe('group crash recovery (ADR-035)', () => {
  function rig(r: () => Roster, opts: { saved?: Uint8Array | null; backup?: Uint8Array | null; kpCount?: number; putKp?: () => unknown } = {}) {
    let now = 1_000_000;
    const core = fakeCore();
    const server = fakeServer({
      'GET /v1/mls/key-packages/count': () => ({ one_time: opts.kpCount ?? 30, last_resort: true }),
      'PUT /v1/mls/key-packages': opts.putKp ?? (() => ({ ok: true })),
      'GET /v1/groups/inbox': () => ({ messages: [] }),
      'GET /v1/groups': () => ({ groups: [{ id: GID }], invites: [], requests: [] }),
      [`GET /v1/groups/${GID}`]: r,
      [`POST /v1/groups/${GID}/rejoin`]: () => ({ ok: true }),
    });
    const out = sink();
    out.s.known.push(GID);
    let backup = opts.backup ?? null;
    const e = new GroupEngine({
      core: core.call, api: server.api,
      failure: (x) => (x instanceof ApiErr ? { status: x.status, code: x.code } : null),
      kv: { get: async () => opts.saved ?? null, set: async () => {} },
      backup: { get: async () => backup, set: async (v) => { backup = v; } },
      me: ME, sink: out.api, now: () => now,
    });
    const rejoins = () => server.calls.filter((c) => c.path.endsWith('/rejoin')).length;
    return { e, core, out, rejoins, tick: (ms: number) => { now += ms; }, backup: () => backup };
  }

  it('a group this phone has no state for is rejoined, after two checks a minute apart', async () => {
    const t = rig(() => roster({ epoch: 3 }));
    await t.e.start();
    await t.e.sync();
    expect(t.rejoins()).toBe(0); // could be a welcome on its way
    t.tick(30_000); await t.e.sync();
    expect(t.rejoins()).toBe(0);
    t.tick(31_000); await t.e.sync();
    expect(t.rejoins()).toBe(1);
    expect(t.out.s.events.some(([, txt]) => txt.includes('asked to be added back'))).toBe(true);
    t.tick(120_000); await t.e.sync();
    expect(t.rejoins()).toBe(1); // once per session
  });

  it('not added yet is not loss: nothing to rejoin', async () => {
    const t = rig(() => roster({ epoch: 3, members: [{ username: 'alice', role: 'admin', joined_at: 1, devices: [{ id: ME.deviceId, in_group: false, has_key_packages: true }] }] }));
    await t.e.start();
    for (let i = 0; i < 3; i++) { await t.e.sync(); t.tick(61_000); }
    expect(t.rejoins()).toBe(0);
  });

  it('a phone stuck behind drops its copy of the group and rejoins; catching up in time cancels it', async () => {
    let epoch = 3;
    const t = rig(() => roster({ epoch }));
    await t.e.start();
    t.core.groups.set(gidB64(GID), { epoch: 1, members: [identityOf(ME.username, ME.deviceId)] });
    await t.e.sync();
    t.tick(30_000);
    // It catches up (a commit arrived): no longer behind, the clock resets.
    t.core.groups.get(gidB64(GID))!.epoch = 3;
    await t.e.sync();
    epoch = 5;
    t.tick(40_000); await t.e.sync();
    t.tick(40_000); await t.e.sync();
    expect(t.rejoins()).toBe(0); // first seen behind only 40 s ago
    t.tick(30_000); await t.e.sync();
    expect(t.rejoins()).toBe(1);
    expect(t.core.groups.has(gidB64(GID))).toBe(false);
  });

  it('an unreadable saved state falls back to the backup, keeping the device key', async () => {
    const good = new TextEncoder().encode(JSON.stringify({ identity: identityOf(ME.username, ME.deviceId), groups: { [gidB64(GID)]: { epoch: 2, members: [identityOf(ME.username, ME.deviceId)] } } }));
    const t = rig(() => roster(), { saved: new TextEncoder().encode('not json'), backup: new Uint8Array(fromB64url(b64url(good))) });
    // The fake core reads state as base64url JSON: the garbage one throws on load.
    await t.e.start();
    expect(t.core.log.filter((x) => x === 'load').length).toBe(2);
    expect(await t.core.call('identity')).toEqual({ identity: identityOf(ME.username, ME.deviceId) });
    // The backup's state (device key and groups) is what's loaded, not a fresh start.
    expect(t.core.epoch(GID)).toBe(2);
  });

  it('a lost device key is said plainly, once, and doesn’t stop the engine', async () => {
    const t = rig(() => roster(), { kpCount: 0, putKp: () => { throw new ApiErr(409, 'signature_key_changed'); } });
    await t.e.start();
    await t.e.sync();
    const notes = t.out.s.events.filter(([, txt]) => txt.includes('link this phone again'));
    expect(notes.length).toBe(1);
  });
});
