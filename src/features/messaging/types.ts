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
  /** A one-off arrival animation (confetti, hearts). */
  fx?: 'confetti' | 'hearts';
  /** Real chats only, my messages: how far it got. Never shown unless Ghost Mode allows (`read`). */
  status?: MessageStatus;
  /** Groups, my messages: members who said they read it (only when I share too, ADR-035). */
  readBy?: Sender[];
};

export type VibeStatus = 'prototype-not-sent' | 'sending' | 'sent' | 'delivered' | 'failed' | 'received';

export type MessageStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

export type Message =
  | (Base & { kind: 'text'; text: string })
  | (Base & { kind: 'sticker'; stickerId: string })
  | (Base & { kind: 'avatarSticker'; expression: string; caption: string })
  | (Base & { kind: 'duo'; mine: string; yours: string; caption: string })
  /** `multi`: people may pick several options. Each person's vote replaces their last. */
  | (Base & { kind: 'poll'; question: string; options: { id: string; label: string; votes: Sender[] }[]; multi?: boolean })
  // A Remote VIBE. Real chats: `vibeId` is the server's; status is only ever what SKY
  // knows ("sent", "delivered" to their phone), never "vibrated". Demo chats: not sent.
  | (Base & { kind: 'vibe'; pattern: string; vibeStatus: VibeStatus; vibeId?: string; note?: string })
  // maxViews: a view limit the server counts. viewsLeft (received only): what the
  // server last said; 0 = used up, the content is gone from SKY.
  | (Base & { kind: 'voice'; blob: string; key: string; ms: number; maxViews?: number; viewsLeft?: number })
  | (Base & { kind: 'image'; blob: string; key: string; w: number; h: number; maxViews?: number; viewsLeft?: number })
  /** A document. maxViews 1 = open once; viewsLeft as for photos. */
  | (Base & { kind: 'file'; blob: string; key: string; name: string; mime: string; size: number; maxViews?: number; viewsLeft?: number })
  /** A video (ADR-034). maxViews 1 = watch once. */
  | (Base & { kind: 'video'; blob: string; key: string; w: number; h: number; ms: number; size: number; maxViews?: number; viewsLeft?: number })
  | (Base & { kind: 'gif'; blob: string; key: string; w: number; h: number; mime: 'image/gif' | 'image/webp' })
  | (Base & { kind: 'event'; event: 'screenshot' | 'timer' | 'joined' | 'keyChange'; text: string });

export type ChatKind = 'direct' | 'group';

export type Chat = {
  id: string;
  kind: ChatKind;
  /** Set for real, end-to-end encrypted chats: the peer's username. Unset = local prototype chat. */
  peer?: string;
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
  /** Real (MLS, end-to-end) groups only. Unset = local prototype group. */
  group?: GroupInfo;
};

export type GroupInfo = {
  id: string;
  role: 'admin' | 'member';
  approval: boolean;
  /** Disappearing timer in seconds (null = off). The server also drops queued messages then. */
  timerS: number | null;
  /** Waiting for an admin's phone to add this device to the group's encryption. */
  pending?: boolean;
  /** Removed, or I left: the chat stays readable until its messages expire, but is closed. */
  left?: boolean;
  /**
   * My choice for this group (off by default): send read receipts and typing, inside
   * MLS. Reciprocal: only while it's on do I see others' (ADR-035).
   */
  share?: boolean;
};
