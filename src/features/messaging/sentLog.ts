/**
 * Retry receipts. When a device can't decrypt an envelope (a broken session, not a
 * replay), it resets its session with the sender and asks for those envelopes
 * again. The sender keeps what it sent, in memory only, for a day, and resends
 * each envelope at most once, with a rate limit per person, so a peer can't use
 * retries to make it send without end.
 *
 * A resend keeps the original's kind (a receipt stays a receipt) and its expiry:
 * nothing is resent after its timer ran out, and a resend lives only as long as
 * the original had left.
 */
export type Sent = {
  to: string; chatId: string; plaintext: Uint8Array; kind: 'message' | 'receipt';
  at: number; expiresAt: number; retried: boolean;
};

const KEEP_MS = 86_400_000;
const MAX_ENTRIES = 2000;
const RETRIES_PER_PEER_PER_HOUR = 30;
/** The relay's shortest timer: anything with less left isn't worth resending. */
const MIN_LEFT_MS = 5_000;

/** Seconds a resend may live: what the original had left. */
export function remainingTtl(s: Pick<Sent, 'expiresAt'>, now = Date.now()): number {
  return Math.max(5, Math.floor((s.expiresAt - now) / 1000));
}

export class SentLog {
  private sent = new Map<string, Sent>();
  private retries = new Map<string, number[]>();

  record(envelopeId: string, s: Omit<Sent, 'retried'>) {
    this.sent.set(envelopeId, { ...s, retried: false });
    if (this.sent.size > MAX_ENTRIES) this.sent.delete(this.sent.keys().next().value!);
  }

  /** What `from` may have again: their own envelopes, not resent before, within limits. */
  takeForRetry(from: string, ids: string[], now = Date.now()): Sent[] {
    const out: Sent[] = [];
    const recent = (this.retries.get(from) ?? []).filter((t) => now - t < 3_600_000);
    for (const id of ids) {
      const s = this.sent.get(id);
      if (!s || s.to !== from || s.retried || now - s.at > KEEP_MS || s.expiresAt - now < MIN_LEFT_MS) continue;
      if (recent.length >= RETRIES_PER_PEER_PER_HOUR) break;
      s.retried = true;
      recent.push(now);
      out.push(s);
    }
    this.retries.set(from, recent);
    return out;
  }

  clear() { this.sent.clear(); this.retries.clear(); }
}
