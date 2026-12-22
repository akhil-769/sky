import { applyReaction, applyVote, draftPoll, isEmoji, reactionOf, reactionSummary, toggleChoice, voterCount, POLL_MAX } from '@/features/messaging/reactions';
import { EMOJI_GROUPS, searchEmoji } from '@/features/messaging/emojiData';
import { decodeWire, encodeWire, type Wire } from '@/features/messaging/protocol';
import { strToU8 } from '@/features/messaging/utf8';
import type { Message } from '@/features/messaging/types';

const ID = 'AbCdEfGhIjKlMnOp';
const dec = (o: unknown) => decodeWire(strToU8(JSON.stringify(o)));

describe('reactions: emoji only', () => {
  it('accepts real emoji, including skin tones, families, flags and keycaps', () => {
    for (const e of ['❤️', '👍🏽', '👨‍👩‍👧', '🇮🇳', '1️⃣', '🏳️‍🌈', '🔥']) expect(isEmoji(e)).toBe(true);
  });
  it('refuses text, spaces, direction marks and long strings', () => {
    for (const e of ['a', 'lol', '❤️ ', ' ', '', '\u202e❤️', '❤️\u200b', '12', '❤️'.repeat(9), 5, null]) expect(isEmoji(e)).toBe(false);
  });
  it('every emoji in the picker passes, with no repeats', () => {
    const all = EMOJI_GROUPS.flatMap((g) => g.items.map(([e]) => e));
    expect(all.filter((e) => !isEmoji(e))).toEqual([]);
    expect(new Set(all).size).toBe(all.length);
  });
  it('finds emoji by word', () => {
    expect(searchEmoji('fire')).toContain('🔥');
    expect(searchEmoji('thumbs up')).toEqual(['👍']);
    expect(searchEmoji('')).toEqual([]);
  });
});

describe('reactions: one per person (WhatsApp rule)', () => {
  it('a new reaction replaces my old one; others are untouched', () => {
    let r = applyReaction(undefined, 'me', '❤️', true);
    r = applyReaction(r, 'u_mira', '❤️', true);
    r = applyReaction(r, 'me', '😂', true);
    expect(r).toEqual({ '❤️': ['u_mira'], '😂': ['me'] });
    expect(reactionOf(r, 'me')).toBe('😂');
  });
  it('taking it back removes it, and empty means none', () => {
    const r = applyReaction(applyReaction(undefined, 'me', '🔥', true), 'me', '🔥', false);
    expect(r).toBeUndefined();
  });
  it('summarises biggest first', () => {
    const r = { '😂': ['me'], '❤️': ['a', 'b'] };
    expect(reactionSummary(r).map((x) => x.emoji)).toEqual(['❤️', '😂']);
  });
});

describe('polls', () => {
  const poll = (multi = false): Extract<Message, { kind: 'poll' }> => ({
    id: ID, chatId: 'c', from: 'me', sentAt: 0, ttlMs: 1000, kind: 'poll', question: 'Pizza?', multi,
    options: [{ id: '0', label: 'Yes', votes: [] }, { id: '1', label: 'No', votes: [] }, { id: '2', label: 'Maybe', votes: [] }],
  });

  it('single-answer: a new vote moves mine; tapping it again takes it back', () => {
    let m = poll();
    m = applyVote(m, 'me', toggleChoice(m, 'me', '0'));
    m = applyVote(m, 'me', toggleChoice(m, 'me', '1'));
    expect(m.options.map((o) => o.votes)).toEqual([[], ['me'], []]);
    m = applyVote(m, 'me', toggleChoice(m, 'me', '1'));
    expect(voterCount(m)).toBe(0);
  });

  it('multi-answer: several, each toggled; a person counts once', () => {
    let m = poll(true);
    m = applyVote(m, 'me', toggleChoice(m, 'me', '0'));
    m = applyVote(m, 'me', toggleChoice(m, 'me', '2'));
    m = applyVote(m, 'u_mira', ['0']);
    expect(m.options.map((o) => o.votes)).toEqual([['me', 'u_mira'], [], ['me']]);
    expect(voterCount(m)).toBe(2);
  });

  it('ignores votes for unknown options, repeats, or several in a single-answer poll', () => {
    const m = applyVote(poll(), 'u_mira', ['1']);
    expect(applyVote(m, 'u_mira', ['9'])).toBe(m);
    expect(applyVote(m, 'u_mira', ['0', '0'])).toBe(m);
    expect(applyVote(m, 'u_mira', ['0', '2'])).toBe(m);
    expect(applyVote(m, 'u_mira', [])!.options.every((o) => o.votes.length === 0)).toBe(true);
  });

  it('drafts: trims, drops empties and repeats, needs two options', () => {
    expect(draftPoll('  Where?  ', ['Here', ' ', 'here', 'There', ''])).toEqual({ question: 'Where?', options: [{ id: '0', label: 'Here' }, { id: '1', label: 'There' }] });
    expect(draftPoll('Q', ['only one'])).toBeNull();
    expect(draftPoll('', ['a', 'b'])).toBeNull();
    expect(draftPoll('Q', Array.from({ length: POLL_MAX + 1 }, (_, i) => `o${i}`))).toBeNull();
  });
});

