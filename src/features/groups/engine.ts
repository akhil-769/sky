/**
 * Groups on this device: the MLS core (OpenMLS, native/sky-mls) driven against SKY's
 * delivery service (server/src/routes/groups.rs). ADR-023.
 *
 * - One operation at a time (a queue), because commits, sends and saves must never
 *   interleave. The whole MLS state is saved to the encrypted database after every
 *   change, and before a commit is posted, so keys are never handed out or used
 *   before they are stored.
 * - The server orders commits (one per epoch). A refused commit is discarded; a
 *   refused message ("stale epoch") is re-encrypted after catching up, once.
 * - Membership follows the server's roster, checked against what MLS says:
 *   any member removes leaves that are no longer entitled (left, removed, revoked);
 *   admins add the devices of people on the roster, members add their own new devices.
 *   Anyone MLS adds who isn't on the roster is shown as a warning in the chat.
 * - Device keys and key transparency (ADR-030): a device is added only if its MLS
 *   signature key is in the public key log for its account; devices others add, and
 *   everyone already there when I join, are checked too, with a warning in the chat for
 *   any that aren't logged. If this phone can't check (no pins, offline), it goes on.
 * - Approvals (ADR-031): an admin's phone adds someone new only with a signed approval
 *   from an admin's device in the group (an invite or an approved request), or proof
 *   that they hold an invite link an admin signed. The member list alone isn't enough.
 * - Group state on the phones (ADR-032): who the admins are, who was removed when, and
 *   which links are revoked or used up travel between phones inside MLS (`gstate`),
 *   from admins only. The server's roles are shown, but this phone's list decides.
 * - Everything a member sends is validated (decodeWire) and only chat kinds are
 *   accepted. Name changes and timers only count from admins. Editing and deleting are
 *   limited to the sender's own messages by the store.
 */
import { b64url, fromB64url } from '@/lib/b64';
import { secureRandomBytes } from '@/lib/random';
import { decodeWire, encodeWire, type Wire } from '@/features/messaging/protocol';
import { identityOf, makeJoinLink, openPreview, parseIdentity, parseJoinLink, sealPreview, type Preview } from './links';
import { MlsError, type MlsCall } from './mlsCore';
import { addPayload, approves, linkKeys, linkPayload, parseApproval, parseLinkApproval, proveJoin, type LinkApproval } from './approvals';

export type Role = 'admin' | 'member';

export type Roster = {
  id: string;
  role: Role;
  epoch: number;
  timer_s: number | null;
  approval: boolean;
  members: { username: string; role: Role; joined_at: number; devices: { id: string; in_group: boolean; has_key_packages: boolean }[]; auths?: string[] }[];
  stale: { device: string; username: string }[];
  requests?: { username: string; at: number }[];
  invites?: string[];
  links?: { id: string; expires_at: number; uses: number; max_uses: number | null; auth?: string | null }[];
};

export type GroupInvite = { id: string; group: string; from: string; expires_at: number };

type Queued = { id: string; group: string; kind: 'app' | 'commit' | 'welcome'; epoch: number; body: string; sent_at: number; expires_at: number };

/** What the engine tells the app. Every call carries validated, decrypted data only. */
export interface GroupSink {
  /** A group I'm in (or was just welcomed into, before its roster is known). */
  upsert(gid: string, r: Roster | null): void;
  meta(gid: string, m: Preview, by: string): void;
  currentMeta(gid: string): Preview | null;
  message(gid: string, from: string, w: Wire, sentAt: number, expiresAt: number): void;
  event(gid: string, text: string): void;
  gone(gid: string, why: 'removed' | 'left'): void;
  invites(list: GroupInvite[], requested: string[]): void;
  status(gid: string, ids: string[], s: 'sent' | 'failed'): void;
  /** Group ids this phone has chats for. */
  known(): string[];
}

export type ApiCall = <T>(method: string, path: string, body?: unknown) => Promise<T>;
export type ApiFailure = { status: number; code?: string };

export type Deps = {
  core: MlsCall;
  api: ApiCall;
  /** Reads an API error's HTTP status and code; null for anything else (network). */
  failure: (e: unknown) => ApiFailure | null;
  kv: { get(): Promise<Uint8Array | null>; set(v: Uint8Array): Promise<void> };
  me: { username: string; deviceId: string };
  sink: GroupSink;
  /** Key transparency for MLS device keys (ADR-030). Absent: nothing is checked. */
  devices?: (username: string, keys: string[]) => Promise<'logged' | 'unlogged' | 'pending' | 'unknown'>;
  /** Small engine notes kept with the MLS state: when people were removed (ADR-031). */
  notes?: { get(): Promise<string | null>; set(v: string): Promise<void> };
  /** The last saved state that loaded: tried if the current one can't be (ADR-035). */
  backup?: { get(): Promise<Uint8Array | null>; set(v: Uint8Array): Promise<void> };
  now?: () => number;
};

/** A group this phone is behind on, after everything queued was processed, twice this far apart: stuck. */
export const STUCK_MS = 60_000;

