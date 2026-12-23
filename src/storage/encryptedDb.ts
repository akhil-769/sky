/**
 * SKY's on-device database: SQLite encrypted with SQLCipher (AES-256), key held in
 * the OS keystore (this device only, never backed up). Opened once per app run.
 *
 * Refuses to run unencrypted: if SQLCipher isn't active (e.g. a build without the
 * plugin) it throws rather than writing plaintext to disk.
 * The web preview has no keystore and gets no database: it keeps state in memory.
 */
import { Platform } from 'react-native';
import * as SQLite from 'expo-sqlite';
import { excludeFromBackup } from '@/features/device/integrity';
import { secureRandomBytes } from '@/lib/random';
import { KEYS, getSecure, setSecure } from './secure';
import { migrate, type SqlDb, type SqlValue } from './sql';

const NAME = 'sky.db';
let opened: Promise<SqlDb> | null = null;

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function wrap(db: SQLite.SQLiteDatabase): SqlDb {
  const self: SqlDb = {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => ({ changes: (await db.runAsync(sql, params as SQLite.SQLiteBindValue[])).changes }),
    all: (sql, params = []) => db.getAllAsync(sql, params as SQLite.SQLiteBindValue[]),
    first: (sql, params = []) => db.getFirstAsync(sql, params as SQLite.SQLiteBindValue[]),
    async transaction(fn) {
      let out: Awaited<ReturnType<typeof fn>> | undefined;
      await db.withExclusiveTransactionAsync(async (txn) => { out = await fn(wrap(txn)); });
      return out as Awaited<ReturnType<typeof fn>>;
    },
  };
  return self;
}

export function encryptedDbAvailable(): boolean {
  return Platform.OS === 'ios' || Platform.OS === 'android';
}

export function openEncryptedDb(): Promise<SqlDb> {
  if (!encryptedDbAvailable()) return Promise.reject(new Error('no encrypted database on this platform'));
  opened ??= (async () => {
    let key = await getSecure(KEYS.dbKey);
    if (!key) {
      key = hex(secureRandomBytes(32));
      await setSecure(KEYS.dbKey, key);
    }
    const db = await SQLite.openDatabaseAsync(NAME);
    // Raw 256-bit key (no passphrase KDF needed): must be the first statement.
    await db.execAsync(`PRAGMA key = "x'${key}'"`);
    const cipher = await db.getFirstAsync<{ cipher_version?: string }>('PRAGMA cipher_version');
    if (!cipher?.cipher_version) {
      await db.closeAsync();
      throw new Error('SQLCipher is not active; refusing to store data unencrypted');
    }
    await db.execAsync('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
    // iOS: keep the (encrypted) database out of iCloud and Finder backups. Its key is
    // `ThisDeviceOnly`, so a backup copy couldn't be opened, but it stays off Apple's
    // servers too. Android: allowBackup=false already covers it.
    if (Platform.OS === 'ios' && typeof SQLite.defaultDatabaseDirectory === 'string') {
      void excludeFromBackup(SQLite.defaultDatabaseDirectory);
    }
    const wrapped = wrap(db);
    await migrate(wrapped);
    return wrapped;
  })();
  opened.catch(() => { opened = null; });
  return opened;
}

/** Sign-out / restore elsewhere: close and delete the database file and its key. */
export async function destroyEncryptedDb(): Promise<void> {
  if (!encryptedDbAvailable()) return;
  opened = null;
  try { await SQLite.deleteDatabaseAsync(NAME); } catch { /* not created yet */ }
}

export type { SqlDb, SqlValue };
