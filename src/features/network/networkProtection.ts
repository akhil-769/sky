/**
 * Network Protection (optional, off by default): route SKY through Tor (Orbot's
 * SOCKS port) or the person's own SOCKS5 / HTTP proxy. Android only for now; the
 * native side (SkySignalModule.kt) sets a process-wide proxy that fails closed.
 *
 * What it hides: your IP address from SKY's server (and from anyone watching SKY's
 * server). What it doesn't: that you use SKY (from your network, unless it's Tor),
 * your account, or timing. Never "anonymity".
 *
 * The choice is kept in the keystore (it says something about you), and applied at
 * launch before SKY makes its first connection.
 */
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { API_BASE } from '@/net/api';
import { getSecure, setSecure } from '@/storage/secure';

export type ProxyKind = 'socks' | 'http';
export type NetSetting = { mode: 'off' } | { mode: 'tor' } | { mode: 'custom'; kind: ProxyKind; host: string; port: number };
export const OFF: NetSetting = { mode: 'off' };
/** Orbot's SOCKS port (Orbot must be running, "Power user mode" or default proxy on). */
export const ORBOT = { kind: 'socks' as const, host: '127.0.0.1', port: 9050 };
const KEY = 'sky.net.proxy';

const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$|^[0-9A-Fa-f:]{2,39}$/;

/** Validate a setting from the screen or the keystore; anything odd is "off". */
export function parseSetting(x: unknown): NetSetting {
  if (!x || typeof x !== 'object') return OFF;
  const o = x as Record<string, unknown>;
  if (o.mode === 'tor') return { mode: 'tor' };
  if (o.mode === 'custom' && (o.kind === 'socks' || o.kind === 'http') && typeof o.host === 'string' && HOST.test(o.host)
    && typeof o.port === 'number' && Number.isInteger(o.port) && o.port >= 1 && o.port <= 65535) {
    return { mode: 'custom', kind: o.kind, host: o.host, port: o.port };
  }
  return OFF;
}

export const proxyOf = (s: NetSetting) => (s.mode === 'tor' ? ORBOT : s.mode === 'custom' ? s : null);

type Native = { setNetworkProxy?: (kind: string, host: string, port: number) => boolean; clearNetworkProxy?: () => boolean };
const native = () => (Platform.OS === 'android' ? requireOptionalNativeModule<Native>('SkySignal') : null);

/** Whether this build can route SKY through a proxy. */
export const networkProtectionSupported = () => typeof native()?.setNetworkProxy === 'function';

/** Apply a setting to new connections. False if it couldn't be applied (unsupported or invalid). */
export function applySetting(s: NetSetting): boolean {
  const n = native();
  const p = proxyOf(s);
  if (!p) { n?.clearNetworkProxy?.(); return true; }
  return !!n?.setNetworkProxy?.(p.kind, p.host, p.port);
}

export async function loadSetting(): Promise<NetSetting> {
  try { return parseSetting(JSON.parse((await getSecure(KEY)) ?? 'null')); } catch { return OFF; }
}
export const saveSetting = (s: NetSetting) => setSecure(KEY, JSON.stringify(s));

/** Can SKY's server be reached the way things are set now? (No other site is contacted.) */
export async function testConnection(timeoutMs = 20_000): Promise<boolean> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${API_BASE}/healthz`, { signal: ctl.signal, cache: 'no-store' });
    return r.ok;
  } catch { return false; } finally { clearTimeout(t); }
}
