/**
 * Chat lock, Vault, decoy PIN and app lock, wired to the app.
 *
 * - Setting a PIN creates the real space; a decoy PIN adds a separate decoy space.
 * - Unlocking (PIN or biometrics) opens a space: its sealed segments are opened and
 *   its locked chats and Vault come into memory. Locking seals them again and
 *   drops them from memory. While open, changes are re-sealed as they happen.
 * - Locking a chat seals it straight away (no PIN needed: only the public key).
 * - Messages for a locked chat that arrive while it's sealed are sealed too
 *   ("stash"), and replayed when it's opened.
 * - Auto-lock when SKY has been in the background for the chosen time.
 * - Wrong PINs: escalating waits; optionally wipe this phone after N (off by default).
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { b64url, fromB64url } from '@/lib/b64';
import nacl from 'tweetnacl';
import { useActions, useRawAppState } from '@/state/store';
import { useSession } from '@/features/identity/session';
import { KEYS, biometricsAvailable, deleteBioSecret, deleteSecure, getBioSecret, getSecure, setBioSecret, setSecure } from '@/storage/secure';
import { HOUR } from '@/lib/time';

import {
  NO_ATTEMPTS, addDecoy, createLock, openLock, parseLockRecord, publicKeyOf, recordFailure, removeDecoy, rewrapReal, waitLeft,
  type Attempts, type LockRecord, type Space, type SpaceKeys, type WipeAfter,
} from './lockKeys';
import { EMPTY_SPACE, chatSegments, open as openSealed, openSpace, seal, sealSpace, stashSegment, sweep, type Stashed, type VaultItem } from './sealedSpace';
import { appendSegments, contentOf, deleteVaultBlob, destroySpace, getVaultBlob, putVaultBlob, readSegments, writeSegments } from './spaceStore';

/** Starter notes for a new decoy Vault: ordinary content naming no one, so it never looks freshly made. */
const decoyNotes = (now: number): VaultItem[] => [
  { id: 'n1', kind: 'note', title: 'groceries', body: 'oat milk\nrice\nlimes\ncoffee', createdAt: now - 48 * HOUR },
  { id: 'n2', kind: 'note', title: 'to watch', body: 'that documentary everyone mentions\nthe second season', createdAt: now - 5 * HOUR },
];

export type LockSettings = { appLock: boolean; autoLockMs: number; biometric: boolean; wipeAfter: WipeAfter };
export const DEFAULT_LOCK_SETTINGS: LockSettings = { appLock: false, autoLockMs: 60_000, biometric: false, wipeAfter: 0 };
export const AUTO_LOCK_CHOICES = [{ ms: 0, label: 'Immediately' }, { ms: 60_000, label: 'After 1 minute' }, { ms: 300_000, label: 'After 5 minutes' }, { ms: 900_000, label: 'After 15 minutes' }];

export type UnlockResult = { ok: true; space: Space } | { ok: false; waitMs: number; wiped?: boolean };

type Lock = {
  ready: boolean;
  hasPin: boolean;
  hasDecoy: boolean;
  settings: LockSettings;
  biometricsAvailable: boolean;
  /** Wrong-PIN wait still to run, in ms (0 = may try). */
  waitMs: () => number;
  setupPin: (pin: string) => Promise<void>;
  unlock: (pin: string) => Promise<UnlockResult>;
  unlockBiometric: () => Promise<boolean>;
  /** Seal the open space and drop it from memory. */
  close: () => Promise<void>;
  lockChat: (chatId: string) => Promise<'locked' | 'needs_pin'>;
  unlockChat: (chatId: string) => void;
  /** For the messenger: is this chat sealed away right now? */
  isSealed: (chatId: string) => boolean;
  stash: (s: Stashed) => Promise<void>;
  setReplayer: (fn: ((s: Stashed[]) => void) | null) => void;
  changePin: (oldPin: string, newPin: string) => Promise<'ok' | 'wrong' | 'same_as_decoy'>;
  setDecoyPin: (pin: string) => Promise<'ok' | 'same_as_real' | 'needs_real'>;
  removeDecoyPin: () => Promise<void>;
  turnOff: () => Promise<'ok' | 'not_empty'>;
  updateSettings: (p: Partial<LockSettings>) => Promise<void>;
  addVaultFile: (item: Omit<Extract<VaultItem, { kind: 'image' | 'doc' }>, 'blob'>, bytes: Uint8Array) => Promise<void>;
  readVaultFile: (item: Extract<VaultItem, { kind: 'image' | 'doc' }>) => Promise<Uint8Array | null>;
  deleteVaultItem: (id: string) => Promise<void>;
};