/** Chat kinds a member may send inside a group. */
const GROUP_KINDS = new Set<Wire['t']>(['msg', 'react', 'vote', 'edit', 'delete', 'timer', 'gmeta', 'gstate', 'read', 'typing']);
const KEY_PACKAGES_LOW = 10;
const KEY_PACKAGES_BATCH = 25;
/** When to look again at a device key that wasn't published yet. */
export const DEVICE_RECHECK_MS = 60_000;
/** Admins' phones re-sign approvals for current members this often (ADR-031). */
export const APPROVAL_RENEW_MS = 7 * 86_400_000;
const RENEW_BATCH = 20;
/** Admins' phones re-send the group state this often, for phones that missed it. */
export const STATE_RESEND_MS = 7 * 86_400_000;

/** One group's state as this phone knows it (ADR-032). */
type GroupState = {
  /** Null until known: then seeded once from the member list. */
  admins: string[] | null;
  /** Revoked links' public keys. */
  revoked: string[];
  /** Who joined with each link (by its public key), for use limits. */
  used: Record<string, string[]>;
  /** When this phone last sent the state (as an admin). */
  sentAt: number;
};

export const gidB64 = (gid: string) => b64url(uuidBytes(gid));

export function uuidBytes(u: string): Uint8Array {
  const hex = u.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error('bad uuid');
  return Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
}

