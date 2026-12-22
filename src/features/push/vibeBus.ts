/**
 * In-app delivery of VIBEs that reach this phone while SKY is running (from the
 * socket or the push handler), so the chat can show the bubble at once.
 */
import type { VibePattern } from './pushPayload';

export type VibeEvent = { id: string; from: string; pattern: VibePattern; at: number };
const listeners = new Set<(e: VibeEvent) => void>();
const seen = new Set<string>();

export function onVibe(fn: (e: VibeEvent) => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Each VIBE once, however many ways it arrives. Returns false for a repeat. */
export function emitVibe(e: VibeEvent): boolean {
  if (seen.has(e.id)) return false;
  seen.add(e.id);
  if (seen.size > 500) seen.delete(seen.values().next().value as string);
  listeners.forEach((fn) => fn(e));
  return true;
}
