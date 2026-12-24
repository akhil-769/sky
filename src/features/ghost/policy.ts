/**
 * GHOST MODE POLICY — every user starts invisible.
 *
 * This module is the single source of truth for "can X see Y's signal".
 * The UI must never render presence, read or typing signals except through
 * these functions. In Phase 3 the server applies the same rules and simply
 * never sends signals that fail them (no presence API exists at all for
 * non-Close-Circle viewers, and presence history is never stored).
 *
 * Rules:
 *  - Read receipts and typing are RECIPROCAL: visible only when BOTH people
 *    have enabled them for each other.
 *  - A per-contact setting overrides the global setting for that contact.
 *  - Active status is never reciprocal-by-default: only people the subject
 *    deliberately put in their Close Circle may see it.
 *  - "Last seen" does not exist. There is no function for it on purpose.
 */
import type { ContactId } from '@/features/messaging/types';

export type FeatureToggle = { global: boolean; perContact: Record<ContactId, boolean> };

export type GhostPrefs = {
  readReceipts: FeatureToggle;
  typing: FeatureToggle;
  /** People who may see my active status. Empty by default. */
  closeCircle: ContactId[];
};

export const GHOST_DEFAULTS: Readonly<GhostPrefs> = Object.freeze({
  readReceipts: { global: false, perContact: {} },
  typing: { global: false, perContact: {} },
  closeCircle: [],
});

export function freshGhostPrefs(): GhostPrefs {
  return { readReceipts: { global: false, perContact: {} }, typing: { global: false, perContact: {} }, closeCircle: [] };
}

/** The eight guarantees shown in Settings. */
export const GHOST_GUARANTEES = [
  'Active status hidden',
  'Last seen never shown',
  'No online indicator, anywhere',
  'Read receipts off',
  'Typing indicators off',
  'Activity patterns never exposed',
  'Nobody is told when you open SKY',
  'Background activity never exposed',
] as const;

/** Has this person chosen to let anyone see anything (receipts, typing, "active now")? */
export function visibleToAnyone(g: GhostPrefs): boolean {
  const on = (f: FeatureToggle) => f.global || Object.values(f.perContact).some(Boolean);
  return on(g.readReceipts) || on(g.typing) || g.closeCircle.length > 0;
}

export function enabledFor(toggle: FeatureToggle, other: ContactId): boolean {
  const override = toggle.perContact[other];
  return override === undefined ? toggle.global : override;
}

type Party = { id: ContactId; prefs: GhostPrefs };

/** Can `viewer` see that `subject` read their message? */
export function canSeeReadReceipt(viewer: Party, subject: Party): boolean {
  return enabledFor(subject.prefs.readReceipts, viewer.id) && enabledFor(viewer.prefs.readReceipts, subject.id);
}

/** Can `viewer` see `subject` typing? */
export function canSeeTyping(viewer: Party, subject: Party): boolean {
  return enabledFor(subject.prefs.typing, viewer.id) && enabledFor(viewer.prefs.typing, subject.id);
}

/** Can `viewer` see `subject`'s active status? Only by the subject's deliberate choice. */
export function canSeeActiveStatus(viewer: Party, subject: Party): boolean {
  return subject.prefs.closeCircle.includes(viewer.id);
}
