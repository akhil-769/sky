/**
 * The small SQL surface SKY's storage code uses. Phones implement it with
 * expo-sqlite + SQLCipher (`encryptedDb.ts`); tests with Node's built-in SQLite.
 * Values are numbers, strings, Uint8Array or null. Always bind parameters; never
 * build SQL from data.
 */
export type SqlValue = number | string | Uint8Array | null;

export interface SqlDb {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  all<T>(sql: string, params?: SqlValue[]): Promise<T[]>;
  first<T>(sql: string, params?: SqlValue[]): Promise<T | null>;
  /** Run `fn` atomically. Calls inside must use the db passed to `fn`. */
  transaction<T>(fn: (db: SqlDb) => Promise<T>): Promise<T>;
}

/** Schema migrations, applied in order and tracked with PRAGMA user_version. */
export const MIGRATIONS: string[] = [
  // 1: Signal protocol state (Phase 4)
  `CREATE TABLE kv (k TEXT PRIMARY KEY, v BLOB NOT NULL);
   CREATE TABLE signal_sessions (
     name TEXT NOT NULL, device_id INTEGER NOT NULL, record BLOB NOT NULL, updated_at INTEGER NOT NULL,
     PRIMARY KEY (name, device_id));
   CREATE TABLE signal_local_keys (
     kind TEXT NOT NULL CHECK (kind IN ('ec', 'kyber', 'signed', 'kyber_last')),
     id INTEGER NOT NULL, record BLOB NOT NULL, created_at INTEGER NOT NULL,
     PRIMARY KEY (kind, id));
   CREATE TABLE peer_identities (
     name TEXT PRIMARY KEY, identity_key BLOB NOT NULL,
     verified INTEGER NOT NULL DEFAULT 0,
     needs_approval INTEGER NOT NULL DEFAULT 0,
     first_seen INTEGER NOT NULL, changed_at INTEGER);`,
];

export async function migrate(db: SqlDb): Promise<void> {
  const row = await db.first<{ user_version: number }>('PRAGMA user_version');
  let v = row?.user_version ?? 0;
  while (v < MIGRATIONS.length) {
    const sql = MIGRATIONS[v]!;
    const next = v + 1;
    await db.transaction(async (t) => {
      await t.exec(sql);
      await t.exec(`PRAGMA user_version = ${next}`); // integer constant, not data
    });
    v = next;
  }
}
