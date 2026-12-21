/**
 * The only persistent storage SKY uses in Phase 2: the OS keystore.
 * iOS Keychain and Android Keystore-backed storage, via expo-secure-store, with
 * WHEN_UNLOCKED_THIS_DEVICE_ONLY: readable only while the phone is unlocked.
 * Nothing here is ever written to AsyncStorage or plain files, and the item
 * never syncs to iCloud or backups.
 *
 * WEB PREVIEW: browsers have no keystore, so values live in memory only and are
 * gone on reload. The web build is a design preview, not a supported client.
 */
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const memory = new Map<string, string>();
const native = Platform.OS === 'ios' || Platform.OS === 'android';

export const KEYS = {
  deviceSecret: 'sky.device.secret',
  deviceId: 'sky.device.id',
  refresh: 'sky.session.refresh',
  account: 'sky.account',
  qrToken: 'sky.qr.token',
  /** X25519 secret for interim message encryption (Phase 3; replaced by libsignal). */
  kxSecret: 'sky.kx.secret',
} as const;

export const persistsAcrossLaunches = native;

export async function getSecure(key: string): Promise<string | null> {
  return native ? SecureStore.getItemAsync(key, OPTS) : (memory.get(key) ?? null);
}

export async function setSecure(key: string, value: string): Promise<void> {
  if (native) await SecureStore.setItemAsync(key, value, OPTS);
  else memory.set(key, value);
}

export async function deleteSecure(key: string): Promise<void> {
  if (native) await SecureStore.deleteItemAsync(key, OPTS);
  else memory.delete(key);
}

export async function wipeIdentity(): Promise<void> {
  await Promise.all(Object.values(KEYS).map((k) => deleteSecure(k)));
}
