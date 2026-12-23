/**
 * Key transparency, the phone's side (ADR-024).
 *
 * The server keeps a public, append-only log (Meta's AKD) of every account's Signal
 * identity key and signs each epoch's root. The proofs are checked in the native core
 * (native/sky-kt via sky-mls: `kt_lookup`, `kt_history`); this class adds what only
 * the phone can check over time:
 * - epochs never go backwards, and one epoch never has two roots (a split view: both
 *   signed heads are kept as evidence);
 * - a contact's key in the log is the key this phone actually uses for them;
 * - my own entry: every version since I first saw myself in the log is my key, so a
 *   substitution is caught even if the server reverts it later;
 * - my account must appear in the log (within an hour of trying);
 * - MLS device keys (Phase 12, ADR-030): under `mls:<username>` the log holds each
 *   account's group-encryption device keys. A device is added to a group only if its key
 *   is logged, a device someone else added is checked too, and my own key must be there;
 * - gossip (Phase 12): contacts swap their latest signed head inside end-to-end
 *   encrypted messages. Two server-signed heads for one epoch with different roots
 *   prove the server showed two people different logs (a split view), whoever spots it;
 *   a contact's newer head is adopted, so a server that freezes or rolls back this
 *   phone's view is caught too. A head only counts if the server's key signed it.
 *
 * Keys: release builds pin the head-signing and VRF public keys
 * (EXPO_PUBLIC_SKY_KT_SIGNING_KEY / _VRF_KEY). Development builds without pins use
 * what the server reports, remember it, and warn if it ever changes. Release builds
 * without pins don't check (and say so).
 *
 * State is kept in the encrypted database (the Signal store's kv), never plain storage.
 */
import { strFromU8, strToU8 } from '@/features/messaging/utf8';

export type KtHead = { epoch: number; root: string; signature: string };
export type KtAnswer = { head: KtHead | null; proof: string | null; pending: boolean };
export type KtApi = {
  keys(): Promise<{ signing_key: string; vrf_key: string }>;
  lookup(username: string): Promise<KtAnswer>;
  history(): Promise<KtAnswer>;
  /** `username`'s MLS device keys (`mls:<username>`). */
  devices(username: string): Promise<KtAnswer>;
  /** Every version of my own MLS device keys. */
  deviceHistory(): Promise<KtAnswer>;
};
export type KtEntry = { kind: 'identity'; key: string } | { kind: 'deleted' } | { kind: 'mls_devices'; keys: string[] };
/** The label holding `username`'s MLS device keys (usernames never contain ':'). */
export const mlsLabel = (username: string) => `mls:${username}`;

/**
 * Whether group-encryption device keys are in the public log:
 * - `logged`: every key given is in the account's logged set;
 * - `unlogged`: at least one isn't (an alert was raised): don't trust that device;
 * - `pending`: not published yet (a device that just registered), check again soon;
 * - `unknown`: can't check here (no pins, no core, offline, or a failed proof that
 *   raised its own alert).
 */
export type DeviceCheck = 'logged' | 'unlogged' | 'pending' | 'unknown';
export type SelfDevices =
  | { state: 'verified'; logged: number; epoch: number }
  | { state: 'pending' }
  | { state: 'alert'; reason: KtAlertKind }
  | { state: 'unavailable'; why: 'no_pins' | 'no_core' | 'offline' };
type Version = { version: number; epoch: number; entry: KtEntry };
/** The native core's verifier (rejects with an error whose `code` is the core's code). */
export type KtVerify = (op: 'kt_lookup' | 'kt_history' | 'kt_head', args: Record<string, unknown>) => Promise<Record<string, unknown>>;
export type KtKv = { getKv(k: string): Promise<Uint8Array | null>; setKv(k: string, v: Uint8Array): Promise<void> };

export type KtAlertKind = 'self_key' | 'self_missing' | 'rollback' | 'split' | 'bad_proof' | 'keys_changed' | 'device_unlogged' | 'self_device';
export type KtAlert = { kind: KtAlertKind; at: number; detail: string; acknowledged?: boolean };

export type ContactKt =
  | { state: 'verified'; epoch: number; version: number }
  /** In the log with a different key than the one this phone uses for them. */
  | { state: 'changed'; epoch: number; version: number }
  | { state: 'deleted' }
  /** Not in the log yet (a new account, or the next epoch is coming). */
  | { state: 'pending' }
  /** The answer didn't verify, or contradicted an earlier one (an alert was raised). */
  | { state: 'failed'; reason: KtAlertKind }
  | { state: 'unavailable'; why: 'no_pins' | 'no_core' | 'offline' };

