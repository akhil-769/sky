/**
 * Signal protocol state on this device, in the encrypted database: sessions, my
 * prekeys (private records), and the identity keys I've seen for each person.
 * The identity key PAIR itself lives in the OS keystore, not here.
 */
import { strFromU8, strToU8 } from '@/features/messaging/utf8';
import type { SqlDb } from '@/storage/sql';
import type { Bytes } from './core';

export type KeyKind = 'ec' | 'kyber' | 'signed' | 'kyber_last';
export type PeerIdentity = { identityKey: Bytes; verified: boolean; needsApproval: boolean; changedAt: number | null };

const eq = (a: Bytes, b: Bytes) => a.length === b.length && a.every((x, i) => x === b[i]);

export class SignalStore {
  constructor(readonly db: SqlDb) {}

  async getKv(k: string): Promise<Bytes | null> {
    return (await this.db.first<{ v: Bytes }>('SELECT v FROM kv WHERE k = ?', [k]))?.v ?? null;
  }
  async setKv(k: string, v: Bytes): Promise<void> {
    await this.db.run('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [k, v]);
  }

  async session(name: string, deviceId: number): Promise<Bytes | null> {
    return (await this.db.first<{ record: Bytes }>('SELECT record FROM signal_sessions WHERE name = ? AND device_id = ?', [name, deviceId]))?.record ?? null;
  }
  async sessionDevices(name: string): Promise<number[]> {
    return (await this.db.all<{ device_id: number }>('SELECT device_id FROM signal_sessions WHERE name = ? ORDER BY device_id', [name])).map((r) => r.device_id);
  }
  async saveSession(name: string, deviceId: number, record: Bytes): Promise<void> {
    await this.db.run(
      `INSERT INTO signal_sessions (name, device_id, record, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (name, device_id) DO UPDATE SET record = excluded.record, updated_at = excluded.updated_at`,
      [name, deviceId, record, Date.now()]);
  }
  async dropSessions(name: string, keepDevices?: number[]): Promise<void> {
    if (!keepDevices) { await this.db.run('DELETE FROM signal_sessions WHERE name = ?', [name]); return; }
    for (const d of await this.sessionDevices(name)) {
      if (!keepDevices.includes(d)) await this.db.run('DELETE FROM signal_sessions WHERE name = ? AND device_id = ?', [name, d]);
    }
  }

  async saveLocalKey(kind: KeyKind, id: number, record: Bytes): Promise<void> {
    await this.noteKeyId(kind, id);
    await this.db.run('INSERT OR REPLACE INTO signal_local_keys (kind, id, record, created_at) VALUES (?, ?, ?, ?)', [kind, id, record, Date.now()]);
  }
  async localKey(kind: KeyKind, id: number): Promise<Bytes | null> {
    return (await this.db.first<{ record: Bytes }>('SELECT record FROM signal_local_keys WHERE kind = ? AND id = ?', [kind, id]))?.record ?? null;
  }
  async localKeys(kind: KeyKind): Promise<Bytes[]> {
    return (await this.db.all<{ record: Bytes }>('SELECT record FROM signal_local_keys WHERE kind = ? ORDER BY id', [kind])).map((r) => r.record);
  }
  /**
   * Highest id used so far. Kyber one-time and last-resort keys share ONE id space
   * in libsignal, so they are counted together.
   */
  async maxLocalKeyId(kind: KeyKind): Promise<number> {
    const kinds = kind === 'kyber' || kind === 'kyber_last' ? ['kyber', 'kyber_last'] : [kind];
    const r = await this.db.first<{ m: number | null }>(
      `SELECT max(id) AS m FROM signal_local_keys WHERE kind IN (${kinds.map(() => '?').join(', ')})`, kinds);
    const ever = Number(strFromU8((await this.getKv(`maxid:${kinds.join('+')}`)) ?? strToU8('0')));
    return Math.max(r?.m ?? 0, ever);
  }
  /** Remember the highest id ever issued, so a deleted key's id is never reused. */
  async noteKeyId(kind: KeyKind, id: number): Promise<void> {
    const kinds = kind === 'kyber' || kind === 'kyber_last' ? ['kyber', 'kyber_last'] : [kind];
    if (id > (await this.maxLocalKeyId(kind))) await this.setKv(`maxid:${kinds.join('+')}`, strToU8(String(id)));
  }
  async deleteLocalKey(kind: KeyKind, id: number): Promise<void> {
    await this.db.run('DELETE FROM signal_local_keys WHERE kind = ? AND id = ?', [kind, id]);
  }
  /** Keep the newest `keep` signed prekeys (older ones may still be needed for in-flight first messages). */
  async pruneSigned(keep: number): Promise<void> {
    await this.db.run(`DELETE FROM signal_local_keys WHERE kind = 'signed' AND id NOT IN
      (SELECT id FROM signal_local_keys WHERE kind = 'signed' ORDER BY id DESC LIMIT ?)`, [keep]);
  }

  async peer(name: string): Promise<PeerIdentity | null> {
    const r = await this.db.first<{ identity_key: Bytes; verified: number; needs_approval: number; changed_at: number | null }>(
      'SELECT identity_key, verified, needs_approval, changed_at FROM peer_identities WHERE name = ?', [name]);
    return r ? { identityKey: r.identity_key, verified: !!r.verified, needsApproval: !!r.needs_approval, changedAt: r.changed_at } : null;
  }

  /**
   * Record the identity key seen for `name`. Returns what happened:
   * - 'new': first time (trust on first use)
   * - 'same': unchanged
   * - 'changed': a different key (new phone, restore, or an attack). If they were
   *   verified, sending is blocked until the person looks and approves.
   */
  async observeIdentity(name: string, key: Bytes): Promise<'new' | 'same' | 'changed'> {
    const prev = await this.peer(name);
    const now = Date.now();
    if (!prev) {
      await this.db.run('INSERT INTO peer_identities (name, identity_key, first_seen) VALUES (?, ?, ?)', [name, key, now]);
      return 'new';
    }
    if (eq(prev.identityKey, key)) return 'same';
    await this.db.run('UPDATE peer_identities SET identity_key = ?, verified = 0, needs_approval = ?, changed_at = ? WHERE name = ?',
      [key, prev.verified ? 1 : 0, now, name]);
    return 'changed';
  }
  async setVerified(name: string, verified: boolean): Promise<void> {
    await this.db.run('UPDATE peer_identities SET verified = ?, needs_approval = 0 WHERE name = ?', [verified ? 1 : 0, name]);
  }
  async approve(name: string): Promise<void> {
    await this.db.run('UPDATE peer_identities SET needs_approval = 0 WHERE name = ?', [name]);
  }
  async forgetPeer(name: string): Promise<void> {
    await this.db.run('DELETE FROM signal_sessions WHERE name = ?', [name]);
    await this.db.run('DELETE FROM peer_identities WHERE name = ?', [name]);
  }
}
