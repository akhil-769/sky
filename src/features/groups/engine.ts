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
 * - Everything a member sends is validated (decodeWire) and only chat kinds are
 *   accepted. Name changes and timers only count from admins. Editing and deleting are
 *   limited to the sender's own messages by the store.
 */
import { b64url, fromB64url } from '@/lib/b64';
import { secureRandomBytes } from '@/lib/random';
import { decodeWire, encodeWire, type Wire } from '@/features/messaging/protocol';
import { identityOf, makeJoinLink, openPreview, parseIdentity, parseJoinLink, sealPreview, type Preview } from './links';
import { MlsError, type MlsCall } from './mlsCore';

export type Role = 'admin' | 'member';

export type Roster = {
  id: string;
  role: Role;
  epoch: number;
  timer_s: number | null;
  approval: boolean;
  members: { username: string; role: Role; joined_at: number; devices: { id: string; in_group: boolean; has_key_packages: boolean }[] }[];
  stale: { device: string; username: string }[];
  requests?: { username: string; at: number }[];
  invites?: string[];
  links?: { id: string; expires_at: number; uses: number; max_uses: number | null }[];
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
};

/** Chat kinds a member may send inside a group. */
const GROUP_KINDS = new Set<Wire['t']>(['msg', 'react', 'vote', 'edit', 'delete', 'timer', 'gmeta']);
const KEY_PACKAGES_LOW = 10;
const KEY_PACKAGES_BATCH = 25;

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
  private ready = false;

  constructor(private d: Deps) {}

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  private get me() {
    return this.d.me;
  }

  private async persist() {
    const r = await this.d.core('save');
    await this.d.kv.set(fromB64url(r.state as string));
  }

  /** Load the saved state, make this device's MLS identity once, keep key packages topped up. */
  start(): Promise<void> {
    return this.serial(async () => {
      const saved = await this.d.kv.get();
      const id = identityOf(this.me.username, this.me.deviceId);
      try {
        await this.d.core('load', saved ? { state: b64url(saved) } : {});
      } catch {
        await this.d.core('load', {}); // unreadable state: start over (groups re-add this device)
      }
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
    await this.d.api('PUT', '/v1/mls/key-packages', {
      packages: pk.slice(0, count),
      ...(c.last_resort ? {} : { last_resort: pk[count] }),
    });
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
    this.d.sink.gone(gid, why);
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
    if (epoch === null || epoch !== r.epoch) return; // not added yet, or still catching up
    // Nothing of ours is in flight here (one operation at a time): a pending commit
    // left by a crash is stale, so drop it before making a new one.
    await this.d.core('discard', { group_id: gidB64(gid) }).catch(() => {});
    if (r.stale.length) {
      const ok = await this.commit(gid, r.epoch, () => this.d.core('remove', {
        group_id: gidB64(gid), identities: r.stale.map((s) => identityOf(s.username, s.device)),
      }), { removes: r.stale.map((s) => s.device) });
      if (!ok) return;
      r = { ...r, epoch: r.epoch + 1, stale: [] };
    }
    const admin = r.role === 'admin';
    const want = r.members
      .filter((m) => admin || m.username === this.me.username)
      .flatMap((m) => m.devices.filter((d) => !d.in_group && d.has_key_packages && d.id !== this.me.deviceId).map((d) => d.id));
    if (!want.length) return;
    const claimed = await this.d.api<{ packages: { device: string; username: string; package: string }[] }>('POST', `/v1/groups/${gid}/key-packages`, { devices: want });
    if (!claimed.packages.length) return;
    const added = await this.commit(gid, r.epoch, () => this.d.core('add', {
      group_id: gidB64(gid), key_packages: claimed.packages.map((p) => p.package),
    }), { adds: claimed.packages.map((p) => p.device) });
    // New members learn the group's name from an admin, inside MLS.
    const meta = this.d.sink.currentMeta(gid);
    if (added && admin && meta) await this.sendNow(gid, { v: 1, t: 'gmeta', name: meta.name, ...(meta.desc ? { desc: meta.desc } : {}) });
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
      if (w.t === 'gmeta' || w.t === 'timer') {
        if (from !== 'me' && (await this.roleOf(gid, who.username)) !== 'admin') return;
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
    this.noteAdds(gid, r.added as string[]);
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
      if (invite.length) await this.d.api('POST', `/v1/groups/${gid}/invites`, { usernames: invite });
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

  invite(gid: string, usernames: string[]) {
    return this.d.api('POST', `/v1/groups/${gid}/invites`, { usernames });
  }

  async acceptInvite(id: string) {
    await this.d.api('POST', `/v1/group-invites/${id}/accept`);
    await this.sync();
  }

  async declineInvite(id: string) {
    await this.d.api('DELETE', `/v1/group-invites/${id}`);
    await this.sync();
  }

  /** Admin: take someone out. Their access ends at once; then the keys move on. */
  async remove(gid: string, username: string) {
    await this.d.api('DELETE', `/v1/groups/${gid}/members/${encodeURIComponent(username)}`);
    await this.syncGroup(gid);
  }

  async setRole(gid: string, username: string, role: Role) {
    await this.d.api('PUT', `/v1/groups/${gid}/members/${encodeURIComponent(username)}`, { role });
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
    return (yes ? this.d.api('POST', `${path}/approve`) : this.d.api('DELETE', path)).then(() => this.syncGroup(gid));
  }

  // ---------------------------------------------------------------- links

  /** An invite link (also shown as a QR). Its preview key never reaches the server. */
  async createLink(gid: string, ttlS: number, maxUses?: number): Promise<{ id: string; link: string; expiresAt: number }> {
    const meta = this.d.sink.currentMeta(gid) ?? { name: 'SKY group' };
    const { sealed, key } = sealPreview(meta);
    const r = await this.d.api<{ id: string; token: string; expires_at: number }>('POST', `/v1/groups/${gid}/links`, {
      ttl_s: ttlS, ...(maxUses ? { max_uses: maxUses } : {}), preview: sealed,
    });
    return { id: r.id, link: makeJoinLink(r.token, key), expiresAt: r.expires_at };
  }

  revokeLink(gid: string, linkId: string) {
    return this.d.api('DELETE', `/v1/groups/${gid}/links/${linkId}`);
  }

  async resolveLink(raw: string): Promise<{ from: string; members: number; approval: boolean; alreadyMember: boolean; preview: Preview | null }> {
    const l = parseJoinLink(raw);
    if (!l) throw new Error('not_a_link');
    const r = await this.d.api<{ from: string; members: number; approval: boolean; already_member: boolean; preview: string | null }>('POST', '/v1/group-links/resolve', { token: l.token });
    return { from: r.from, members: r.members, approval: r.approval, alreadyMember: r.already_member, preview: r.preview ? openPreview(r.preview, l.key) : null };
  }

  /** Join by link. With admin approval on, it's a request until an admin says yes. */
  async joinLink(raw: string, preview: Preview | null): Promise<{ status: 'joined' | 'requested'; group?: string }> {
    const l = parseJoinLink(raw);
    if (!l) throw new Error('not_a_link');
    const r = await this.d.api<{ status: 'joined' | 'requested'; group?: string }>('POST', '/v1/group-links/join', { token: l.token });
    if (r.status === 'joined' && r.group) {
      if (preview) this.d.sink.meta(r.group, preview, 'link');
      await this.sync();
    }
    return r;
  }
}