export type SelfKt =
  | { state: 'verified'; epoch: number; versions: number }
  | { state: 'pending' }
  | { state: 'alert'; reason: KtAlertKind }
  | { state: 'unavailable'; why: 'no_pins' | 'no_core' | 'offline' }
  | { state: 'unknown' };

type Saved = {
  epoch: number;
  root: string | null;
  /** Server-reported keys remembered by development builds (trust on first use). */
  served: { signing: string; vrf: string } | null;
  /** The first epoch from which every version of my entry must be my key. */
  selfFrom: number | null;
  /** When I first looked for myself and wasn't there (ms). */
  selfMissingSince: number | null;
  contacts: Record<string, { epoch: number; version: number }>;
  alerts: KtAlert[];
  /** Two signed heads for one epoch, kept as evidence. */
  evidence: KtHead[];
  /** When I first looked for my own device key and it wasn't logged (ms). */
  selfDeviceMissingSince?: number | null;
  /** When a contact's device key was first missing from their logged set (ms). */
  pendingDevices?: Record<string, number>;
  /** The newest signed head seen (from the server or a contact), for gossip. */
  head: KtHead | null;
  /** Recent signed heads by epoch, to compare a contact's older heads against. */
  heads: Record<string, KtHead>;
};

export type GossipResult = 'consistent' | 'adopted' | 'split' | 'unknown' | 'ignored';
const HEADS_KEPT = 32;
const B64_32 = /^[A-Za-z0-9_-]{43}$/;
const B64_64 = /^[A-Za-z0-9_-]{86}$/;

/** A head as it arrives from a contact: exact shape or nothing. */
export function parseHead(x: unknown): KtHead | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== 'epoch,root,signature') return null;
  return typeof o.epoch === 'number' && Number.isSafeInteger(o.epoch) && o.epoch >= 0
    && typeof o.root === 'string' && B64_32.test(o.root)
    && typeof o.signature === 'string' && B64_64.test(o.signature)
    ? { epoch: o.epoch, root: o.root, signature: o.signature } : null;
}

const KEY = 'kt/v1';
export const SELF_MISSING_AFTER_MS = 3_600_000;
/** How long a device key may be missing from the log before it counts as unlogged. */
export const DEVICE_GRACE_MS = 120_000;
const MAX_ALERTS = 50;

const fresh = (): Saved => ({ epoch: 0, root: null, served: null, selfFrom: null, selfMissingSince: null, contacts: {}, alerts: [], evidence: [], head: null, heads: {} });

export class KtFailure extends Error {
  constructor(readonly reason: KtAlertKind) {
    super(`kt: ${reason}`);
  }
}

export class KeyTransparency {
  private saved: Saved | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private deviceCache = new Map<string, { at: number; keys: Set<string> }>();
  /** Called whenever the alert list changes. */
  onAlerts: ((alerts: KtAlert[]) => void) | null = null;

