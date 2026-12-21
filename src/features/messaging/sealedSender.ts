/**
 * Sealed sender, the app side (ADR-018).
 *
 * - My sender certificate: fetched from the server, cached, refreshed when less
 *   than an hour is left. Without one, sends simply go identified.
 * - The trust root that certificates must chain to: pinned in the app build
 *   (EXPO_PUBLIC_SKY_TRUST_ROOT). Development builds without a pin use the root
 *   the server reports; release builds without a pin never seal or accept sealed.
 * - My access key: 16 random bytes, uploaded (the server keeps a hash) and given
 *   only to my connections, inside end-to-end encrypted messages. When someone
 *   who has it is no longer a connection (removed, blocked), it is rotated, and
 *   the new one is shared with the rest as they come up.
 * - Their access keys, as they shared them with me.
 * Everything is kept in the SQLCipher database, never in plain storage.
 */
import { b64url, fromB64url } from '@/lib/b64';
import { secureRandomBytes } from '@/lib/random';
import { strFromU8, strToU8 } from './utf8';

type Bytes = Uint8Array;
export type KV = { getKv(k: string): Promise<Bytes | null>; setKv(k: string, v: Bytes): Promise<void> };
export type SealedApi = {
  certificate(): Promise<{ certificate: string; expires_at: number; trust_root: string }>;
  setAccessKey(key: string): Promise<void>;
};

const REFRESH_BEFORE_MS = 3_600_000;
const NONE = strToU8('');

export class SealedSender {
  private cert: { bytes: Bytes; expiresAt: number } | null = null;
  private servedRoot: Bytes | null = null;
  private pending: Promise<void> | null = null;

  constructor(private kv: KV, private api: SealedApi, private pinnedRoot: Bytes | null, private allowServedRoot: boolean) {}

  /** The root certificates must chain to, or null: then nothing is sealed or accepted sealed. */
  trustRoot(): Bytes | null {
    return this.pinnedRoot ?? (this.allowServedRoot ? this.servedRoot : null);
  }

  /** A valid certificate of mine, or null (no keys yet, offline, or no trust root). */
  async certificate(now = Date.now()): Promise<Bytes | null> {
    if (!this.cert || this.cert.expiresAt - now < REFRESH_BEFORE_MS) {
      try {
        const r = await this.api.certificate();
        this.servedRoot = fromB64url(r.trust_root);
        this.cert = { bytes: fromB64url(r.certificate), expiresAt: r.expires_at };
      } catch {
        if (!this.cert || this.cert.expiresAt <= now) return null;
      }
    }
    const root = this.trustRoot();
    // A pinned root that differs from the server's: our certificates won't verify anywhere.
    if (!root || (this.pinnedRoot && this.servedRoot && b64url(this.pinnedRoot) !== b64url(this.servedRoot))) return null;
    return this.cert!.bytes;
  }

  private async str(k: string) { const v = await this.kv.getKv(k); return v && v.length ? strFromU8(v) : null; }
  private async list(k: string): Promise<string[]> { const v = await this.str(k); return v ? (JSON.parse(v) as string[]) : []; }

  /** My current access key (base64url), creating and uploading one if needed. */
  async myKey(): Promise<string> {
    const k = await this.str('ak:mine');
    if (k && (await this.str('ak:uploaded')) === k) return k;
    this.pending ??= (async () => {
      const key = k ?? b64url(secureRandomBytes(16));
      await this.kv.setKv('ak:mine', strToU8(key));
      await this.api.setAccessKey(key);
      await this.kv.setKv('ak:uploaded', strToU8(key));
    })().finally(() => { this.pending = null; });
    await this.pending;
    return (await this.str('ak:mine'))!;
  }

  /** Does `name` still need my current key? (Then send them an `ak` message.) */
  async needsMyKey(name: string): Promise<boolean> {
    return !(await this.list('ak:holders')).includes(name);
  }
  async sharedWith(name: string): Promise<void> {
    const h = await this.list('ak:holders');
    if (!h.includes(name)) await this.kv.setKv('ak:holders', strToU8(JSON.stringify([...h, name])));
  }

  /**
   * Called with my current connections. If anyone holding my key is no longer
   * among them, the key is replaced: they can't send me sealed messages any more.
   * Returns true if it rotated.
   */
  async checkHolders(connections: Set<string>): Promise<boolean> {
    const h = await this.list('ak:holders');
    if (h.every((n) => connections.has(n))) return false;
    await this.kv.setKv('ak:mine', strToU8(b64url(secureRandomBytes(16))));
    await this.kv.setKv('ak:holders', strToU8('[]'));
    await this.myKey();
    for (const n of h) if (!connections.has(n)) await this.kv.setKv(`ak:peer:${n}`, NONE);
    return true;
  }

  async peerKey(name: string): Promise<string | null> { return this.str(`ak:peer:${name}`); }
  async setPeerKey(name: string, key: string): Promise<void> { await this.kv.setKv(`ak:peer:${name}`, strToU8(key)); }
  async dropPeerKey(name: string): Promise<void> { await this.kv.setKv(`ak:peer:${name}`, NONE); }
}

/** The pinned trust root from the build, if any (33 bytes, base64 or base64url). */
export function pinnedTrustRoot(raw = process.env.EXPO_PUBLIC_SKY_TRUST_ROOT): Bytes | null {
  if (!raw) return null;
  try {
    const b = fromB64url(raw.trim().replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'));
    return b.length === 33 && b[0] === 0x05 ? b : null;
  } catch {
    return null;
  }
}
