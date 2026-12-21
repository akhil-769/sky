/** SqlDb on Node's built-in SQLite (unencrypted, in memory): tests only. */
import type { SqlDb, SqlValue } from '@/storage/sql';

type Sync = { exec(s: string): void; prepare(s: string): { run(...p: SqlValue[]): { changes: number | bigint }; all(...p: SqlValue[]): unknown[]; get(...p: SqlValue[]): unknown } };

export function memorySql(): SqlDb {
  // Required lazily so only tests that need it load the (experimental) module.
  const { DatabaseSync } = jest.requireActual('node:sqlite') as { DatabaseSync: new (p: string) => Sync };
  const db = new DatabaseSync(':memory:');
  const fix = (rows: unknown[]) => rows.map((r) => Object.fromEntries(Object.entries(r as object).map(([k, v]) => [k, v instanceof Uint8Array ? new Uint8Array(v) : v])));
  let depth = 0;
  const self: SqlDb = {
    exec: async (sql) => { db.exec(sql); },
    run: async (sql, p = []) => ({ changes: Number(db.prepare(sql).run(...p).changes) }),
    all: async <T,>(sql: string, p: SqlValue[] = []) => fix(db.prepare(sql).all(...p)) as T[],
    first: async <T,>(sql: string, p: SqlValue[] = []) => (fix([db.prepare(sql).get(...p)].filter(Boolean))[0] ?? null) as T | null,
    async transaction(fn) {
      const sp = `sp${depth++}`;
      db.exec(`SAVEPOINT ${sp}`);
      try { const out = await fn(self); db.exec(`RELEASE ${sp}`); return out; }
      catch (e) { db.exec(`ROLLBACK TO ${sp}`); db.exec(`RELEASE ${sp}`); throw e; }
      finally { depth--; }
    },
  };
  return self;
}
