/**
 * Encrypt with Signal and post, following the server's device list, sealed when
 * possible.
 *
 * Sealed sender: if we hold a sender certificate and the recipient's access key,
 * the message is sealed and posted anonymously. If the relay refuses the key (401:
 * they rotated it, e.g. after removing someone), it is sent again identified. The
 * caller learns which way it went (`sealed`).
 *
 * The server refuses a send whose device list is out of date (409
 * `device_mismatch`: they restored or added a device). Then the old sessions are
 * dropped, fresh bundles fetched (which also runs the identity-change policy) and
 * the send tried once more.
 */
import { ApiError } from '@/net/api';
import type { SignalManager } from '@/features/security/signal/manager';

export type Post<T> = (body: Uint8Array, devices: number[]) => Promise<T>;
export type Sealing<T> = { certificate: Uint8Array; post: Post<T> };

export async function signalSend<T extends object>(
  mgr: Pick<SignalManager, 'encrypt' | 'resetSession'>, to: string, plaintext: Uint8Array, post: Post<T>, sealing?: Sealing<T> | null,
): Promise<T & { sealed: boolean }> {
  let seal = sealing ?? null;
  let resets = 0;
  for (;;) {
    const { body, devices } = await mgr.encrypt(to, plaintext, seal ? { senderCertificate: seal.certificate } : {});
    try {
      const r = await (seal ? seal.post : post)(body, devices);
      return { ...r, sealed: !!seal };
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (seal && e.status === 401) { seal = null; continue; } // access key refused: send identified
      if (resets > 0 || e.code !== 'device_mismatch') throw e;
      resets++;
      await mgr.resetSession(to);
    }
  }
}