  constructor(
    private api: KtApi,
    private verify: KtVerify | null,
    private kv: KtKv,
    private pinned: { signing: string; vrf: string } | null,
    private allowServed: boolean,
    private me: string,
    private now: () => number = Date.now,
  ) {}

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const r = this.queue.then(f, f);
    this.queue = r.catch(() => {});
    return r;
  }

  private async state(): Promise<Saved> {
    if (!this.saved) {
      const raw = await this.kv.getKv(KEY);
      try {
        this.saved = raw && raw.length ? { ...fresh(), ...(JSON.parse(strFromU8(raw)) as Partial<Saved>) } : fresh();
      } catch {
        this.saved = fresh();
      }
    }
    return this.saved;
  }

  private async save() {
    if (this.saved) await this.kv.setKv(KEY, strToU8(JSON.stringify(this.saved)));
  }

  private alert(s: Saved, kind: KtAlertKind, detail: string) {
    if (s.alerts.some((a) => a.kind === kind && a.detail === detail)) return;
    s.alerts = [{ kind, at: this.now(), detail }, ...s.alerts].slice(0, MAX_ALERTS);
    this.onAlerts?.(s.alerts);
  }

  async alerts(): Promise<KtAlert[]> {
    return (await this.state()).alerts;
  }

  /** Hide an alert from banners; it stays in the list (acknowledged). */
  acknowledge(index: number): Promise<KtAlert[]> {
    return this.serial(async () => {
      const s = await this.state();
      if (s.alerts[index]) s.alerts[index] = { ...s.alerts[index]!, acknowledged: true };
      await this.save();
      this.onAlerts?.(s.alerts);
      return s.alerts;
    });
  }

  /** The keys to verify with, or why there are none. */
  private async keys(s: Saved): Promise<{ signing: string; vrf: string } | 'no_pins'> {
    if (this.pinned) return this.pinned;
    if (!this.allowServed) return 'no_pins';
    const k = await this.api.keys();
    const now = { signing: k.signing_key, vrf: k.vrf_key };
    if (s.served && (s.served.signing !== now.signing || s.served.vrf !== now.vrf)) {
      this.alert(s, 'keys_changed', 'The server’s key transparency keys changed.');
      throw new KtFailure('keys_changed');
    }
    s.served = now;
    return now;
  }

  /** The signed head this phone already holds for `epoch`, if any. */
  private known(s: Saved, epoch: number): { root: string; head: KtHead | null } | null {
    const h = s.heads[String(epoch)];
    if (h) return { root: h.root, head: h };
    return epoch === s.epoch && s.root ? { root: s.root, head: s.head?.epoch === epoch ? s.head : null } : null;
  }

  private remember(s: Saved, head: KtHead) {
    s.heads[String(head.epoch)] = head;
    const epochs = Object.keys(s.heads).map(Number).sort((a, b) => b - a);
    for (const e of epochs.slice(HEADS_KEPT)) delete s.heads[String(e)];
    if (head.epoch > s.epoch) {
      s.epoch = head.epoch;
      s.root = head.root;
    }
    if (!s.head || head.epoch >= s.head.epoch) s.head = head;
  }

  private split(s: Saved, mine: KtHead | null, other: KtHead, detail: string) {
    s.evidence = [...s.evidence, ...(mine ? [mine] : []), other].slice(-10);
    this.alert(s, 'split', detail);
  }

  /** Checks a verified head from the server against everything seen before. */
  private observe(s: Saved, head: KtHead) {
    if (head.epoch < s.epoch) {
      this.alert(s, 'rollback', `The server showed epoch ${head.epoch} after epoch ${s.epoch}.`);
      throw new KtFailure('rollback');
    }
    const k = this.known(s, head.epoch);
    if (k && head.root !== k.root) {
      this.split(s, k.head, head, `Two different signed logs for epoch ${head.epoch}.`);
      throw new KtFailure('split');
    }
    this.remember(s, head);
  }

  /** My newest signed head, to send to a contact (null until one was verified). */
  async latestHead(): Promise<KtHead | null> {
    return (await this.state()).head;
  }

  /**
   * A head @from's phone sent (inside an end-to-end encrypted message). Ignored unless
   * the server's key signed it. Never trusted for anything but comparison.
   */
  gossip(from: string, raw: unknown): Promise<GossipResult> {
    return this.serial(async () => {
      const head = parseHead(raw);
      if (!head || !this.verify) return 'ignored';
      const s = await this.state();
      try {
        const keys = await this.keys(s);
        if (keys === 'no_pins') return 'ignored';
        try {
          await this.verify('kt_head', { signing_key: keys.signing, head });
        } catch {
          return 'ignored'; // not signed by SKY's key: a broken or malicious peer, not the server
        }
        const k = this.known(s, head.epoch);
        if (k) {
          if (k.root === head.root) return 'consistent';
          this.split(s, k.head, head, `@${from}’s phone was shown a different signed log for epoch ${head.epoch} than this phone. SKY’s server may be showing one of you a fake view.`);
          return 'split';
        }
        if (head.epoch > s.epoch) {
          this.remember(s, head);
          return 'adopted';
        }
        return 'unknown'; // older than anything kept here
      } catch {
        return 'ignored'; // offline, or the served keys changed (that raises its own alert)
      } finally {
        await this.save();
      }
    });
  }

  private async run(op: 'kt_lookup' | 'kt_history', s: Saved, ans: KtAnswer, username: string, keys: { signing: string; vrf: string }) {
    // `username` is the label: a username, or `mls:<username>` for device keys.
    if (!this.verify) throw new KtFailure('bad_proof');
    try {
      return await this.verify(op, { signing_key: keys.signing, vrf_key: keys.vrf, head: ans.head, username, proof: ans.proof });
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'error';
      this.alert(s, 'bad_proof', `A key transparency proof for @${username} didn’t verify (${code}).`);
      throw new KtFailure('bad_proof');
    }
  }

  /**
   * Checks @username's entry. `inUse` is the identity key (base64url) this phone uses
   * for them, or null if it has none yet.
   */
  checkContact(username: string, inUse: string | null): Promise<ContactKt> {
    return this.serial(async () => {
      if (!this.verify) return { state: 'unavailable', why: 'no_core' };
      const s = await this.state();
      try {
        const keys = await this.keys(s);
        if (keys === 'no_pins') return { state: 'unavailable', why: 'no_pins' };
        let ans: KtAnswer;
        try {
          ans = await this.api.lookup(username);
        } catch {
          return { state: 'unavailable', why: 'offline' };
        }
        if (!ans.head || !ans.proof) return { state: 'pending' };
        const r = (await this.run('kt_lookup', s, ans, username, keys)) as unknown as Version;
        this.observe(s, ans.head);
        const before = s.contacts[username];
        if (before && r.version < before.version) {
          this.alert(s, 'rollback', `@${username}’s entry went back from version ${before.version} to ${r.version}.`);
          throw new KtFailure('rollback');
        }
        s.contacts[username] = { epoch: r.epoch, version: r.version };
        if (r.entry.kind === 'deleted') return { state: 'deleted' };
        if (r.entry.kind !== 'identity') throw new KtFailure('bad_proof'); // the core refuses this already
        if (inUse && r.entry.key !== inUse) return { state: 'changed', epoch: r.epoch, version: r.version };
        return { state: 'verified', epoch: r.epoch, version: r.version };
      } catch (e) {
        if (e instanceof KtFailure) return { state: 'failed', reason: e.reason };
        return { state: 'unavailable', why: 'offline' };
      } finally {
        await this.save();
      }
    });
  }

  /** Checks every version of my own entry. `mine` is my identity key (base64url). */
  checkSelf(mine: string): Promise<SelfKt> {
    return this.serial(async () => {
      if (!this.verify) return { state: 'unavailable', why: 'no_core' };
      const s = await this.state();
      try {
        const keys = await this.keys(s);
        if (keys === 'no_pins') return { state: 'unavailable', why: 'no_pins' };
        let ans: KtAnswer;
        try {
          ans = await this.api.history();
        } catch {
          return { state: 'unavailable', why: 'offline' };
        }
        if (!ans.head || !ans.proof) {
          s.selfMissingSince ??= this.now();
          if (!ans.pending && this.now() - s.selfMissingSince > SELF_MISSING_AFTER_MS) {
            this.alert(s, 'self_missing', 'Your account still isn’t in the public key log.');
            return { state: 'alert', reason: 'self_missing' };
          }
          return { state: 'pending' };
        }
        s.selfMissingSince = null;
        const r = (await this.run('kt_history', s, ans, this.me, keys)) as unknown as { versions: Version[] };
        this.observe(s, ans.head);
        const versions = r.versions; // newest first
        const isMine = (v: Version) => v.entry.kind === 'identity' && v.entry.key === mine;
        if (s.selfFrom === null) {
          // From the oldest version of an unbroken run of my key up to now.
          let from: number | null = null;
          for (const v of versions) {
            if (!isMine(v)) break;
            from = v.epoch;
          }
          if (from === null) {
            this.alert(s, 'self_key', 'The public key log shows a different key for your account than this phone’s.');
            return { state: 'alert', reason: 'self_key' };
          }
          s.selfFrom = from;
        }
        const bad = versions.filter((v) => v.epoch >= s.selfFrom! && !isMine(v));
        for (const v of bad) {
          this.alert(s, 'self_key', `In epoch ${v.epoch}, the log showed a different key for your account.`);
        }
        if (bad.length) return { state: 'alert', reason: 'self_key' };
        return { state: 'verified', epoch: ans.head.epoch, versions: versions.length };
      } catch (e) {
        if (e instanceof KtFailure) return { state: 'alert', reason: e.reason };
        return { state: 'unavailable', why: 'offline' };
      } finally {
        await this.save();
      }
    });
  }

  /**
   * Are these MLS device keys (base64url) of @username in the public log? Called before
   * adding a device to a group, and for devices others added. A verified set is reused
   * for a minute, so one commit adding several devices costs one lookup.
   */
  checkDevices(username: string, deviceKeys: string[]): Promise<DeviceCheck> {
    return this.serial(async () => {
      if (!deviceKeys.length) return 'logged';
      if (!this.verify) return 'unknown';
      const s = await this.state();
      // The verified set: from the last minute's cache, else from a fresh lookup.
      const fetchSet = async (): Promise<Set<string> | DeviceCheck> => {
        const keys = await this.keys(s);
        if (keys === 'no_pins') return 'unknown';
        let ans: KtAnswer;
        try {
          ans = await this.api.devices(username);
        } catch {
          return 'unknown';
        }
        if (!ans.head || !ans.proof) return 'pending';
        const r = (await this.run('kt_lookup', s, ans, mlsLabel(username), keys)) as unknown as Version;
        this.observe(s, ans.head);
        const set = new Set(r.entry.kind === 'mls_devices' ? r.entry.keys : []);
        this.deviceCache.set(username, { at: this.now(), keys: set });
        return set;
      };
      try {
        const cached = this.deviceCache.get(username);
        let set: Set<string> | DeviceCheck = cached && this.now() - cached.at < 60_000 ? cached.keys : await fetchSet();
        // A cached set may predate a device that just registered: look once more.
        if (set === cached?.keys && deviceKeys.some((k) => !cached.keys.has(k))) set = await fetchSet();
        if (typeof set === 'string') return set;
        if (deviceKeys.every((k) => (set as Set<string>).has(k))) {
          if (s.pendingDevices?.[username] !== undefined) delete s.pendingDevices[username];
          return 'logged';
        }
        if (s.pendingDevices?.[username] === undefined) {
          // First miss: a new device's key is published within about 10 s. Wait once.
          s.pendingDevices = { ...(s.pendingDevices ?? {}), [username]: this.now() };
          return 'pending';
        }
        if (this.now() - s.pendingDevices[username]! < DEVICE_GRACE_MS) return 'pending';
        this.alert(s, 'device_unlogged', `A group-encryption device of @${username} isn’t in SKY’s public key log, so SKY didn’t trust it.`);
        return 'unlogged';
      } catch {
        return 'unknown'; // a failed proof or contradiction raised its own alert
      } finally {
        await this.save();
      }
    });
  }

  /**
   * My own MLS device key (base64url) must be in my logged device set (within the hour,
   * like my identity key). Also reports how many device keys the log holds for me, so I
   * can compare it with my linked devices.
   */
  checkSelfDevices(mine: string): Promise<SelfDevices> {
    return this.serial(async () => {
      if (!this.verify) return { state: 'unavailable', why: 'no_core' };
      const s = await this.state();
      try {
        const keys = await this.keys(s);
        if (keys === 'no_pins') return { state: 'unavailable', why: 'no_pins' };
        let ans: KtAnswer;
        try {
          ans = await this.api.deviceHistory();
        } catch {
          return { state: 'unavailable', why: 'offline' };
        }
        const missingSince = () => {
          s.selfDeviceMissingSince ??= this.now();
          return this.now() - s.selfDeviceMissingSince > SELF_MISSING_AFTER_MS;
        };
        if (!ans.head || !ans.proof) {
          if (!ans.pending && missingSince()) {
            this.alert(s, 'self_device', 'This phone’s group-encryption key still isn’t in the public key log.');
            return { state: 'alert', reason: 'self_device' };
          }
          return { state: 'pending' };
        }
        const r = (await this.run('kt_history', s, ans, mlsLabel(this.me), keys)) as unknown as { versions: Version[] };
        this.observe(s, ans.head);
        const latest = r.versions[0]?.entry;
        const set = latest?.kind === 'mls_devices' ? latest.keys : [];
        if (!set.includes(mine)) {
          if (!ans.pending && missingSince()) {
            this.alert(s, 'self_device', 'This phone’s group-encryption key isn’t in your logged devices. Check your linked devices.');
            return { state: 'alert', reason: 'self_device' };
          }
          return { state: 'pending' };
        }
        s.selfDeviceMissingSince = null;
        return { state: 'verified', logged: set.length, epoch: ans.head.epoch };
      } catch (e) {
        if (e instanceof KtFailure) return { state: 'alert', reason: e.reason };
        return { state: 'unavailable', why: 'offline' };
      } finally {
        await this.save();
      }
    });
  }

  /** After a recovery onto a new key, my history restarts from the new key. */
  resetSelf(): Promise<void> {
    return this.serial(async () => {
      const s = await this.state();
      s.selfFrom = null;
      s.selfMissingSince = null;
      await this.save();
    });
  }
}

/** Pinned public keys from the build (base64url, 32 bytes each), or null. */
export function pinnedKtKeys(
  signing = process.env.EXPO_PUBLIC_SKY_KT_SIGNING_KEY,
  vrf = process.env.EXPO_PUBLIC_SKY_KT_VRF_KEY,
): { signing: string; vrf: string } | null {
  const ok = (s?: string) => !!s && /^[A-Za-z0-9_-]{43}$/.test(s.trim());
  return ok(signing) && ok(vrf) ? { signing: signing!.trim(), vrf: vrf!.trim() } : null;
}
