import { DEVICE_GRACE_MS, KeyTransparency, parseHead, pinnedKtKeys, SELF_MISSING_AFTER_MS, type KtAnswer, type KtVerify } from '@/features/kt/transparency';

// The native verifier is tested in Rust against a real AKD directory (native/sky-kt,
// native/sky-mls/tests/kt.rs). Here a fake stands in: a "proof" is the JSON the core
// would return, or "bad:<code>" for one that doesn't verify.
const fakeVerify: KtVerify = async (op, args) => {
  if (op === 'kt_head') {
    // A gossiped head: "signed" when its signature is the fake server signature.
    const h = args.head as { epoch: number; signature: string };
    if (h.signature !== SIG) throw Object.assign(new Error('kt'), { code: 'bad_head' });
    return { epoch: h.epoch };
  }
  const p = String(args.proof);
  if (p.startsWith('bad:')) throw Object.assign(new Error('kt'), { code: p.slice(4) });
  return JSON.parse(p) as Record<string, unknown>;
};

const PIN = { signing: 'S'.repeat(43), vrf: 'V'.repeat(43) };
const SIG = 's'.repeat(86);
const root = (tag: string) => tag.padEnd(43, 'R').slice(0, 43);
const head = (epoch: number, r = `r${epoch}`) => ({ epoch, root: root(r), signature: SIG });
const lookup = (epoch: number, version: number, key: string | null, root?: string): KtAnswer => ({
  head: head(epoch, root),
  proof: JSON.stringify({ version, epoch: epoch - 1, entry: key ? { kind: 'identity', key } : { kind: 'deleted' } }),
  pending: false,
});
const devices = (epoch: number, keys: string[] | null, root?: string): KtAnswer => ({
  head: head(epoch, root),
  proof: JSON.stringify({ version: 1, epoch: epoch - 1, entry: keys ? { kind: 'mls_devices', keys } : { kind: 'deleted' } }),
  pending: false,
});
const deviceHistory = (epoch: number, sets: string[][]): KtAnswer => ({
  head: head(epoch),
  proof: JSON.stringify({ versions: sets.map((keys, i) => ({ version: sets.length - i, epoch: epoch - 1 - i, entry: { kind: 'mls_devices', keys } })) }),
  pending: false,
});
const history = (epoch: number, keys: [number, string][], root?: string): KtAnswer => ({
  head: head(epoch, root),
  proof: JSON.stringify({ versions: keys.map(([e, k], i) => ({ version: keys.length - i, epoch: e, entry: { kind: 'identity', key: k } })) }),
  pending: false,
});

function setup(opts: { pinned?: typeof PIN | null; dev?: boolean; verify?: KtVerify | null } = {}) {
  const store = new Map<string, Uint8Array>();
  const kv = { getKv: async (k: string) => store.get(k) ?? null, setKv: async (k: string, v: Uint8Array) => { store.set(k, v); } };
  const answers = {
    lookup: new Map<string, KtAnswer>(), history: null as KtAnswer | null, keys: { signing_key: 'A'.repeat(43), vrf_key: 'B'.repeat(43) },
    devices: new Map<string, KtAnswer>(), deviceHistory: null as KtAnswer | null, deviceLookups: 0,
  };
  const api = {
    keys: async () => answers.keys,
    lookup: async (u: string) => answers.lookup.get(u) ?? { head: null, proof: null, pending: true },
    history: async () => answers.history ?? { head: null, proof: null, pending: false },
    devices: async (u: string) => { answers.deviceLookups++; return answers.devices.get(u) ?? { head: null, proof: null, pending: true }; },
    deviceHistory: async () => answers.deviceHistory ?? { head: null, proof: null, pending: false },
  };
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms: number) => { t += ms; } };
  const make = () => new KeyTransparency(api, opts.verify === undefined ? fakeVerify : opts.verify, kv,
    opts.pinned === undefined ? PIN : opts.pinned, opts.dev ?? false, 'me', clock.now);
  return { kt: make(), make, answers, clock };
}