export function newGroupId(rand: (n: number) => Uint8Array = secureRandomBytes): string {
  const b = rand(16);
  b[6] = (b[6]! & 0x0f) | 0x40; // version 4
  b[8] = (b[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export class GroupEngine {
  private queue: Promise<unknown> = Promise.resolve();
  private roles = new Map<string, Map<string, Role>>();
  /** People MLS added, to check against the roster once it's fetched. */
  private toVerify = new Map<string, Set<string>>();
  /** Unlogged devices already warned about, per group (`gid|identity`). */
  private warnedDevices = new Set<string>();
  /** Per group, the epoch after each person was last removed: older approvals don't count. */
  private removed: Record<string, Record<string, number>> = {};
  /** People on a member list without an approval, already mentioned (`gid|username`). */
  private warnedUnapproved = new Set<string>();
  /** People who left the MLS tree, to note as removed once the roster confirms it. */
  private leftTree = new Map<string, Map<string, number>>();
  private groups: Record<string, GroupState> = {};
  /** Admins on the server's list that this phone doesn't recognise, already mentioned. */
  private warnedRoles = new Set<string>();
  /** Signed link keys from resolving links, by token, for the join that follows. */
  private linkApprovals = new Map<string, string | null>();
  private ready = false;

  /** The device key was lost (start over): groups can't work on this device id. */
  private keyLost = false;
  /** Per group: when this phone was first seen behind with nothing left to process. */
  private behindSince = new Map<string, number>();
  private rejoined = new Set<string>();

  constructor(private d: Deps) {}

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  private get me() {
    return this.d.me;
  }

  private now() {
    return this.d.now ? this.d.now() : Date.now();
  }

  private async loadNotes() {
    try {
      const raw = await this.d.notes?.get();
      const o = raw ? (JSON.parse(raw) as { removed?: unknown; groups?: unknown }) : null;
      if (o && o.removed && typeof o.removed === 'object') this.removed = o.removed as typeof this.removed;
      if (o && o.groups && typeof o.groups === 'object') this.groups = o.groups as typeof this.groups;
    } catch {
      this.removed = {};
      this.groups = {};
    }
  }

  private async saveNotes() {
    await this.d.notes?.set(JSON.stringify({ removed: this.removed, groups: this.groups })).catch(() => {});
  }

  private state(gid: string): GroupState {
    return (this.groups[gid] ??= { admins: null, revoked: [], used: {}, sentAt: 0 });
  }

  /** Whether this phone counts them as an admin; before it knows, the server's word. */
  private adminHere(gid: string, username: string, roster?: Roster): boolean {
    const a = this.state(gid).admins;
    if (a) return a.includes(username);
    return !!roster?.members.some((m) => m.username === username && m.role === 'admin');
  }

  private async noteRemoved(gid: string, usernames: string[], epoch: number) {
    if (!usernames.length) return;
    const g = (this.removed[gid] ??= {});
    const st = this.state(gid);
    for (const u of usernames) {
      g[u] = Math.max(g[u] ?? 0, epoch);
      if (st.admins) st.admins = st.admins.filter((x) => x !== u);
    }
    await this.saveNotes();
  }

  /** As an admin (on this phone's list), tell the group's phones the state. */
  private async shareState(gid: string) {
    const st = this.state(gid);
    if (!st.admins?.includes(this.me.username)) return;
    const removed = Object.entries(this.removed[gid] ?? {}).slice(-512);
    const used = Object.entries(st.used).slice(-64).map(([k, v]) => [k, v.slice(-1000)] as [string, string[]]);
    await this.sendNow(gid, { v: 1, t: 'gstate', admins: st.admins.slice(0, 256), removed, revoked: st.revoked.slice(-64), used });
    st.sentAt = this.now();
    await this.saveNotes();
  }

  /** A state from a group member: applied only if they're an admin on my list (or it's me). */
  private async applyState(gid: string, sender: string, w: Extract<Wire, { t: 'gstate' }>) {
    const st = this.state(gid);
    const trusted = sender === this.me.username
      || (st.admins ? st.admins.includes(sender) : (await this.roleOf(gid, sender)) === 'admin');
    if (!trusted) return;
    const before = st.admins;
    st.admins = w.admins;
    if (before) {
      for (const u of w.admins) if (!before.includes(u)) this.d.sink.event(gid, u === this.me.username ? 'You’re now an admin.' : `@${u} is now an admin.`);
      for (const u of before) if (!w.admins.includes(u)) this.d.sink.event(gid, u === this.me.username ? 'You’re no longer an admin.' : `@${u} is no longer an admin.`);
    }
    const g = (this.removed[gid] ??= {});
    for (const [u, e] of w.removed) g[u] = Math.max(g[u] ?? 0, e);
    st.revoked = [...new Set([...st.revoked, ...w.revoked])].slice(-64);
    for (const [k, names] of w.used) st.used[k] = [...new Set([...(st.used[k] ?? []), ...names])];
    for (const u of w.admins) this.warnedRoles.delete(`${gid}|${u}`);
    await this.saveNotes();
  }

  /** Seed the admin list once; then mention admins the server shows that this phone doesn't know. */
  private checkRoles(gid: string, r: Roster) {
    const st = this.state(gid);
    if (!st.admins) {
      st.admins = r.members.filter((m) => m.role === 'admin').map((m) => m.username);
      void this.saveNotes();
      return;
    }
    for (const m of r.members) {
      if (m.role !== 'admin' || st.admins.includes(m.username)) continue;
      const k = `${gid}|${m.username}`;
      if (this.warnedRoles.has(k)) continue;
      this.warnedRoles.add(k);
      this.d.sink.event(gid, `SKY’s server lists @${m.username} as an admin, but no admin made them one in this group, so this phone doesn’t treat them as one.`);
    }
  }

  private async persist() {
    const r = await this.d.core('save');
    await this.d.kv.set(fromB64url(r.state as string));
  }

  /** Load the saved state, make this device's MLS identity once, keep key packages topped up. */
  start(): Promise<void> {
    return this.serial(async () => {
      await this.loadNotes();
      const saved = await this.d.kv.get();
      const id = identityOf(this.me.username, this.me.deviceId);
      let loaded = false;
      try {
        await this.d.core('load', saved ? { state: b64url(saved) } : {});
        loaded = !!saved;
      } catch {
        // Unreadable: the last state that loaded keeps this device's key, so groups it's
        // behind on can be rejoined. With neither, start over: a new device key, which
        // the server refuses for this device (pinned, ADR-030).
        const prev = await this.d.backup?.get().catch(() => null);
        try {
          await this.d.core('load', prev ? { state: b64url(prev) } : {});
        } catch {
          await this.d.core('load', {});
        }
      }
      if (loaded && saved) await this.d.backup?.set(saved).catch(() => {});
      const have = await this.d.core('identity');
      if (have.identity && have.identity !== id) await this.d.core('load', {}); // another account on this install
      await this.d.core('init', { identity: id });
      await this.persist();
      await this.topUp();
      this.ready = true;
    });
  }

  private async topUp() {
    const c = await this.d.api<{ one_time: number; last_resort: boolean }>('GET', '/v1/mls/key-packages/count');
    const count = c.one_time < KEY_PACKAGES_LOW ? KEY_PACKAGES_BATCH - c.one_time : 0;
    if (!count && c.last_resort) return;
    const r = await this.d.core('key_packages', { count, last_resort: !c.last_resort });
    const pk = r.packages as string[];
    await this.persist(); // their private keys are stored before anyone can use them
    try {
      await this.d.api('PUT', '/v1/mls/key-packages', {
        packages: pk.slice(0, count),
        ...(c.last_resort ? {} : { last_resort: pk[count] }),
      });
    } catch (e) {
      if (this.d.failure(e)?.code !== 'signature_key_changed') throw e;
      // This phone's group key is gone for good. Say so once per group, plainly.
      if (!this.keyLost) {
        this.keyLost = true;
        for (const gid of this.d.sink.known()) this.d.sink.event(gid, 'This phone lost its group encryption keys, so it can’t read this group any more. To use groups here again, link this phone again as a new device (Settings, Devices).');
      }
    }
  }

  /** Catch up: queued MLS messages in order, then rosters (and membership fixes). */
  sync(): Promise<void> {
    if (!this.ready) return Promise.resolve();
    return this.serial(async () => {
      await this.drain();
      const list = await this.d.api<{ groups: { id: string }[]; invites: GroupInvite[]; requests: string[] }>('GET', '/v1/groups');
      this.d.sink.invites(list.invites, list.requests);
      const ids = new Set(list.groups.map((g) => g.id));
      for (const gid of this.d.sink.known()) {
        if (!ids.has(gid)) await this.forget(gid, 'removed');
      }
      for (const g of list.groups) await this.refresh(g.id);
    });
  }

  /** Re-read one group's roster and fix its membership. */
  syncGroup(gid: string): Promise<Roster | null> {
    return this.serial(async () => {
      await this.drain();
      return this.refresh(gid);
    });
  }

  private async refresh(gid: string): Promise<Roster | null> {
    let r: Roster;
    try {
      r = await this.d.api<Roster>('GET', `/v1/groups/${gid}`);
    } catch (e) {
      if (this.d.failure(e)?.status === 404) await this.forget(gid, 'removed');
      else throw e;
      return null;
    }
    this.roles.set(gid, new Map(r.members.map((m) => [m.username, m.role])));
    this.checkRoles(gid, r);
    this.d.sink.upsert(gid, r);
    this.verifyAdds(gid, r);
    await this.reconcile(r);
    return r;
  }

  private verifyAdds(gid: string, r: Roster) {
    const added = this.toVerify.get(gid);
    if (!added) return;
    this.toVerify.delete(gid);
    const onRoster = new Set(r.members.map((m) => m.username));
    for (const u of added) {
      if (!onRoster.has(u)) {
        this.d.sink.event(gid, `Warning: @${u} was added to this group’s encryption but isn’t on its member list. If you don’t know them, leave the group.`);
      }
    }
  }

  private async forget(gid: string, why: 'removed' | 'left') {
    await this.d.core('forget', { group_id: gidB64(gid) }).catch(() => {});
    await this.persist();
    this.roles.delete(gid);
    delete this.groups[gid];
    delete this.removed[gid];
    await this.saveNotes();
    this.d.sink.gone(gid, why);
  }

  /**
   * Crash recovery (ADR-035). The server says this device is in the group, but this
   * phone has no state for it or is behind, after processing everything queued, twice
   * a minute apart: drop what's left of it and ask to be added back. Another
   * member's phone removes the old leaf; an admin's (or my other device's) adds it again.
   */
  private async maybeRejoin(gid: string, r: Roster, epoch: number | null) {
    if (this.keyLost || this.rejoined.has(gid)) return;
    const mine = r.members.find((m) => m.username === this.me.username)?.devices.find((d) => d.id === this.me.deviceId);
    if (!mine?.in_group) return; // not added yet: nothing is lost
    // Seen twice a minute apart, so a welcome or commit still on its way isn't mistaken for loss.
    const since = this.behindSince.get(gid);
    if (since === undefined) { this.behindSince.set(gid, this.now()); return; }
    if (this.now() - since < STUCK_MS) return;
    this.rejoined.add(gid);
    this.behindSince.delete(gid);
    await this.d.core('forget', { group_id: gidB64(gid) }).catch(() => {});
    await this.persist();
    try {
      await this.d.api('POST', `/v1/groups/${gid}/rejoin`, {});
    } catch (e) {
      this.rejoined.delete(gid);
      throw e;
    }
    this.d.sink.event(gid, 'This phone lost its place in the group’s encryption, so it asked to be added back. Messages sent until then can’t be read here.');
  }

  private async epochOf(gid: string): Promise<number | null> {
    try {
      return (await this.d.core('members', { group_id: gidB64(gid) })).epoch as number;
    } catch (e) {
      if (e instanceof MlsError && e.code === 'unknown_group') return null;
      throw e;
    }
  }

  /** Make MLS match the roster (when this device is in step with the server). */
  private async reconcile(r: Roster) {
    const gid = r.id;
    const epoch = await this.epochOf(gid);
    if (epoch === null || epoch < r.epoch) {
      await this.maybeRejoin(gid, r, epoch);
      return;
    }
    this.behindSince.delete(gid);
    if (epoch !== r.epoch) return; // still catching up
    // Nothing of ours is in flight here (one operation at a time): a pending commit
    // left by a crash is stale, so drop it before making a new one.
    await this.d.core('discard', { group_id: gidB64(gid) }).catch(() => {});
    if (r.stale.length) {
      const ok = await this.commit(gid, r.epoch, () => this.d.core('remove', {
        group_id: gidB64(gid), identities: r.stale.map((s) => identityOf(s.username, s.device)),
      }), { removes: r.stale.map((s) => s.device) });
      if (!ok) return;
      const gone = [...new Set(r.stale.map((x) => x.username))].filter((u) => !r.members.some((m) => m.username === u));
      await this.noteRemoved(gid, gone, r.epoch + 1);
      r = { ...r, epoch: r.epoch + 1, stale: [] };
      if (gone.length) await this.shareState(gid).catch(() => {});
    }
    // Out of the tree and off the roster: removed (or left). Approvals from before
    // don't let them back in. Out of the tree but still a member: lost their devices.
    const left = this.leftTree.get(gid);
    if (left) {
      this.leftTree.delete(gid);
      for (const [u, e] of left) if (!r.members.some((m) => m.username === u)) await this.noteRemoved(gid, [u], e);
    }
    const admin = r.role === 'admin';
    if (admin && this.state(gid).sentAt < this.now() - STATE_RESEND_MS) await this.shareState(gid).catch(() => {});
    const approved = admin ? await this.approvedMembers(gid, r) : null;
    const want = r.members
      .filter((m) => (admin && approved!.has(m.username)) || m.username === this.me.username)
      .flatMap((m) => m.devices.filter((d) => !d.in_group && d.has_key_packages && d.id !== this.me.deviceId).map((d) => d.id));
    if (!want.length) return;
    const claimed = await this.d.api<{ packages: { device: string; username: string; package: string }[] }>('POST', `/v1/groups/${gid}/key-packages`, { devices: want });
    const packages = await this.loggedOnly(gid, claimed.packages);
    if (!packages.length) return;
    const added = await this.commit(gid, r.epoch, () => this.d.core('add', {
      group_id: gidB64(gid), key_packages: packages.map((p) => p.package),
    }), { adds: packages.map((p) => p.device) });
    // New members learn the group's name and state from an admin, inside MLS.
    const meta = this.d.sink.currentMeta(gid);
    if (added && admin && meta) await this.sendNow(gid, { v: 1, t: 'gmeta', name: meta.name, ...(meta.desc ? { desc: meta.desc } : {}) });
    if (added && admin) await this.shareState(gid).catch(() => {});
  }

  /**
   * Who may have devices added (ADR-031): me, anyone with a device already in the MLS
   * tree, and anyone with an approval that checks out. Anyone else on the member list
   * is left out, with a note in the chat once.
   */
  private async approvedMembers(gid: string, r: Roster): Promise<Set<string>> {
    const m = await this.d.core('members', { group_id: gidB64(gid) });
    const tree = new Map<string, string>();
    for (const k of (m.member_keys as { identity?: unknown; signature_key?: unknown }[] | undefined) ?? []) {
      if (typeof k.identity === 'string' && typeof k.signature_key === 'string') tree.set(k.identity, k.signature_key);
    }
    const inTree = new Set([...tree.keys()].map((id) => parseIdentity(id)?.username).filter((u): u is string => !!u));
    const st = this.state(gid);
    const ok = new Set<string>([this.me.username, ...inTree]);
    const renew: string[] = [];
    for (const member of r.members) {
      if (member.username === this.me.username) continue;
      const ctx = {
        gid, username: member.username, tree, now: this.now(),
        isAdmin: (u: string) => this.adminHere(gid, u, r),
        removedAt: this.removed[gid]?.[member.username] ?? 0,
      };
      let viaLink: string | null = null;
      const newest = Math.max(-1, ...(member.auths ?? []).map((raw) => {
        const a = parseApproval(raw);
        if (!a || !approves(a, ctx)) return -1;
        if (a.k === 'join') {
          // A revoked link, or one already used by as many people as it allows.
          const used = st.used[a.link.pub] ?? [];
          if (st.revoked.includes(a.link.pub)) return -1;
          if (a.link.max && !used.includes(member.username) && used.length >= a.link.max) return -1;
          viaLink = a.link.pub;
        }
        return a.at;
      }));
      if (ok.has(member.username)) {
        // In the group already: keep a fresh approval on file, so that if they lose
        // every device, admins' phones can add their new one.
        if (newest < this.now() - APPROVAL_RENEW_MS && renew.length < RENEW_BATCH) renew.push(member.username);
        continue;
      }
      if (newest >= 0) {
        ok.add(member.username);
        if (viaLink) {
          st.used[viaLink] = [...new Set([...(st.used[viaLink] ?? []), member.username])];
          await this.saveNotes();
        }
      } else if (member.devices.some((d) => !d.in_group)) {
        const k = `${gid}|${member.username}`;
        if (!this.warnedUnapproved.has(k)) {
          this.warnedUnapproved.add(k);
          this.d.sink.event(gid, `@${member.username} is on the member list, but no admin approved them on a phone in this group, so SKY didn’t add them. If an admin meant them to be here: group info, tap their name, Approve and add.`);
        }
      }
    }
    if (renew.length) await this.authorize(gid, renew).catch(() => {});
    return ok;
  }

  /** My signed approval for these people to join (ADR-031), stored for other admins. */
  private async authorize(gid: string, usernames: string[]) {
    const m = await this.d.core('members', { group_id: gidB64(gid) });
    const by = identityOf(this.me.username, this.me.deviceId);
    for (const u of usernames) {
      const body = { g: gid, u, by, e: Number(m.epoch), at: this.now() };
      const r = await this.d.core('sign_auth', { payload: addPayload(body) });
      const auth = JSON.stringify({ v: 1, k: 'add', ...body, sig: r.signature });
      await this.d.api('POST', `/v1/groups/${gid}/auths`, { username: u, auth });
    }
  }

  /**
   * Key packages whose device key is in the public log (ADR-030). Unlogged ones are left
   * out with a warning; pending ones wait for the next sync; if this phone can't check,
   * they all go ahead as before.
   */
  private async loggedOnly<T extends { username: string; package: string }>(gid: string, list: T[]): Promise<T[]> {
    if (!this.d.devices || !list.length) return list;
    const out: T[] = [];
    for (const p of list) {
      let info: { identity?: string; signature_key?: string };
      try {
        info = await this.d.core('key_package_info', { key_package: p.package }) as typeof info;
      } catch {
        continue; // not a valid key package: the core would refuse it anyway
      }
      const who = info.identity ? parseIdentity(info.identity) : null;
      if (!who || who.username !== p.username || !info.signature_key) continue; // someone else's package
      const r = await this.d.devices(p.username, [info.signature_key]).catch(() => 'unknown' as const);
      if (r === 'logged' || r === 'unknown') out.push(p);
      else if (r === 'unlogged') this.warnDevice(gid, p.username, info.identity!, 'not added');
    }
    return out;
  }

  private warnDevice(gid: string, username: string, identity: string, what: 'not added' | 'added') {
    const k = `${gid}|${identity}`;
    if (this.warnedDevices.has(k)) return;
    this.warnedDevices.add(k);
    const who = username === this.me.username ? 'one of your own devices' : `a device of @${username}`;
    this.d.sink.event(gid, what === 'not added'
      ? `SKY didn’t add ${who}: its key isn’t in SKY’s public key log.`
      : `Warning: ${who} in this group has a key that isn’t in SKY’s public key log. Someone may be listening in. If you can’t check with them, leave the group.`);
  }

  /**
   * Devices that are already in the group (someone else added them, or they were there
   * when I joined): checked in the background, warned about if unlogged. A device that
   * just registered may be pending; it's checked again after the grace period.
   */
  private checkMembers(gid: string, keys: unknown, attempt = 0) {
    if (!this.d.devices || !Array.isArray(keys)) return;
    const byUser = new Map<string, { identity: string; key: string }[]>();
    for (const k of keys as { identity?: unknown; signature_key?: unknown }[]) {
      if (typeof k?.identity !== 'string' || typeof k.signature_key !== 'string') continue;
      const who = parseIdentity(k.identity);
      if (!who || k.identity === identityOf(this.me.username, this.me.deviceId)) continue;
      byUser.set(who.username, [...(byUser.get(who.username) ?? []), { identity: k.identity, key: k.signature_key }]);
    }
    const retry: { identity: string; signature_key: string }[] = [];
    void (async () => {
      for (const [username, list] of byUser) {
        const r = await this.d.devices!(username, list.map((x) => x.key)).catch(() => 'unknown' as const);
        if (r === 'pending') retry.push(...list.map((x) => ({ identity: x.identity, signature_key: x.key })));
        if (r !== 'unlogged') continue;
        // Find which device(s): ask one at a time (the set is cached for a minute).
        for (const x of list) {
          if ((await this.d.devices!(username, [x.key]).catch(() => 'unknown')) === 'unlogged') this.warnDevice(gid, username, x.identity, 'added');
        }
      }
      if (retry.length && attempt < 3) setTimeout(() => this.checkMembers(gid, retry, attempt + 1), DEVICE_RECHECK_MS);
    })();
  }

  /** Post one commit; confirm it if the server took it, discard it if not. */
  private async commit(gid: string, epoch: number, make: () => Promise<Record<string, unknown>>, extra: { adds?: string[]; removes?: string[] }): Promise<boolean> {
    const r = await make();
    await this.persist();
    try {
      await this.d.api('POST', `/v1/groups/${gid}/commit`, {
        epoch, commit: r.commit, ...(r.welcome ? { welcome: r.welcome } : {}), ...extra,
      });
    } catch (e) {
      await this.d.core('discard', { group_id: gidB64(gid) });
      await this.persist();
      const f = this.d.failure(e);
      if (f && f.status >= 400 && f.status < 500) return false; // someone else's commit won, or refused
      throw e;
    }
    await this.d.core('confirm', { group_id: gidB64(gid) });
    await this.persist();
    return true;
  }

  /** Everything queued for this device, processed in order, saved, then acknowledged. */
  private async drain() {
    for (let round = 0; round < 10; round++) {
      const r = await this.d.api<{ messages: Queued[] }>('GET', '/v1/groups/inbox');
      if (!r.messages.length) return;
      for (const m of r.messages) await this.processOne(m);
      await this.persist();
      await this.d.api('POST', '/v1/groups/ack', { ids: r.messages.map((m) => m.id) });
      if (r.messages.length < 500) return;
    }
  }

  private async processOne(m: Queued) {
    const gid = m.group;
    try {
      if (m.kind === 'welcome') {
        const r = await this.d.core('join', { welcome: m.body });
        if (r.group_id !== gidB64(gid)) {
          // A welcome into a different group than the server says: don't keep it.
          await this.d.core('forget', { group_id: r.group_id as string }).catch(() => {});
          return;
        }
        this.d.sink.upsert(gid, null);
        this.d.sink.event(gid, 'You joined. Messages sent before you joined can’t be read on this phone.');
        this.noteAdds(gid, r.members as string[]);
        this.checkMembers(gid, r.member_keys);
        return;
      }
      const r = await this.d.core('process', { message: m.body });
      if (r.kind === 'commit') return this.onCommit(gid, r);
      if (r.kind !== 'app') return;
      const who = parseIdentity(r.sender);
      if (!who) return;
      const w = decodeWire(fromB64url(r.plaintext as string));
      if (!w || !GROUP_KINDS.has(w.t)) return;
      const from = who.username === this.me.username ? 'me' : who.username;
      if (w.t === 'gstate') return await this.applyState(gid, who.username, w);
      if (w.t === 'gmeta' || w.t === 'timer') {
        if (from !== 'me' && !(this.state(gid).admins ? this.adminHere(gid, who.username) : (await this.roleOf(gid, who.username)) === 'admin')) return;
        if (w.t === 'gmeta') return this.d.sink.meta(gid, { name: w.name, ...(w.desc ? { desc: w.desc } : {}) }, from);
      }
      this.d.sink.message(gid, from, w, m.sent_at, m.expires_at);
    } catch (e) {
      // Our own echoes, old epochs, garbage, groups we've left: dropped. Network
      // problems stop the drain (nothing is acknowledged) and it runs again later.
      if (e instanceof MlsError) return;
      throw e;
    }
  }

  private onCommit(gid: string, r: Record<string, unknown>) {
    if (r.self_removed) {
      this.d.sink.event(gid, 'You were removed from this group.');
      return;
    }
    const names = (list: unknown) => [...new Set(((list as string[]) ?? []).map(parseIdentity).filter((x) => x !== null).map((x) => x.username))];
    const added = names(r.added);
    const removed = names(r.removed);
    const stillThere = new Set(names(r.members));
    for (const u of added) this.d.sink.event(gid, u === this.me.username ? 'Your new device joined this group.' : `@${u} joined.`);
    for (const u of removed) if (!stillThere.has(u)) this.d.sink.event(gid, `@${u} left or was removed. They can’t read new messages.`);
    const left = this.leftTree.get(gid) ?? new Map<string, number>();
    for (const u of removed) if (!stillThere.has(u)) left.set(u, Number(r.epoch) || 0);
    if (left.size) this.leftTree.set(gid, left);
    this.noteAdds(gid, r.added as string[]);
    this.checkMembers(gid, r.added_keys);
  }

  private noteAdds(gid: string, ids: string[] | undefined) {
    const set = this.toVerify.get(gid) ?? new Set<string>();
    for (const id of ids ?? []) {
      const p = parseIdentity(id);
      if (p && p.username !== this.me.username) set.add(p.username);
    }
    if (set.size) this.toVerify.set(gid, set);
  }

  private async roleOf(gid: string, username: string): Promise<Role | undefined> {
    if (!this.roles.get(gid)?.has(username)) {
      try {
        const r = await this.d.api<Roster>('GET', `/v1/groups/${gid}`);
        this.roles.set(gid, new Map(r.members.map((m) => [m.username, m.role])));
      } catch {
        return undefined;
      }
    }
    return this.roles.get(gid)?.get(username);
  }

  // ---------------------------------------------------------------- sending

  /** Send a chat item to the group. Status goes to the sink. */
  send(gid: string, w: Wire, trackId?: string): Promise<void> {
    return this.serial(async () => {
      try {
        await this.sendNow(gid, w);
        if (trackId) this.d.sink.status(gid, [trackId], 'sent');
      } catch {
        if (trackId) this.d.sink.status(gid, [trackId], 'failed');
      }
    });
  }

  private async sendNow(gid: string, w: Wire) {
    const post = async () => {
      const r = await this.d.core('encrypt', { group_id: gidB64(gid), plaintext: b64url(encodeWire(w)) });
      await this.persist();
      await this.d.api('POST', `/v1/groups/${gid}/messages`, { body: r.message });
    };
    try {
      await post();
    } catch (e) {
      if (this.d.failure(e)?.code !== 'stale_epoch') throw e;
      await this.drain(); // catch up on the commit that moved the epoch, then once more
      await post();
    }
  }

  // ---------------------------------------------------------------- membership

  /** A new group: me as admin, then invites to the people picked. */
  create(meta: Preview, opts: { timerS: number | null; approval: boolean }, invite: string[]): Promise<string> {
    return this.serial(async () => {
      const gid = newGroupId();
      await this.d.core('create', { group_id: gidB64(gid) });
      await this.persist();
      try {
        await this.d.api('POST', '/v1/groups', { id: gid, timer_s: opts.timerS, approval: opts.approval });
      } catch (e) {
        await this.d.core('forget', { group_id: gidB64(gid) }).catch(() => {});
        await this.persist();
        throw e;
      }
      this.d.sink.meta(gid, meta, 'me');
      const r = await this.d.api<Roster>('GET', `/v1/groups/${gid}`);
      this.d.sink.upsert(gid, r);
      this.roles.set(gid, new Map([[this.me.username, 'admin']]));
      this.state(gid).admins = [this.me.username];
      await this.saveNotes();
      if (invite.length) {
        await this.authorize(gid, invite);
        await this.d.api('POST', `/v1/groups/${gid}/invites`, { usernames: invite });
      }
      await this.reconcile(r); // my own other devices
      return gid;
    });
  }

  /** The name and description, end to end, from an admin. */
  setMeta(gid: string, meta: Preview): Promise<void> {
    return this.serial(async () => {
      await this.sendNow(gid, { v: 1, t: 'gmeta', name: meta.name, ...(meta.desc ? { desc: meta.desc } : {}) });
      this.d.sink.meta(gid, meta, 'me');
    });
  }

  /** Signs my approval first, so admins' phones can add them once they accept. */
  invite(gid: string, usernames: string[]) {
    return this.serial(async () => {
      await this.authorize(gid, usernames);
      await this.d.api('POST', `/v1/groups/${gid}/invites`, { usernames });
    });
  }

  async acceptInvite(id: string) {
    await this.d.api('POST', `/v1/group-invites/${id}/accept`);
    await this.sync();
  }

  async declineInvite(id: string) {
    await this.d.api('DELETE', `/v1/group-invites/${id}`);
    await this.sync();
  }

  /**
   * Admin: approve, on this phone, someone already on the member list (ADR-031): for
   * someone added before approvals existed, or whose approval ran out. Then adds them.
   */
  async approveMember(gid: string, username: string) {
    await this.serial(() => this.authorize(gid, [username]));
    this.warnedUnapproved.delete(`${gid}|${username}`);
    await this.syncGroup(gid);
  }

  /** Admin: take someone out. Their access ends at once; then the keys move on. */
  async remove(gid: string, username: string) {
    await this.d.api('DELETE', `/v1/groups/${gid}/members/${encodeURIComponent(username)}`);
    await this.syncGroup(gid);
  }

  /** The group's phones hear it from me (inside MLS) before the server changes its list. */
  async setRole(gid: string, username: string, role: Role) {
    await this.serial(async () => {
      const st = this.state(gid);
      const before = st.admins;
      if (before) {
        st.admins = role === 'admin' ? [...new Set([...before, username])] : before.filter((u) => u !== username);
        await this.shareState(gid);
      }
      try {
        await this.d.api('PUT', `/v1/groups/${gid}/members/${encodeURIComponent(username)}`, { role });
      } catch (e) {
        if (before && before.includes(this.me.username)) {
          st.admins = before;
          await this.shareState(gid).catch(() => {});
        }
        throw e;
      }
    });
    await this.syncGroup(gid);
  }

  async settings(gid: string, patch: { approval?: boolean; timerS?: number | null }) {
    await this.d.api('PATCH', `/v1/groups/${gid}`, {
      ...(patch.approval !== undefined ? { approval: patch.approval } : {}),
      ...(patch.timerS !== undefined ? { timer_s: patch.timerS } : {}),
    });
    if (patch.timerS !== undefined) await this.send(gid, { v: 1, t: 'timer', ttlMs: (patch.timerS ?? 7 * 86_400) * 1000 });
    await this.syncGroup(gid);
  }

  leave(gid: string, block = false): Promise<void> {
    return this.serial(async () => {
      await this.d.api('POST', `/v1/groups/${gid}/${block ? 'block' : 'leave'}`);
      await this.forget(gid, 'left');
    });
  }

  report(gid: string, reason: string, evidence?: string) {
    return this.d.api('POST', '/v1/reports', { kind: 'group', target: gid, reason, ...(evidence ? { evidence } : {}) });
  }

  approve(gid: string, username: string, yes: boolean) {
    const path = `/v1/groups/${gid}/requests/${encodeURIComponent(username)}`;
    const act = yes
      ? this.serial(() => this.authorize(gid, [username])).then(() => this.d.api('POST', `${path}/approve`))
      : this.d.api('DELETE', path);
    return act.then(() => this.syncGroup(gid));
  }

  // ---------------------------------------------------------------- links

  /** An invite link (also shown as a QR). Its preview key never reaches the server. */
  async createLink(gid: string, ttlS: number, maxUses?: number): Promise<{ id: string; link: string; expiresAt: number }> {
    const meta = this.d.sink.currentMeta(gid) ?? { name: 'SKY group' };
    const { sealed, key } = sealPreview(meta);
    // The link's own signing key, signed by this admin device (ADR-031).
    const m = await this.d.core('members', { group_id: gidB64(gid) });
    const body = { g: gid, by: identityOf(this.me.username, this.me.deviceId), e: Number(m.epoch), pub: linkKeys(key).pub, exp: this.now() + ttlS * 1000, max: maxUses ?? 0 };
    const signed = await this.d.core('sign_auth', { payload: linkPayload(body) });
    const auth = JSON.stringify({ v: 1, k: 'link', ...body, sig: signed.signature });
    const r = await this.d.api<{ id: string; token: string; expires_at: number }>('POST', `/v1/groups/${gid}/links`, {
      ttl_s: ttlS, ...(maxUses ? { max_uses: maxUses } : {}), preview: sealed, auth,
    });
    return { id: r.id, link: makeJoinLink(r.token, key), expiresAt: r.expires_at };
  }

  /** Revoked on the group's phones too (inside MLS), not only on the server. */
  async revokeLink(gid: string, linkId: string) {
    const r = await this.d.api<Roster>('GET', `/v1/groups/${gid}`);
    const link = parseLinkApproval(r.links?.find((l) => l.id === linkId)?.auth);
    if (link) {
      await this.serial(async () => {
        const st = this.state(gid);
        st.revoked = [...new Set([...st.revoked, link.pub])].slice(-64);
        await this.saveNotes();
        await this.shareState(gid);
      });
    }
    await this.d.api('DELETE', `/v1/groups/${gid}/links/${linkId}`);
  }

  async resolveLink(raw: string): Promise<{ from: string; members: number; approval: boolean; alreadyMember: boolean; preview: Preview | null }> {
    const l = parseJoinLink(raw);
    if (!l) throw new Error('not_a_link');
    const r = await this.d.api<{ from: string; members: number; approval: boolean; already_member: boolean; preview: string | null; auth?: string | null }>('POST', '/v1/group-links/resolve', { token: l.token });
    this.linkApprovals.set(l.token, r.auth ?? null);
    return { from: r.from, members: r.members, approval: r.approval, alreadyMember: r.already_member, preview: r.preview ? openPreview(r.preview, l.key) : null };
  }

  /** Join by link. With admin approval on, it's a request until an admin says yes. */
  async joinLink(raw: string, preview: Preview | null): Promise<{ status: 'joined' | 'requested'; group?: string }> {
    const l = parseJoinLink(raw);
    if (!l) throw new Error('not_a_link');
    // Proof that I hold this link, for admins' phones (ADR-031). An old link, or one
    // whose signed key doesn't match the link, gets none: then an admin has to invite.
    let link: LinkApproval | null = parseLinkApproval(this.linkApprovals.get(l.token));
    if (!this.linkApprovals.has(l.token)) {
      await this.resolveLink(raw).catch(() => null);
      link = parseLinkApproval(this.linkApprovals.get(l.token));
    }
    const proof = link ? proveJoin(l.key, link, this.me.username, this.now()) : null;
    const r = await this.d.api<{ status: 'joined' | 'requested'; group?: string }>('POST', '/v1/group-links/join', {
      token: l.token, ...(proof ? { proof: JSON.stringify(proof) } : {}),
    });
    if (r.status === 'joined' && r.group) {
      if (preview) this.d.sink.meta(r.group, preview, 'link');
      await this.sync();
    }
    return r;
  }
}
