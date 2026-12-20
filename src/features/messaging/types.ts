import type { ChatFontId, WallpaperId } from '@/ui/theme/themes';

export type ContactId = string;
export type Sender = 'me' | ContactId;

type Base = {
  id: string;
  chatId: string;
  from: Sender;
  /** Original send time. Expiry always counts from here; reading never restarts it. */
  sentAt: number;
  ttlMs: number;
  replyTo?: string;
  reactions?: Record<string, Sender[]>;
  editedAt?: number;
};

export type Message =
  | (Base & { kind: 'text'; text: string })
  | (Base & { kind: 'sticker'; stickerId: string })
  | (Base & { kind: 'avatarSticker'; expression: string; caption: string })
  | (Base & { kind: 'poll'; question: string; options: { id: string; label: string; votes: Sender[] }[] })
  | (Base & { kind: 'vibe'; pattern: string; status: 'prototype-not-sent' })
  | (Base & { kind: 'event'; event: 'screenshot' | 'timer' | 'joined' | 'keyChange'; text: string });

export type ChatKind = 'direct' | 'group';

export type Chat = {
  id: string;
  kind: ChatKind;
  /** For direct chats: the contact. For groups: members (excluding me). */
  members: ContactId[];
  name?: string; // groups only
  description?: string;
  ttlMs: number;
  personality: string;
  font: ChatFontId;
  /** Background symbols. 'default' uses the personality's own wallpaper. */
  wallpaper: WallpaperId | 'default';
  textSize: 0 | 1 | 2 | 3;
  effect: 'none' | 'pop' | 'bounce';
  mineColor?: string;
  locked: boolean;
  muted: boolean;
  admins?: ContactId[] | ['me'];
  unread: number;
};
