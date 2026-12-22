/**
 * The OS keystore: SKY's small secrets (device key, tokens, the Signal identity
 * key and the database key). Everything else lives in the SQLCipher database
 * (`encryptedDb.ts`), whose key is kept here.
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
  /** Signal identity key pair + registration id (Phase 4). */
  signalIdentity: 'sky.signal.identity',
  /** 256-bit SQLCipher key for the on-device database. */
  dbKey: 'sky.db.key',
  /** Phase 3 interim key; still wiped on sign-out from phones that had one. */
  kxSecret: 'sky.kx.secret',
  /** Chat lock / Vault / decoy: wrapped space keys (no PIN, no PIN hash). */
  lockRecord: 'sky.lock.record',
  /** Wrong-PIN count and lockout time. */
  lockAttempts: 'sky.lock.attempts',
  /** App lock, auto-lock, biometrics on/off, wipe-after choice. */
  lockSettings: 'sky.lock.settings',
  /** This device's push-payload key (32 bytes; the server encrypts pushes with it). */
  pushKey: 'sky.push.key',
  /** Names to show in VIBE notifications, and muted senders (read by the push handler). */
  pushNames: 'sky.push.names',
  /** Push turned on for this device (the token itself lives on the server). */
  pushOn: 'sky.push.on',
} as const;

/**
 * The real space's secret key, for biometric unlock. Stored with
 * requireAuthentication: the keystore releases it only after Face ID / fingerprint,
 * and the system invalidates it when new biometrics are enrolled (it then reads as
 * null and SKY asks for the PIN). Never used for the decoy space.
 */
const BIO_KEY = 'sky.lock.bio';
const BIO_OPTS: SecureStore.SecureStoreOptions = { requireAuthentication: true, authenticationPrompt: 'Unlock SKY', keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY };

export function biometricsAvailable(): boolean {
  try { return native && SecureStore.canUseBiometricAuthentication(); } catch { return false; }
}
export const setBioSecret = (v: string) => (native ? SecureStore.setItemAsync(BIO_KEY, v, BIO_OPTS) : Promise.resolve());
/** Null if cancelled, unavailable or invalidated by new biometrics. */
export async function getBioSecret(): Promise<string | null> {
  if (!native) return null;
  try { return await SecureStore.getItemAsync(BIO_KEY, BIO_OPTS); } catch { return null; }
}
export async function deleteBioSecret(): Promise<void> {
  if (!native) return;
  await SecureStore.deleteItemAsync(BIO_KEY, BIO_OPTS).catch(() => {});
  await SecureStore.deleteItemAsync(BIO_KEY, OPTS).catch(() => {});
}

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
  await deleteBioSecret();
  await Promise.all(Object.values(KEYS).map((k) => deleteSecure(k)));
}
