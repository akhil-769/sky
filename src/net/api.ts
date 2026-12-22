/**
 * HTTP transport to the SKY server. JSON only, 15 s timeout, no cookies.
 * Tokens are passed in per call and never logged.
 */
import { APP_VERSION } from '@/lib/version';

export const API_BASE = (process.env.EXPO_PUBLIC_SKY_API ?? 'http://127.0.0.1:8787').replace(/\/$/, '');

/**
 * The server answers 426 `upgrade_required` when this version is below its minimum
 * (a critical fix shipped). The root layout listens and shows the update screen.
 */
let onUpgrade: ((min: string | null) => void) | null = null;
export function setUpgradeListener(f: ((min: string | null) => void) | null) { onUpgrade = f; }
function upgradeNeeded(res: Response, data: { min?: string } | null) {
  if (res.status === 426) onUpgrade?.(typeof data?.min === 'string' ? data.min : null);
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, public retryAfter?: number) {
    super(code);
  }
  get offline() { return this.status === 0; }
}

type Opts = { body?: unknown; token?: string; headers?: Record<string, string> };

export async function request<T>(method: string, path: string, { body, token, headers }: Opts = {}): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method,
      signal: ctl.signal,
      credentials: 'omit',
      headers: {
        'X-Sky-App': APP_VERSION,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'offline');
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string; retry_after?: number; min?: string }) | null;
  upgradeNeeded(res, data);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'error', data?.retry_after);
  return data as T;
}

/** Raw bytes in or out (encrypted attachments). Same error handling as `request`. */
export async function requestBytes(method: 'GET' | 'POST', path: string, token: string, body?: Uint8Array): Promise<Uint8Array> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60_000);
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method,
      signal: ctl.signal,
      credentials: 'omit',
      headers: { 'X-Sky-App': APP_VERSION, Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/octet-stream' } : {}) },
      body: body as BodyInit | undefined,
    });
  } catch {
    throw new ApiError(0, 'offline');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string; retry_after?: number; min?: string } | null;
    upgradeNeeded(res, data);
    throw new ApiError(res.status, data?.error ?? 'error', data?.retry_after);
  }
  return new Uint8Array(await res.arrayBuffer());
}

/** Friendly copy for an error, for UI. */
export function describeError(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong.';
  if (e.offline) return 'Can’t reach the SKY server. Check your connection.';
  if (e.status === 429) return `Too many tries. Wait ${formatWait(e.retryAfter ?? 60)} and try again.`;
  switch (e.code) {
    case 'upgrade_required': return 'This version of SKY is no longer supported. Update SKY to keep going.';
    case 'username_taken': return 'That username was just taken. Pick another.';
    case 'recovery_failed': return 'That didn’t work. Check your username, recovery key and PIN.';
    case 'wrong_pin': return 'That PIN isn’t right. Each wrong try doubles the wait.';
    case 'pin_required': return 'Enter your current PIN first.';
    case 'not_found': return 'Not found.';
    case 'own_code': return 'That’s your own code.';
    case 'self': return 'That’s you.';
    case 'group_full': return 'That group is full.';
    case 'too_many_groups': return 'You’re in as many groups as SKY allows. Leave one first.';
    case 'admin_only': return 'Only the group’s admins can do that.';
    case 'last_admin': return 'Make someone else an admin first.';
    case 'too_many_links': return 'This group has as many invite links as it can. Revoke one first.';
    case 'groups_unavailable': return 'Groups need the SKY app.';
    default: return 'Something went wrong.';
  }
}

function formatWait(s: number) {
  if (s < 90) return `${s} s`;
  if (s < 5400) return `${Math.ceil(s / 60)} min`;
  return `${Math.ceil(s / 3600)} h`;
}
