/**
 * Realistic SAMPLE content for the Phase 1 prototype. Nothing here comes
 * from a server; it is rebuilt in memory on every launch.
 */
import { DEFAULT_AVATAR, type AvatarConfig } from '@/features/avatar/config';
import type { Chat, Message } from '@/features/messaging/types';
import { DEFAULT_TTL_MS } from '@/features/messaging/expiry';
import { HOUR, MINUTE } from '@/lib/time';
import type { Contact, GroupInvite, MessageRequest, VaultNote } from '@/state/types';
import type { VaultItem } from '@/features/lock/sealedSpace';

const av = (p: Partial<AvatarConfig>): AvatarConfig => ({ ...DEFAULT_AVATAR, ...p, accessories: { ...DEFAULT_AVATAR.accessories, ...p.accessories } });

const vibeOn = { enabledByMe: true, enabledByThem: true, theirAudience: 'friends' as const, mutedByThem: false };
const vibeOff = { enabledByMe: false, enabledByThem: false, theirAudience: 'friends' as const, mutedByThem: false };

export function sampleContacts(): Record<string, Contact> {
  const list: Contact[] = [
    { id: 'c_alex', username: 'alex.wav', displayName: 'Alex', alias: 'chaos', relationship: 'friend', vibe: vibeOn,
      bio: 'making beats nobody asked for',
      avatar: av({ hair: 'curls', hairColor: 7, skin: 3, outfit: 'jacket', outfitColor: 1, expression: 'smirk', glasses: 'round', accessories: { earrings: true } as AvatarConfig['accessories'] }) },
    { id: 'c_mira', username: 'mira_k', displayName: 'Mira', relationship: 'friend', vibe: { ...vibeOff, enabledByThem: true },
      bio: 'film photos + bad puns',
      avatar: av({ hair: 'long', hairColor: 0, skin: 6, outfit: 'saree', outfitColor: 3, expression: 'happy', accessories: { bindi: true, earrings: true } as AvatarConfig['accessories'] }) },
    { id: 'c_jun', username: 'jun.exe', displayName: 'Jun', alias: 'mystery', relationship: 'friend', vibe: vibeOn,
      avatar: av({ hair: 'bob', hairColor: 9, skin: 1, outfit: 'turtleneck', outfitColor: 5, expression: 'chill', eyes: 'sleepy', glasses: 'square' }) },
    { id: 'c_noor', username: 'noorlight', displayName: 'Noor', relationship: 'friend', vibe: vibeOn,
      avatar: av({ headwear: 'hijab', headwearColor: 1, hair: 'none', skin: 5, outfit: 'tee', outfitColor: 4, expression: 'laugh', face: 'oval' }) },
    { id: 'c_dev', username: 'devsingh', displayName: 'Dev', relationship: 'friend', vibe: vibeOff,
      avatar: av({ headwear: 'turban', headwearColor: 7, hair: 'none', facialHair: 'beard', hairColor: 0, skin: 7, outfit: 'kurta', outfitColor: 6, expression: 'happy', body: 'broad' }) },
    { id: 'c_sam', username: 'sam.otter', displayName: 'Sam', relationship: 'friend', vibe: vibeOn,
      avatar: av({ hair: 'buzz', hairColor: 4, skin: 9, outfit: 'hoodie', outfitColor: 2, wheelchair: true, expression: 'wink', accessories: { hearingAid: true } as AvatarConfig['accessories'] }) },
    { id: 'c_rin', username: 'rin.rin', displayName: 'Rin', relationship: 'none', vibe: vibeOff,
      avatar: av({ hair: 'bun', hairColor: 10, skin: 2, outfit: 'tee', outfitColor: 6, age: 'teen' }) },
  ];
  return Object.fromEntries(list.map((c) => [c.id, c]));
}

/** A tiny public "directory" for the prototype search. Exact-match only (anti-enumeration). */
export const SAMPLE_DIRECTORY = ['rin.rin', 'tofu.dreams', 'kai_m'];

