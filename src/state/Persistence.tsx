/**
 * Loads the saved state from the encrypted database once signed in, then saves
 * changes (debounced, and at once when SKY leaves the foreground). Native only:
 * the web preview has no keystore, so it keeps everything in memory.
 * Expired messages leave the database on the next save (secure_delete is on).
 */
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useSession } from '@/features/identity/session';
import { strFromU8, strToU8 } from '@/features/messaging/utf8';
import { encryptedDbAvailable, openEncryptedDb } from '@/storage/encryptedDb';
import { parseSnapshot, takeSnapshot } from './persist';
import { useActions, useRawAppState } from './store';

const KEY = 'app_state';
const SAVE_AFTER_MS = 800;

export function Persistence() {
  const { status } = useSession();
  const state = useRawAppState();
  const a = useActions();
  const loaded = useRef(false);
  const latest = useRef(state);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = status === 'signedIn' && encryptedDbAvailable();

  useEffect(() => { latest.current = state; }, [state]);

  const save = useRef(async () => {
    timer.current = null;
    if (!loaded.current) return;
    const db = await openEncryptedDb();
    const json = JSON.stringify(takeSnapshot(latest.current, Date.now()));
    await db.run('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [KEY, strToU8(json)]);
  });

  // Load once per sign-in.
  useEffect(() => {
    if (!active) {
      loaded.current = false;
      if (status === 'signedIn') a.setRestored(); // nowhere to read from (web preview)
      return;
    }
    let live = true;
    (async () => {
      const db = await openEncryptedDb();
      const row = await db.first<{ v: Uint8Array }>('SELECT v FROM kv WHERE k = ?', [KEY]);
      const snap = row ? parseSnapshot(strFromU8(new Uint8Array(row.v))) : null;
      if (!live) return;
      if (snap) a.hydrate(snap);
      loaded.current = true;
    })().catch(() => { /* keep running in memory; the next launch tries again */ })
      .finally(() => { if (live) a.setRestored(); });
    return () => { live = false; };
  }, [active, status, a]);

  // Save after changes settle.
  useEffect(() => {
    if (!active || !loaded.current) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { save.current().catch(() => {}); }, SAVE_AFTER_MS);
  }, [active, state]);

  // And at once when SKY goes to the background.
  useEffect(() => {
    if (!active) return;
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') { if (timer.current) clearTimeout(timer.current); save.current().catch(() => {}); }
    });
    return () => sub.remove();
  }, [active]);

  return null;
}