const Ctx = createContext<Lock | null>(null);
const RESEAL_AFTER_MS = 600;

export function LockProvider({ children }: { children: React.ReactNode }) {
  const state = useRawAppState();
  const a = useActions();
  const session = useSession();
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);

  const [record, setRecord] = useState<LockRecord | null>(null);
  const [settings, setSettings] = useState<LockSettings>(DEFAULT_LOCK_SETTINGS);
  const [ready, setReady] = useState(false);
  const attempts = useRef<Attempts>(NO_ATTEMPTS);
  const keys = useRef<SpaceKeys | null>(null); // the open space's keys, in memory only while open
  const replayer = useRef<((s: Stashed[]) => void) | null>(null);
  const resealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordRef = useRef(record);
  useEffect(() => { recordRef.current = record; }, [record]);

  // Load what the keystore holds. With app lock on, SKY starts locked.
  useEffect(() => {
    (async () => {
      const r = parseLockRecord(await getSecure(KEYS.lockRecord));
      const st = await getSecure(KEYS.lockSettings).then((x) => (x ? { ...DEFAULT_LOCK_SETTINGS, ...(JSON.parse(x) as Partial<LockSettings>) } : DEFAULT_LOCK_SETTINGS)).catch(() => DEFAULT_LOCK_SETTINGS);
      const at = await getSecure(KEYS.lockAttempts).then((x) => (x ? (JSON.parse(x) as Attempts) : NO_ATTEMPTS)).catch(() => NO_ATTEMPTS);
      attempts.current = typeof at.fails === 'number' && typeof at.until === 'number' ? at : NO_ATTEMPTS;
      setRecord(r);
      setSettings(st);
      if (r && st.appLock) a.setAppLocked(true);
      setReady(true);
    })().catch(() => setReady(true));
  }, [a]);

  const saveRecord = useCallback(async (r: LockRecord | null) => {
    if (r) await setSecure(KEYS.lockRecord, JSON.stringify(r)); else await deleteSecure(KEYS.lockRecord);
    setRecord(r);
  }, []);

  /** Re-seal the open space from what's in memory. */
  const reseal = useCallback(async () => {
    resealTimer.current = null;
    const k = keys.current;
    const s = stateRef.current;
    if (!k || s.lock.open !== k.space) return;
    await writeSegments(k.space, sealSpace(k.publicKey, { ...contentOf(s, k.space), stash: [] }, Date.now()));
  }, []);

  // While a space is open, keep its sealed copy current.
  useEffect(() => {
    if (!keys.current || !state.lock.open) return;
    if (resealTimer.current) clearTimeout(resealTimer.current);
    resealTimer.current = setTimeout(() => { reseal().catch(() => {}); }, RESEAL_AFTER_MS);
  }, [state.chats, state.messages, state.vault, state.lock.open, state.lock.lockedIds, reseal]);

  const close = useCallback(async () => {
    if (resealTimer.current) { clearTimeout(resealTimer.current); resealTimer.current = null; }
    if (keys.current) await reseal().catch(() => {});
    const k = keys.current;
    keys.current = null;
    if (k) k.secretKey.fill(0);
    a.spaceClosed();
  }, [a, reseal]);
  const openWith = useCallback(async (k: SpaceKeys) => {
    if (keys.current && keys.current.space !== k.space) await close();
    const now = Date.now();
    let content = openSpace(k.secretKey, await readSegments(k.space), now);
    // A brand-new decoy Vault starts with ordinary notes, so it never looks freshly empty.
    if (k.space === 'decoy' && !content.vault.length && !content.chats.length) content = { ...content, vault: decoyNotes(now) };
    keys.current = k;
    a.spaceOpened(k.space, content);
    if (content.stash.length) replayer.current?.(content.stash);
    await writeSegments(k.space, sealSpace(k.publicKey, { ...content, stash: [] }, now)); // fold the stash in
  }, [a, close]);


  const saveAttempts = (x: Attempts) => { attempts.current = x; return setSecure(KEYS.lockAttempts, JSON.stringify(x)); };

  const unlock = useCallback(async (pin: string): Promise<UnlockResult> => {
    const r = recordRef.current;
    if (!r) return { ok: false, waitMs: 0 };
    const wait = waitLeft(attempts.current, Date.now());
    if (wait) return { ok: false, waitMs: wait };
    const k = await openLock(r, pin);
    if (!k) {
      const next = recordFailure(attempts.current, Date.now());
      await saveAttempts(next);
      if (settings.wipeAfter && next.fails >= settings.wipeAfter) {
        await destroySpace('real').catch(() => {}); await destroySpace('decoy').catch(() => {});
        await session.signOut(); // wipes the database and every key on this phone
        return { ok: false, waitMs: 0, wiped: true };
      }
      return { ok: false, waitMs: waitLeft(next, Date.now()) };
    }
    await saveAttempts(NO_ATTEMPTS);
    await openWith(k);
    // The real PIN always shows everything. The decoy PIN switches the whole app to the
    // decoy view only at the app lock screen; elsewhere it just opens the decoy space.
    if (k.space === 'real') a.setLockMode('real');
    else if (stateRef.current.lock.appLocked) a.setLockMode('decoy');
    a.setAppLocked(false);
    return { ok: true, space: k.space };
  }, [a, openWith, session, settings.wipeAfter]);

  const unlockBiometric = useCallback(async () => {
    const r = recordRef.current;
    if (!r || !settings.biometric) return false;
    const v = await getBioSecret();
    if (!v) return false;
    let sk: Uint8Array;
    try { sk = fromB64url(v); } catch { return false; }
    const pub = nacl.box.keyPair.fromSecretKey(sk).publicKey;
    if (b64url(pub) !== r.real.pub) return false;
    await saveAttempts(NO_ATTEMPTS);
    await openWith({ space: 'real', publicKey: pub, secretKey: sk });
    a.setLockMode('real');
    a.setAppLocked(false);
    return true;
  }, [a, openWith, settings.biometric]);

  const setupPin = useCallback(async (pin: string) => {
    const { record: r, keys: k } = await createLock(pin);
    await saveRecord(r);
    await destroySpace('real').catch(() => {});
    keys.current = k;
    a.spaceOpened('real', EMPTY_SPACE);
    await reseal();
  }, [a, reseal, saveRecord]);

  const isSealed = useCallback((chatId: string) => {
    const sp = stateRef.current.lock.lockedIds[chatId];
    return !!sp && stateRef.current.lock.open !== sp;
  }, []);

  const stash = useCallback(async (s: Stashed) => {
    const sp = stateRef.current.lock.lockedIds[s.chatId];
    const pub = recordRef.current && sp ? publicKeyOf(recordRef.current, sp) : null;
    if (!sp || !pub) return;
    await appendSegments(sp, [stashSegment(pub, s)]);
  }, []);

  const lockChat = useCallback(async (chatId: string): Promise<'locked' | 'needs_pin'> => {
    const r = recordRef.current;
    const s = stateRef.current;
    if (!r) return 'needs_pin';
    const space: Space = s.lock.mode;
    const pub = publicKeyOf(r, space);
    const chat = s.chats[chatId];
    if (!pub || !chat) return 'needs_pin';
    if (s.lock.open !== space) {
      const now = Date.now();
      const old = sweep(await readSegments(space), now);
      await writeSegments(space, [...old, ...chatSegments(pub, { ...chat, locked: true }, s.messages[chatId] ?? [], now)]);
    }
    a.lockChat(chatId, space);
    return 'locked';
  }, [a]);

  const unlockChat = useCallback((chatId: string) => { if (stateRef.current.lock.open) a.unlockChat(chatId); }, [a]);

  const changePin = useCallback(async (oldPin: string, newPin: string): Promise<'ok' | 'wrong' | 'same_as_decoy'> => {
    const r = recordRef.current;
    if (!r || waitLeft(attempts.current, Date.now())) return 'wrong';
    const k = await openLock(r, oldPin);
    // Wrong guesses here count like any other (no way around the lockout).
    if (!k || k.space !== 'real') { await saveAttempts(recordFailure(attempts.current, Date.now())); return 'wrong'; }
    await saveAttempts(NO_ATTEMPTS);
    try { await saveRecord(await rewrapReal(r, k, newPin)); } catch { return 'same_as_decoy'; }
    return 'ok';
  }, [saveRecord]);

  const setDecoyPin = useCallback(async (pin: string): Promise<'ok' | 'same_as_real' | 'needs_real'> => {
    const r = recordRef.current;
    if (!r || keys.current?.space !== 'real') return 'needs_real';
    try {
      const { record: next } = await addDecoy(r, pin);
      await destroySpace('decoy').catch(() => {});
      await saveRecord(next);
      return 'ok';
    } catch { return 'same_as_real'; }
  }, [saveRecord]);

  const removeDecoyPin = useCallback(async () => {
    const r = recordRef.current;
    if (!r || keys.current?.space !== 'real') return;
    await destroySpace('decoy');
    await saveRecord(removeDecoy(r));
  }, [saveRecord]);

  const updateSettings = useCallback(async (p: Partial<LockSettings>) => {
    const next = { ...settings, ...p };
    if (p.biometric === true) {
      if (keys.current?.space !== 'real') throw new Error('needs_real');
      await setBioSecret(b64url(keys.current.secretKey));
    }
    if (p.biometric === false) await deleteBioSecret();
    await setSecure(KEYS.lockSettings, JSON.stringify(next));
    setSettings(next);
  }, [settings]);

  const turnOff = useCallback(async (): Promise<'ok' | 'not_empty'> => {
    const s = stateRef.current;
    if (s.lock.open !== 'real') return 'not_empty';
    if (Object.values(s.lock.lockedIds).some((sp) => sp === 'real') || s.vault.items.length) return 'not_empty';
    keys.current = null;
    a.spaceClosed();
    await destroySpace('real'); await destroySpace('decoy');
    for (const [id, sp] of Object.entries(s.lock.lockedIds)) if (sp === 'decoy') a.unlockChat(id);
    await deleteBioSecret();
    await saveRecord(null);
    await setSecure(KEYS.lockSettings, JSON.stringify(DEFAULT_LOCK_SETTINGS));
    setSettings(DEFAULT_LOCK_SETTINGS);
    a.setLockMode('real');
    return 'ok';
  }, [a, saveRecord]);

  const addVaultFile = useCallback(async (item: Omit<Extract<VaultItem, { kind: 'image' | 'doc' }>, 'blob'>, bytes: Uint8Array) => {
    const k = keys.current;
    if (!k) throw new Error('locked');
    const blob = item.id;
    await putVaultBlob(k.space, blob, seal(k.publicKey, bytes));
    a.addVaultItem({ ...item, blob } as VaultItem);
  }, [a]);

  const readVaultFile = useCallback(async (item: Extract<VaultItem, { kind: 'image' | 'doc' }>) => {
    const k = keys.current;
    if (!k) return null;
    const sealed = await getVaultBlob(k.space, item.blob);
    return sealed ? openSealed(k.secretKey, sealed) : null;
  }, []);

  const deleteVaultItem = useCallback(async (id: string) => {
    const k = keys.current;
    const item = stateRef.current.vault.items.find((v) => v.id === id);
    a.deleteVaultItem(id);
    if (k && item && item.kind !== 'note') await deleteVaultBlob(k.space, item.blob).catch(() => {});
  }, [a]);

  // Auto-lock: after the chosen time in the background, seal the open space (and lock the app).
  const leftAt = useRef<number | null>(null);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'background' || st === 'inactive') {
        if (leftAt.current === null) leftAt.current = Date.now();
        if (st === 'background' && settings.autoLockMs === 0) {
          if (keys.current) close().catch(() => {});
          if (recordRef.current && settings.appLock) a.setAppLocked(true);
        } else if (keys.current) reseal().catch(() => {});
        return;
      }
      if (st === 'active' && leftAt.current !== null) {
        const away = Date.now() - leftAt.current;
        leftAt.current = null;
        if (away >= settings.autoLockMs) {
          if (keys.current) close().catch(() => {});
          if (recordRef.current && settings.appLock) a.setAppLocked(true);
        }
      }
    });
    return () => sub.remove();
  }, [a, close, reseal, settings.appLock, settings.autoLockMs]);

  const value = useMemo<Lock>(() => ({
    ready, hasPin: !!record, hasDecoy: !!record?.decoy, settings, biometricsAvailable: biometricsAvailable(),
    waitMs: () => waitLeft(attempts.current, Date.now()),
    setupPin, unlock, unlockBiometric, close, lockChat, unlockChat, isSealed, stash,
    setReplayer: (fn) => { replayer.current = fn; },
    changePin, setDecoyPin, removeDecoyPin, turnOff, updateSettings, addVaultFile, readVaultFile, deleteVaultItem,
  }), [ready, record, settings, setupPin, unlock, unlockBiometric, close, lockChat, unlockChat, isSealed, stash, changePin, setDecoyPin, removeDecoyPin, turnOff, updateSettings, addVaultFile, readVaultFile, deleteVaultItem]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLock(): Lock {
  const l = useContext(Ctx);
  if (!l) throw new Error('useLock outside LockProvider');
  return l;
}