describe('key transparency on the phone', () => {
  it('verifies a contact whose logged key is the one in use, and notices a different one', async () => {
    const { kt, answers } = setup();
    answers.lookup.set('bob', lookup(5, 1, 'KEY1'));
    expect(await kt.checkContact('bob', 'KEY1')).toEqual({ state: 'verified', epoch: 4, version: 1 });
    answers.lookup.set('bob', lookup(6, 2, 'KEY2'));
    expect(await kt.checkContact('bob', 'KEY1')).toEqual({ state: 'changed', epoch: 5, version: 2 });
    answers.lookup.set('bob', lookup(7, 3, null));
    expect(await kt.checkContact('bob', 'KEY2')).toEqual({ state: 'deleted' });
    answers.lookup.delete('bob');
    expect(await kt.checkContact('bob', null)).toEqual({ state: 'pending' });
    expect(await kt.alerts()).toEqual([]);
  });

  it('catches a rollback, a split view and a proof that does not verify, and remembers them', async () => {
    const { kt, make, answers } = setup();
    answers.lookup.set('bob', lookup(9, 2, 'K'));
    await kt.checkContact('bob', 'K');
    // An older epoch.
    answers.lookup.set('bob', lookup(8, 2, 'K'));
    expect(await kt.checkContact('bob', 'K')).toEqual({ state: 'failed', reason: 'rollback' });
    // The same epoch with another root.
    answers.lookup.set('bob', lookup(9, 2, 'K', 'other'));
    expect(await kt.checkContact('bob', 'K')).toEqual({ state: 'failed', reason: 'split' });
    // A newer epoch but an older version of Bob's entry.
    answers.lookup.set('bob', lookup(10, 1, 'K'));
    expect(await kt.checkContact('bob', 'K')).toEqual({ state: 'failed', reason: 'rollback' });
    // Garbage.
    answers.lookup.set('carol', { head: head(11), proof: 'bad:invalid_proof', pending: false });
    expect(await kt.checkContact('carol', 'K')).toEqual({ state: 'failed', reason: 'bad_proof' });
    const kinds = (await make().alerts()).map((a) => a.kind);
    expect(kinds.sort()).toEqual(['bad_proof', 'rollback', 'rollback', 'split']);
  });

  it('monitors my own entry: catches a substitution even after the server reverts it', async () => {
    const { kt, answers } = setup();
    // Recovered once (OLD), then my key.
    answers.history = history(5, [[4, 'MINE'], [2, 'OLD']]);
    expect(await kt.checkSelf('MINE')).toEqual({ state: 'verified', epoch: 5, versions: 2 });
    // The server published someone else's key for me, then put mine back.
    answers.history = history(8, [[7, 'MINE'], [6, 'EVIL'], [4, 'MINE'], [2, 'OLD']]);
    expect(await kt.checkSelf('MINE')).toEqual({ state: 'alert', reason: 'self_key' });
    expect((await kt.alerts())[0]).toMatchObject({ kind: 'self_key', detail: expect.stringContaining('epoch 6') });
    // A log that never showed my key at all.
    const other = setup();
    other.answers.history = history(3, [[2, 'EVIL']]);
    expect(await other.kt.checkSelf('MINE')).toEqual({ state: 'alert', reason: 'self_key' });
  });

  it('expects my account in the log within an hour', async () => {
    const { kt, answers, clock } = setup();
    expect(await kt.checkSelf('MINE')).toEqual({ state: 'pending' });
    clock.advance(SELF_MISSING_AFTER_MS + 1);
    answers.history = { head: null, proof: null, pending: true };
    expect(await kt.checkSelf('MINE')).toEqual({ state: 'pending' }); // queued: fine
    answers.history = { head: null, proof: null, pending: false };
    expect(await kt.checkSelf('MINE')).toEqual({ state: 'alert', reason: 'self_missing' });
  });

  it('uses pinned keys; development builds remember served keys and warn if they change', async () => {
    const release = setup({ pinned: null, dev: false });
    expect(await release.kt.checkContact('bob', 'K')).toEqual({ state: 'unavailable', why: 'no_pins' });
    expect(await release.kt.checkSelf('K')).toEqual({ state: 'unavailable', why: 'no_pins' });

    const dev = setup({ pinned: null, dev: true });
    dev.answers.lookup.set('bob', lookup(2, 1, 'K'));
    expect((await dev.kt.checkContact('bob', 'K')).state).toBe('verified');
    dev.answers.keys = { signing_key: 'C'.repeat(43), vrf_key: 'B'.repeat(43) };
    expect(await dev.kt.checkContact('bob', 'K')).toEqual({ state: 'failed', reason: 'keys_changed' });

    expect(await setup({ verify: null }).kt.checkContact('bob', 'K')).toEqual({ state: 'unavailable', why: 'no_core' });
    expect(pinnedKtKeys('x', 'y')).toBeNull();
    expect(pinnedKtKeys(' ' + 'a'.repeat(43), 'b'.repeat(43))).toEqual({ signing: 'a'.repeat(43), vrf: 'b'.repeat(43) });
  });

  it('acknowledging hides an alert but keeps it', async () => {
    const { kt, answers } = setup();
    answers.lookup.set('bob', { head: head(3), proof: 'bad:bad_head', pending: false });
    await kt.checkContact('bob', 'K');
    const seen: number[] = [];
    kt.onAlerts = (a) => seen.push(a.length);
    const after = await kt.acknowledge(0);
    expect(after).toHaveLength(1);
    expect(after[0]!.acknowledged).toBe(true);
    expect(seen).toEqual([1]);
  });

  describe('head gossip between contacts (Phase 12)', () => {
    it('accepts only exact, well-formed heads', () => {
      expect(parseHead(head(3))).toEqual(head(3));
      for (const bad of [null, [], { ...head(3), x: 1 }, { ...head(3), epoch: -1 }, { ...head(3), epoch: 1.5 },
        { ...head(3), root: 'short' }, { ...head(3), signature: 'x' }]) expect(parseHead(bad)).toBeNull();
    });

    it('a contact seeing the same log is consistent; a different signed root for an epoch is a split, with both heads kept', async () => {
      const { kt, make, answers } = setup();
      answers.lookup.set('bob', lookup(9, 1, 'K'));
      await kt.checkContact('bob', 'K');
      expect(await kt.latestHead()).toEqual(head(9));
      expect(await kt.gossip('bob', head(9))).toBe('consistent');
      expect(await kt.gossip('bob', head(9, 'forked'))).toBe('split');
      const alerts = await make().alerts();
      expect(alerts[0]).toMatchObject({ kind: 'split', detail: expect.stringContaining('@bob’s phone was shown a different signed log for epoch 9') });
    });

    it('compares older epochs it still holds, and adopts a newer head so a later rollback is caught', async () => {
      const { kt, answers } = setup();
      for (const e of [5, 6, 7]) {
        answers.lookup.set('bob', lookup(e, 1, 'K'));
        await kt.checkContact('bob', 'K');
      }
      expect(await kt.gossip('carol', head(6))).toBe('consistent');
      expect(await kt.gossip('carol', head(2))).toBe('unknown');
      expect(await kt.gossip('carol', head(12))).toBe('adopted');
      expect(await kt.latestHead()).toEqual(head(12));
      // The server now shows this phone epoch 8: behind what a contact proved exists.
      answers.lookup.set('bob', lookup(8, 1, 'K'));
      expect(await kt.checkContact('bob', 'K')).toEqual({ state: 'failed', reason: 'rollback' });
      // And epoch 12 with another root: a split between the server's answer and the gossip.
      answers.lookup.set('bob', lookup(12, 1, 'K', 'other'));
      expect(await kt.checkContact('bob', 'K')).toEqual({ state: 'failed', reason: 'split' });
    });

    it('ignores heads the server did not sign, malformed ones, and builds that cannot check', async () => {
      const { kt, answers } = setup();
      answers.lookup.set('bob', lookup(9, 1, 'K'));
      await kt.checkContact('bob', 'K');
      expect(await kt.gossip('mallory', { ...head(9, 'forked'), signature: 'f'.repeat(86) })).toBe('ignored');
      expect(await kt.gossip('mallory', { epoch: 9 })).toBe('ignored');
      expect(await kt.alerts()).toEqual([]);
      expect(await setup({ verify: null }).kt.gossip('bob', head(9))).toBe('ignored');
      expect(await setup({ pinned: null, dev: false }).kt.gossip('bob', head(9))).toBe('ignored');
    });
  });

  describe('MLS device keys in the log (ADR-030)', () => {
    it('a logged device passes; a set is reused for a minute, so a commit adding several costs one lookup', async () => {
      const { kt, answers } = setup();
      answers.devices.set('bob', devices(5, ['D1', 'D2']));
      expect(await kt.checkDevices('bob', ['D1'])).toBe('logged');
      expect(await kt.checkDevices('bob', ['D1', 'D2'])).toBe('logged');
      expect(answers.deviceLookups).toBe(1);
      expect(await kt.checkDevices('bob', [])).toBe('logged');
      expect(await kt.alerts()).toEqual([]);
    });

    it('an unlogged device gets a grace period (a just-registered key), then counts as unlogged with an alert', async () => {
      const { kt, answers, clock } = setup();
      answers.devices.set('bob', devices(5, ['D1']));
      expect(await kt.checkDevices('bob', ['GHOST'])).toBe('pending');
      clock.advance(DEVICE_GRACE_MS + 1);
      expect(await kt.checkDevices('bob', ['GHOST'])).toBe('unlogged');
      expect((await kt.alerts())[0]).toMatchObject({ kind: 'device_unlogged', detail: expect.stringContaining('@bob') });
    });

    it('a device published during the grace period passes, with a fresh lookup past a stale cache', async () => {
      const { kt, answers } = setup();
      answers.devices.set('bob', devices(5, ['D1']));
      expect(await kt.checkDevices('bob', ['D1'])).toBe('logged');
      answers.devices.set('bob', devices(6, ['D1', 'NEW']));
      expect(await kt.checkDevices('bob', ['NEW'])).toBe('logged');
      expect(answers.deviceLookups).toBe(2);
    });

    it('not published yet is pending; a deleted account has no devices; no pins or no core is unknown', async () => {
      const { kt, answers, clock } = setup();
      expect(await kt.checkDevices('carol', ['X'])).toBe('pending');
      answers.devices.set('dave', devices(5, null));
      expect(await kt.checkDevices('dave', ['X'])).toBe('pending');
      clock.advance(DEVICE_GRACE_MS + 1);
      expect(await kt.checkDevices('dave', ['X'])).toBe('unlogged');
      expect(await setup({ verify: null }).kt.checkDevices('bob', ['X'])).toBe('unknown');
      expect(await setup({ pinned: null, dev: false }).kt.checkDevices('bob', ['X'])).toBe('unknown');
    });

    it('device answers feed the same rollback and split checks as identity answers', async () => {
      const { kt, answers } = setup();
      answers.lookup.set('bob', lookup(9, 1, 'K'));
      await kt.checkContact('bob', 'K');
      answers.devices.set('bob', devices(9, ['D1'], 'forked'));
      expect(await kt.checkDevices('bob', ['D1'])).toBe('unknown');
      expect((await kt.alerts()).map((a) => a.kind)).toContain('split');
    });

    it('my own device key must be logged; the screen gets how many keys are logged for me', async () => {
      const { kt, answers, clock } = setup();
      answers.deviceHistory = deviceHistory(7, [['MINE', 'TABLET'], ['MINE']]);
      expect(await kt.checkSelfDevices('MINE')).toEqual({ state: 'verified', logged: 2, epoch: 7 });
      // Missing: pending at first, an alert after an hour.
      answers.deviceHistory = deviceHistory(8, [['TABLET']]);
      expect(await kt.checkSelfDevices('MINE')).toEqual({ state: 'pending' });
      clock.advance(SELF_MISSING_AFTER_MS + 1);
      expect(await kt.checkSelfDevices('MINE')).toEqual({ state: 'alert', reason: 'self_device' });
    });
  });
});
