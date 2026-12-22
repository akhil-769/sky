/**
 * Device session: holds the device key and tokens, signs server challenges,
 * and refreshes access tokens.
 *
 * - The device secret and refresh token live only in the OS keystore.
 * - The access token (15 min) is in memory only.
 * - Refreshes are single-flight. Two parallel refreshes would look like token
 *   reuse to the server, and the server would revoke the session.
 * - If the refresh token is rejected, the device signs in again with its key.
 *   If the key is rejected too (the account was recovered on another phone, or
 *   deleted), local identity is wiped and the app returns to onboarding.
 */
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { b64url, fromB64url } from '@/lib/b64';
import { ApiError, request } from '@/net/api';
import { KEYS, deleteSecure, getSecure, setSecure, wipeIdentity } from '@/storage/secure';
import { destroyEncryptedDb, encryptedDbAvailable } from '@/storage/encryptedDb';
import { secureRandomBytes } from '@/lib/random';
import { nativeSignalCore } from '@/features/security/signal/nativeCore';
import { encodeLinkQr, newRegistrationId, openLinkPayload, type LinkPayload } from './linking';
import { importLinked } from './linkDevice';
import { createDeviceKey, deviceKeyFromSecret, signProof, type DeviceKey } from './deviceKey';
import { pinVerifier, recoveryVerifier, type PinKdf } from './secrets';
import type { AccountResponse, TokenResponse } from './types';

export type Account = { username: string; skyId: string; deviceId: string };
export type SessionStatus = 'loading' | 'signedOut' | 'signedIn';

type Challenge = { challenge_id: string; nonce: string };
const challenge = (purpose: 'register' | 'login' | 'refresh' | 'recover' | 'delete' | 'revoke') =>
  request<Challenge>('POST', '/v1/auth/challenge', { body: { purpose } });

class Engine {
  key: DeviceKey | null = null;
  account: Account | null = null;
  refresh: string | null = null;
  access: string | null = null;
  accessExp = 0;
  inflight: Promise<void> | null = null;
  constructor(private onLost: () => void) {}

  async adopt(t: TokenResponse) {
    await setSecure(KEYS.refresh, t.refresh_token); // persist before use: see renew()
    this.refresh = t.refresh_token;
    this.access = t.access_token;
    this.accessExp = Date.now() + t.access_expires_in * 1000;
  }

  async token(): Promise<string> {
    if (this.access && Date.now() < this.accessExp - 30_000) return this.access;
    if (!this.inflight) this.inflight = this.renew().finally(() => { this.inflight = null; });
    await this.inflight;
    if (!this.access) throw new ApiError(401, 'unauthorized');
    return this.access;
  }

  private async renew() {
    const key = this.key, account = this.account;
    if (!key || !account) throw new ApiError(401, 'unauthorized');
    if (this.refresh) {
      try {
        const c = await challenge('refresh');
        const h = b64url(sha256(utf8ToBytes(this.refresh)));
        const t = await request<TokenResponse>('POST', '/v1/auth/refresh', {
          body: { refresh_token: this.refresh, challenge_id: c.challenge_id, signature: signProof(key, ['refresh', c.nonce, h]) },
        });
        return await this.adopt(t);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 401) throw e;
        // Fall through. If the app died after the server rotated the token but
        // before the keystore write, the old token now reads as reuse. The
        // device key still proves who we are.
      }
    }
    try {
      const c = await challenge('login');
      const t = await request<TokenResponse>('POST', '/v1/auth/session', {
        body: { device_id: account.deviceId, challenge_id: c.challenge_id, signature: signProof(key, ['login', c.nonce, account.deviceId]) },
      });
      await this.adopt(t);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) await this.wipe().finally(this.onLost);
      throw e;
    }
  }

  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    try {
      return await request<T>(method, path, { body, token: await this.token() });
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) throw e;
      this.access = null;
      return request<T>(method, path, { body, token: await this.token() });
    }
  }

  async save(r: AccountResponse, key: DeviceKey) {
    this.key = key;
    this.account = { username: r.username, skyId: r.sky_id, deviceId: r.device_id };
    await setSecure(KEYS.deviceSecret, b64url(key.secretKey));
    await setSecure(KEYS.deviceId, r.device_id);
    await setSecure(KEYS.account, JSON.stringify({ username: r.username, skyId: r.sky_id }));
    await this.adopt(r);
  }

  async load(): Promise<boolean> {
    const [secret, deviceId, refresh, acct] = await Promise.all([
      getSecure(KEYS.deviceSecret), getSecure(KEYS.deviceId), getSecure(KEYS.refresh), getSecure(KEYS.account),
    ]);
    if (!secret || !deviceId || !acct) return false;
    try {
      const { username, skyId } = JSON.parse(acct) as { username: string; skyId: string };
      this.key = deviceKeyFromSecret(fromB64url(secret));
      this.account = { username, skyId, deviceId };
      this.refresh = refresh;
      return true;
    } catch {
      return false;
    }
  }

  async wipe() {
    this.key = this.account = this.refresh = this.access = null;
    // Database first (while its key still exists to be deleted after it).
    await destroyEncryptedDb().catch(() => {});
    await wipeIdentity();
  }
}

