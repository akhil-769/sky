/**
 * Encrypt with Signal and post, following the server's device list.
 *
 * The server refuses a send whose device list is out of date (409
 * `device_mismatch`: they restored or added a device). Then the old sessions are
 * dropped, fresh bundles fetched (which also runs the identity-change policy) and
 * the send tried once more.
 */
import { ApiError } from '@/net/api';
import type { SignalManager } from '@/features/security/signal/manager';

export type Post<T> = (body: Uint8Array, devices: number[]) => Promise<T>;

export async function signalSend<T>(mgr: Pick<SignalManager, 'encrypt' | 'resetSession'>, to: string, plaintext: Uint8Array, post: Post<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const { body, devices } = await mgr.encrypt(to, plaintext);
    try {
      return await post(body, devices);
    } catch (e) {
      if (attempt > 0 || !(e instanceof ApiError) || e.code !== 'device_mismatch') throw e;
      await mgr.resetSession(to);
    }
  }
}