const baseChat = (p: Partial<Chat> & Pick<Chat, 'id' | 'kind' | 'members'>): Chat => ({
  ttlMs: DEFAULT_TTL_MS, personality: 'midnight', font: 'inter', wallpaper: 'default', textSize: 1, effect: 'pop',
  locked: false, muted: false, unread: 0, ...p,
});

export function sampleChats(): Record<string, Chat> {
  const list: Chat[] = [
    baseChat({ id: 'ch_alex', kind: 'direct', members: ['c_alex'], personality: 'chaos', font: 'grotesk', unread: 2 }),
    baseChat({ id: 'ch_night', kind: 'group', members: ['c_mira', 'c_jun', 'c_noor', 'c_dev'], name: 'night shift ☾',
      description: 'post-midnight food committee', personality: 'nightbloom', admins: ['me'], unread: 5 }),
    baseChat({ id: 'ch_mira', kind: 'direct', members: ['c_mira'], personality: 'dreamy', font: 'dancing' }),
    baseChat({ id: 'ch_sam', kind: 'direct', members: ['c_sam'], personality: 'sunset', font: 'playfair', ttlMs: HOUR }),
    baseChat({ id: 'ch_jun', kind: 'direct', members: ['c_jun'], personality: 'cyber' }),
  ];
  return Object.fromEntries(list.map((c) => [c.id, c]));
}

export function sampleMessages(now: number): Record<string, Message[]> {
  let n = 0;
  const id = () => `seed_${n++}`;
  const t = (minsAgo: number) => now - minsAgo * MINUTE;
  const T = DEFAULT_TTL_MS;
  return {
    ch_alex: [
      { id: id(), chatId: 'ch_alex', from: 'c_alex', sentAt: t(300), ttlMs: T, kind: 'text', text: 'ok so the venue changed AGAIN' },
      { id: 'a_venue', chatId: 'ch_alex', from: 'c_alex', sentAt: t(299), ttlMs: T, kind: 'text', text: 'warehouse on 5th. doors at 10. bring earplugs i’m serious' },
      { id: id(), chatId: 'ch_alex', from: 'me', sentAt: t(240), ttlMs: T, kind: 'text', text: 'earplugs are for people who respect their future selves', replyTo: 'a_venue',
        reactions: { '💀': ['c_alex'] } },
      { id: id(), chatId: 'ch_alex', from: 'me', sentAt: t(239), ttlMs: T, kind: 'sticker', stickerId: 'no-thoughts' },
      { id: id(), chatId: 'ch_alex', from: 'c_alex', sentAt: t(90), ttlMs: T, kind: 'event', event: 'screenshot', text: 'chaos took a screenshot' },
      { id: id(), chatId: 'ch_alex', from: 'c_alex', sentAt: t(88), ttlMs: T, kind: 'text', text: 'for evidence. you said you’d dance' },
      { id: id(), chatId: 'ch_alex', from: 'c_alex', sentAt: t(12), ttlMs: T, kind: 'avatarSticker', expression: 'shocked', caption: 'u up??' },
      { id: id(), chatId: 'ch_alex', from: 'c_alex', sentAt: t(11), ttlMs: T, kind: 'text', text: 'leaving in 20, meet at the corner store' },
    ],
    ch_night: [
      { id: id(), chatId: 'ch_night', from: 'c_noor', sentAt: t(600), ttlMs: T, kind: 'event', event: 'timer', text: 'Group timer is 24 h' },
      { id: id(), chatId: 'ch_night', from: 'c_jun', sentAt: t(130), ttlMs: T, kind: 'text', text: 'who’s still awake' },
      { id: id(), chatId: 'ch_night', from: 'c_mira', sentAt: t(128), ttlMs: T, kind: 'text', text: 'me, editing 400 photos of one pigeon' },
      { id: id(), chatId: 'ch_night', from: 'c_dev', sentAt: t(126), ttlMs: T, kind: 'text', text: 'that pigeon deserves an agent', reactions: { '😂': ['c_noor', 'me'], '🕊️': ['c_mira'] } },
      { id: id(), chatId: 'ch_night', from: 'c_noor', sentAt: t(60), ttlMs: T, kind: 'poll', question: '2am food. where.',
        options: [
          { id: 'o1', label: 'dumpling place', votes: ['c_mira', 'c_jun'] },
          { id: 'o2', label: 'the 24h diner', votes: ['c_dev'] },
          { id: 'o3', label: 'instant noodles at mine', votes: [] },
        ] },
      { id: id(), chatId: 'ch_night', from: 'c_jun', sentAt: t(40), ttlMs: T, kind: 'sticker', stickerId: 'brb-vanishing' },
      { id: id(), chatId: 'ch_night', from: 'c_mira', sentAt: t(6), ttlMs: T, kind: 'text', text: 'dumplings winning. democracy has spoken 🥟' },
    ],
    ch_mira: [
      { id: id(), chatId: 'ch_mira', from: 'c_mira', sentAt: t(700), ttlMs: T, kind: 'text', text: 'developed the roll from saturday' },
      { id: id(), chatId: 'ch_mira', from: 'c_mira', sentAt: t(699), ttlMs: T, kind: 'text', text: 'you blinked in all of them. art.' },
      { id: id(), chatId: 'ch_mira', from: 'me', sentAt: t(650), ttlMs: T, kind: 'text', text: 'it’s called a signature look' },
    ],
    ch_sam: [
      { id: id(), chatId: 'ch_sam', from: 'c_sam', sentAt: t(50), ttlMs: HOUR, kind: 'text', text: 'this chat is on a 1 hour timer btw' },
      { id: id(), chatId: 'ch_sam', from: 'c_sam', sentAt: t(1), ttlMs: 2 * MINUTE, kind: 'text', text: 'and this one goes in 2 minutes. watch it ⏳' },
    ],
    ch_jun: [
      { id: id(), chatId: 'ch_jun', from: 'c_jun', sentAt: t(200), ttlMs: T, kind: 'text', text: 'the surprise party plan. don’t let Dev see this' },
      { id: id(), chatId: 'ch_jun', from: 'me', sentAt: t(190), ttlMs: T, kind: 'text', text: 'say less. i’ll lock this chat later' },
    ],
  };
}