export type RegisterInput = {
  username: string;
  key: DeviceKey;
  recoveryVerifier: Uint8Array;
  regLock?: { salt: Uint8Array; verifier: Uint8Array };
};

/** A pending link on a new device: show `qr`, then `poll` until it says linked. */
export type PendingLink = {
  qr: string;
  expiresAt: number;
  /** 'approved' once the other device said yes: the code's expiry no longer applies. */
  poll: () => Promise<'pending' | 'linked'>;
  approved: () => boolean;
};

type RecoverResult = { ok: true } | { ok: false; needPin: true; salt: Uint8Array; kdf: PinKdf };

export type Session = {
  status: SessionStatus;
  /** Set when the server stopped recognising this phone (restored elsewhere, deleted, revoked). */
  revoked: boolean;
  account: Account | null;
  call: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  /** Fresh access token, for the WebSocket handshake. */
  token: () => Promise<string>;
  /** Sign a "SKY-v1|…" proof with this device's identity key (e.g. to publish the message key). */
  sign: (parts: string[]) => string;
  register: (i: RegisterInput) => Promise<void>;
  recover: (i: { username: string; recoveryKey: string; pin?: string }) => Promise<RecoverResult>;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  /** New device: start linking to an account that's on another device. */
  startLink: (name: string) => Promise<PendingLink>;
  /** Remove another of my devices (needs a fresh signature from this one). */
  revokeDevice: (deviceId: string) => Promise<void>;
};

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [account, setAccount] = useState<Account | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [engine] = useState(() => new Engine(() => { setAccount(null); setRevoked(true); setStatus('signedOut'); }));

  useEffect(() => {
    engine.load().then((ok) => {
      setAccount(engine.account);
      setStatus(ok ? 'signedIn' : 'signedOut');
    }).catch(() => setStatus('signedOut'));
  }, [engine]);

  const value = useMemo<Session>(() => ({
    status,
    revoked,
    account,
    call: (m, p, b) => engine.call(m, p, b),
    token: () => engine.token(),
    sign: (parts) => {
      if (!engine.key) throw new Error('no device key');
      return signProof(engine.key, parts);
    },

    async register({ username, key, recoveryVerifier: rv, regLock }) {
      const c = await challenge('register');
      const pk = b64url(key.publicKey);
      const r = await request<AccountResponse>('POST', '/v1/accounts', {
        body: {
          challenge_id: c.challenge_id, username, public_key: pk,
          signature: signProof(key, ['register', c.nonce, username, pk]),
          recovery_verifier: b64url(rv),
          ...(regLock ? { registration_lock: { salt: b64url(regLock.salt), verifier: b64url(regLock.verifier) } } : {}),
        },
      });
      await engine.save(r, key);
      setAccount(engine.account);
      setRevoked(false);
      setStatus('signedIn');
    },

    async recover({ username, recoveryKey, pin }) {
      const params = await request<{ registration_lock: boolean; salt?: string; kdf?: PinKdf }>('POST', '/v1/recovery/params', { body: { username } });
      let lockVerifier: Uint8Array | undefined;
      if (params.registration_lock && params.salt && params.kdf) {
        const salt = fromB64url(params.salt);
        if (!pin) return { ok: false, needPin: true, salt, kdf: params.kdf };
        lockVerifier = await pinVerifier(pin, salt, params.kdf);
      }
      const key = createDeviceKey();
      const pk = b64url(key.publicKey);
      const c = await challenge('recover');
      const r = await request<AccountResponse>('POST', '/v1/recovery', {
        body: {
          challenge_id: c.challenge_id, username, new_public_key: pk,
          signature: signProof(key, ['recover', c.nonce, username, pk]),
          recovery_verifier: b64url(recoveryVerifier(recoveryKey)),
          ...(lockVerifier ? { registration_lock_verifier: b64url(lockVerifier) } : {}),
        },
      });
      await engine.save(r, key);
      setAccount(engine.account);
      setRevoked(false);
      setStatus('signedIn');
      return { ok: true };
    },

    async signOut() {
      await engine.call('POST', '/v1/auth/logout', {}).catch(() => {});
      await engine.wipe();
      setAccount(null);
      setStatus('signedOut');
    },

    async startLink(name) {
      const core = nativeSignalCore();
      if (!core || !encryptedDbAvailable()) throw new ApiError(0, 'e2ee_unavailable');
      const key = createDeviceKey();
      const prov = await core.newKeyPair();
      const deviceKey = b64url(key.publicKey);
      const r = await request<{ link_id: string; poll_token: string; expires_in: number }>('POST', '/v1/links', { body: { device_public_key: deviceKey, name } });
      // The server hands the approval over exactly once, so it's kept here: if signing
      // in or importing fails (offline, app backgrounded), the next poll retries that
      // step instead of leaving a device on the account that never finished.
      let approved: { deviceId: string; payload: LinkPayload } | null = null;
      let done = false;
      const finish = async ({ deviceId, payload }: { deviceId: string; payload: LinkPayload }) => {
        const c = await challenge('login');
        const t = await request<TokenResponse>('POST', '/v1/auth/session', {
          body: { device_id: deviceId, challenge_id: c.challenge_id, signature: signProof(key, ['login', c.nonce, deviceId]) },
        });
        // Same Signal identity as my other devices; a registration id of its own (kept across retries).
        if (!(await getSecure(KEYS.signalIdentity))) {
          await setSecure(KEYS.signalIdentity, JSON.stringify({ ikp: payload.ikp, ik: payload.ik, reg: newRegistrationId(secureRandomBytes) }));
        }
        await importLinked(payload, t.access_token);
        await engine.save({ ...t, username: payload.username, sky_id: payload.skyId, device_id: deviceId }, key);
        done = true;
        setAccount(engine.account);
        setRevoked(false);
        setStatus('signedIn');
      };
      return {
        qr: encodeLinkQr({ linkId: r.link_id, deviceKey, provisioningKey: prov.publicKey }),
        expiresAt: Date.now() + r.expires_in * 1000,
        approved: () => approved !== null,
        poll: async () => {
          if (done) return 'linked';
          if (!approved) {
            const p = await request<{ status: string; device_id?: string; sealed?: string }>('GET', `/v1/links/${r.link_id}?token=${encodeURIComponent(r.poll_token)}`);
            if (p.status !== 'approved' || !p.device_id || !p.sealed) return 'pending';
            const payload = await openLinkPayload(core, prov.privateKey, fromB64url(p.sealed));
            if (!payload) throw new ApiError(400, 'link_payload'); // permanent: start again
            approved = { deviceId: p.device_id, payload };
          }
          await finish(approved);
          return 'linked';
        },
      };
    },

    async revokeDevice(deviceId) {
      const key = engine.key;
      if (!key) throw new Error('no device key');
      const c = await challenge('revoke');
      await engine.call('DELETE', `/v1/devices/${encodeURIComponent(deviceId)}`, { challenge_id: c.challenge_id, signature: signProof(key, ['revoke', c.nonce, deviceId]) });
    },

    async deleteAccount() {
      // Irreversible, so the server also wants a fresh signature from this device's key.
      const key = engine.key;
      const device = engine.account?.deviceId;
      if (!key || !device) throw new Error('no device key');
      const c = await challenge('delete');
      await engine.call('DELETE', '/v1/me', { challenge_id: c.challenge_id, signature: signProof(key, ['delete', c.nonce, device]) });
      await engine.wipe();
      await deleteSecure(KEYS.qrToken);
      setAccount(null);
      setStatus('signedOut');
    },
  }), [status, revoked, account, engine]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}