describe('wire: polls, votes, reactions', () => {
  const ok: Wire[] = [
    { v: 1, t: 'msg', id: ID, body: { kind: 'poll', question: 'Pizza?', options: [{ id: '0', label: 'Yes' }, { id: '1', label: 'No' }] } },
    { v: 1, t: 'msg', id: ID, body: { kind: 'poll', question: 'Which?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], multi: true } },
    { v: 1, t: 'vote', id: ID, opts: ['0'] },
    { v: 1, t: 'vote', id: ID, opts: [] },
    { v: 1, t: 'react', id: ID, emoji: '👍🏽', on: true },
    { v: 1, t: 'sync', to: 'mira', w: { v: 1, t: 'vote', id: ID, opts: ['1'] } },
  ];
  it.each(ok)('round-trips %#', (w) => expect(decodeWire(encodeWire(w))).toEqual(w));

  it('refuses malformed polls', () => {
    const p = (body: object) => dec({ v: 1, t: 'msg', id: ID, body: { kind: 'poll', question: 'Q', options: [{ id: '0', label: 'a' }, { id: '1', label: 'b' }], ...body } });
    expect(p({})).not.toBeNull();
    expect(p({ options: [{ id: '0', label: 'a' }] })).toBeNull();                                         // one option
    expect(p({ options: [{ id: '0', label: 'a' }, { id: '0', label: 'b' }] })).toBeNull();                // repeated id
    expect(p({ options: [{ id: 'BAD!', label: 'a' }, { id: '1', label: 'b' }] })).toBeNull();             // bad id
    expect(p({ options: [{ id: '0', label: '' }, { id: '1', label: 'b' }] })).toBeNull();                 // empty label
    expect(p({ options: [{ id: '0', label: 'x'.repeat(101) }, { id: '1', label: 'b' }] })).toBeNull();
    expect(p({ options: Array.from({ length: 13 }, (_, i) => ({ id: String(i), label: 'o' })) })).toBeNull();
    expect(p({ question: '' })).toBeNull();
    expect(p({ multi: false })).toBeNull();
    expect(p({ options: 'nope' })).toBeNull();
  });

  it('refuses malformed votes and non-emoji reactions', () => {
    expect(dec({ v: 1, t: 'vote', id: ID, opts: ['BAD!'] })).toBeNull();
    expect(dec({ v: 1, t: 'vote', id: ID, opts: '0' })).toBeNull();
    expect(dec({ v: 1, t: 'vote', id: 'x', opts: [] })).toBeNull();
    expect(dec({ v: 1, t: 'vote', id: ID, opts: Array.from({ length: 13 }, (_, i) => String(i)) })).toBeNull();
    expect(dec({ v: 1, t: 'react', id: ID, emoji: 'hello', on: true })).toBeNull();
    expect(dec({ v: 1, t: 'react', id: ID, emoji: '\u202e❤️', on: true })).toBeNull();
  });
});
