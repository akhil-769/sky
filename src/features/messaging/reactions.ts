/**
 * Reactions and polls: the rules both phones apply, kept pure so they can be tested.
 *
 * Reactions work like WhatsApp: one per person per message. A new one replaces the
 * old; tapping your own again removes it. Polls: each person's vote is a full set of
 * options (one, or several if the poll allows it) that replaces their previous vote.
 */
import type { Message, Sender } from './types';

const EMOJI_CHARS = /^(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}#*0-9]|\u200d|\ufe0f|\u20e3|[\u{E0020}-\u{E007F}])+$/u;
const EMOJI_BASE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u;

/** Emoji only: no letters, spaces, direction marks or other text can ride in a reaction. */
export const isEmoji = (x: unknown): x is string =>
  typeof x === 'string' && x.length > 0 && x.length <= 16 && EMOJI_CHARS.test(x) && EMOJI_BASE.test(x);

export const QUICK_REACTIONS = ['❤️', '😂', '😮', '😢', '🔥', '👍'] as const;
export const DOUBLE_TAP_REACTION = '❤️';

/** `who` reacts with `emoji` (or takes their reaction back). One reaction per person. */
export function applyReaction(r: Message['reactions'], who: Sender, emoji: string, on: boolean): Message['reactions'] {
  const next: Record<string, Sender[]> = {};
  for (const [e, list] of Object.entries(r ?? {})) {
    const kept = list.filter((x) => x !== who);
    if (kept.length) next[e] = kept;
  }
  if (on) next[emoji] = [...(next[emoji] ?? []), who];
  return Object.keys(next).length ? next : undefined;
}

/** The emoji this person reacted with, if any. */
export const reactionOf = (r: Message['reactions'], who: Sender): string | undefined =>
  Object.entries(r ?? {}).find(([, list]) => list.includes(who))?.[0];

/** Biggest first, for the chips under a bubble. */
export const reactionSummary = (r: Message['reactions']) =>
  Object.entries(r ?? {}).map(([emoji, who]) => ({ emoji, who })).sort((a, b) => b.who.length - a.who.length);

// ── Polls ──────────────────────────────────────────────────────────────────────

export const POLL_MIN = 2;
export const POLL_MAX = 12;
export const POLL_QUESTION_MAX = 256;
export const POLL_OPTION_MAX = 100;
export const POLL_OPTION_ID = /^[a-z0-9]{1,8}$/;

type Poll = Extract<Message, { kind: 'poll' }>;

/**
 * `who` votes for exactly `optionIds` (empty = takes the vote back). Ignored if it
 * names an option the poll doesn't have, repeats one, or picks several in a
 * single-answer poll.
 */
export function applyVote(m: Poll, who: Sender, optionIds: string[]): Poll {
  const ids = new Set(optionIds);
  if (ids.size !== optionIds.length) return m;
  if (!m.multi && ids.size > 1) return m;
  if (optionIds.some((id) => !m.options.some((o) => o.id === id))) return m;
  return {
    ...m,
    options: m.options.map((o) => {
      const rest = o.votes.filter((v) => v !== who);
      return { ...o, votes: ids.has(o.id) ? [...rest, who] : rest };
    }),
  };
}

/** What I'd vote for after tapping an option. */
export function toggleChoice(m: Poll, me: Sender, optionId: string): string[] {
  const mine = m.options.filter((o) => o.votes.includes(me)).map((o) => o.id);
  if (mine.includes(optionId)) return mine.filter((x) => x !== optionId);
  return m.multi ? [...mine, optionId] : [optionId];
}

/** How many people voted at all (not how many votes: multi-answer polls count a person once). */
export const voterCount = (m: Poll) => new Set(m.options.flatMap((o) => o.votes)).size;

/** Clean a poll typed in the composer: trimmed, no empties or repeats, within the limits. */
export function draftPoll(question: string, options: string[]): { question: string; options: { id: string; label: string }[] } | null {
  const q = question.trim().slice(0, POLL_QUESTION_MAX);
  const seen = new Set<string>();
  const opts: { id: string; label: string }[] = [];
  for (const raw of options) {
    const label = raw.trim().slice(0, POLL_OPTION_MAX);
    const k = label.toLocaleLowerCase();
    if (!label || seen.has(k)) continue;
    seen.add(k);
    opts.push({ id: opts.length.toString(36), label });
  }
  return q && opts.length >= POLL_MIN && opts.length <= POLL_MAX ? { question: q, options: opts } : null;
}
