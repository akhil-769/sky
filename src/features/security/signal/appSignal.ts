/**
 * The app's SignalManager: native libsignal core, the SQLCipher database, this
 * device's SKY key and the server's key endpoints. Null where real chats can't
 * run (web preview, Expo Go): there's no libsignal or keystore there.
 */
import { b64url, fromB64url } from '@/lib/b64';
import { verifyProof } from '@/features/identity/deviceKey';
import type { Session } from '@/features/identity/session';
import { KEYS, getSecure, setSecure } from '@/storage/secure';
import { encryptedDbAvailable, openEncryptedDb } from '@/storage/encryptedDb';
import { SignalManager, type BundleDevice } from './manager';
import { nativeSignalCore } from './nativeCore';
import { SignalStore } from './store';

export function e2eeAvailable(): boolean {
  return encryptedDbAvailable() && nativeSignalCore() !== null;
}

export async function createAppSignal(session: Pick<Session, 'account' | 'call' | 'sign'>): Promise<SignalManager | null> {
  const core = nativeSignalCore();
  const account = session.account;
  if (!core || !encryptedDbAvailable() || !account) return null;
  const db = await openEncryptedDb();
  return new SignalManager(core, new SignalStore(db), {
    upload: (body) => session.call('PUT', '/v1/keys', body),
    count: () => session.call('GET', '/v1/keys/count'),
    bundles: (u) => session.call<{ devices: BundleDevice[] }>('GET', `/v1/keys/${encodeURIComponent(u)}`),
  }, {
    username: account.username,
    deviceUuid: account.deviceId,
    sign: (parts) => session.sign(parts),
    verify: (pk, parts, sig) => {
      try { return verifyProof(fromB64url(pk), parts, fromB64url(sig)); } catch { return false; }
    },
    loadIdentity: () => getSecure(KEYS.signalIdentity),
    saveIdentity: (v) => setSecure(KEYS.signalIdentity, v),
  }, { enc: b64url, dec: fromB64url });
}