export function sampleRequests(now: number): MessageRequest[] {
  return [
    { id: 'rq_1', text: 'hey!! saw your set at the open mic, wanna collab?', hasImage: true, receivedAt: now - 3 * HOUR,
      from: { id: 'c_tofu', username: 'tofu.dreams', displayName: 'Tofu', avatar: av({ hair: 'afro', hairColor: 0, skin: 10, outfit: 'tee', outfitColor: 2 }) } },
    { id: 'rq_2', text: 'FREE crypto giveaway 🚀🚀 click now', hasImage: false, receivedAt: now - 1 * HOUR,
      from: { id: 'c_promo', username: 'promo.bot.77', displayName: 'Prize Team', avatar: av({ hair: 'none', expression: 'chill', outfit: 'jacket' }) } },
  ];
}

export const sampleInvites = (now: number): GroupInvite[] => [
  { id: 'gi_1', groupName: 'film club (unhinged)', invitedBy: 'c_mira', members: 7, expiresAt: now + 22 * HOUR },
];

export const sampleNotes = (now: number): VaultNote[] => [
  { id: 'n1', title: 'gift ideas', body: 'Alex: in-ear monitors\nMira: 120 film, the expensive kind', createdAt: now - 48 * HOUR },
  { id: 'n2', title: 'lyrics draft — "static"', body: 'we talk in timers / every word on a fuse', createdAt: now - 5 * HOUR },
];

/** Starter notes for a new decoy Vault: ordinary, harmless content. */
export const decoyNotes = (now: number): VaultItem[] => sampleNotes(now).map((n) => ({ ...n, kind: 'note' as const }));
