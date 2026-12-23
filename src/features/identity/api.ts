/** Typed calls to the identity server, on top of the session's authed `call`. */
import { useMemo } from 'react';
import { request } from '@/net/api';
import { useSession } from './session';
import type { MeResponse, Profile, RequestsResponse } from './types';

export type Availability = { available: boolean; username?: string; reason?: string };

export const checkAvailability = (username: string) =>
  request<Availability>('GET', `/v1/usernames/${encodeURIComponent(username)}/availability`);

export function useSkyApi() {
  const { call } = useSession();
  return useMemo(() => ({
    me: () => call<MeResponse>('GET', '/v1/me'),
    updateMe: (patch: Partial<Pick<MeResponse, 'discoverable' | 'display_name' | 'bio' | 'avatar' | 'strangers_see' | 'auto_delete_days'>>) =>
      call<MeResponse>('PATCH', '/v1/me', patch),
    directory: (username: string) => call<Profile>('GET', `/v1/directory/${encodeURIComponent(username)}`),
    sendRequest: (username: string) => call<Profile>('POST', '/v1/requests', { username }),
    requests: () => call<RequestsResponse>('GET', '/v1/requests'),
    accept: (id: string) => call<{ status: string }>('POST', `/v1/requests/${id}/accept`, {}),
    dropRequest: (id: string) => call<{ ok: true }>('DELETE', `/v1/requests/${id}`),
    connections: () => call<{ connections: Profile[] }>('GET', '/v1/connections'),
    removeConnection: (username: string) => call<{ ok: true }>('DELETE', `/v1/connections/${encodeURIComponent(username)}`),
    block: (username: string) => call<{ ok: true }>('POST', '/v1/blocks', { username }),
    blocks: () => call<{ blocks: { username: string; sky_id: string }[] }>('GET', '/v1/blocks'),
    unblock: (username: string) => call<{ ok: true }>('DELETE', `/v1/blocks/${encodeURIComponent(username)}`),
    /** A 1:1 report: evidence is only what the reporter picked, decrypted on this phone. */
    reportAccount: (username: string, reason: string, evidence?: string) =>
      call<{ ok: true }>('POST', '/v1/reports', { kind: 'account', target: username, reason, ...(evidence ? { evidence } : {}) }),
    rotateQr: () => call<{ token: string; link: string }>('POST', '/v1/qr', {}),
    resolveQr: (token: string) => call<Profile>('POST', '/v1/qr/resolve', { token }),
    redeemQr: (token: string) => call<Profile>('POST', '/v1/qr/redeem', { token }),
    /** `current` = verifier of the PIN in use now; required when a lock is already set. */
    setLock: (salt: string, verifier: string, current?: string) =>
      call<{ registration_lock: boolean }>('PUT', '/v1/me/registration-lock', { salt, verifier, ...(current ? { current_verifier: current } : {}) }),
    clearLock: (current: string) => call<{ registration_lock: boolean }>('DELETE', '/v1/me/registration-lock', { current_verifier: current }),
    createPairing: () => call<{ code: string; expires_in: number }>('POST', '/v1/pairing', {}),
    cancelPairing: () => call<{ ok: true }>('DELETE', '/v1/pairing'),
    redeemPairing: (code: string) => call<Profile>('POST', '/v1/pairing/redeem', { code }),
  }), [call]);
}

/** Extract a QR token from a scanned or pasted SKY link. */
export function parseQrLink(raw: string): string | null {
  const m = raw.trim().match(/^(?:sky:\/\/add\/)?(sky_qr_[A-Za-z0-9_-]{20,40})$/);
  return m ? m[1]! : null;
}
