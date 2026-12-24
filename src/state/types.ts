import type { Space } from '@/features/lock/lockKeys';
import type { VaultItem } from '@/features/lock/sealedSpace';
import type { AvatarConfig } from '@/features/avatar/config';
import type { GhostPrefs } from '@/features/ghost/policy';
import type { Chat, ContactId, Message } from '@/features/messaging/types';
import type { VibeAudience } from '@/features/vibe/patterns';
import type { AppThemeId } from '@/ui/theme/themes';
import type { DisplayFontId } from '@/ui/theme/tokens';

export type StickerRef = { kind: 'sticker'; id: string } | { kind: 'self'; expression: string };

export type Contact = {
  id: ContactId;
  username: string;
  displayName: string;
  /** Alias Mode: a private name only I can see. Never sent to them. */
  alias?: string;
  /** Duo stickers need both: `mine` is my choice (synced to my devices), `theirs` what they told me. */
  duo?: { mine: boolean; theirs: boolean };
  /** Alias Mode: a picture only I see (small JPEG data URI). Stays on this phone. */
  picture?: string;
  avatar: AvatarConfig;
  bio?: string;
  relationship: 'friend' | 'requested' | 'none';
  vibe: { enabledByMe: boolean; enabledByThem: boolean; theirAudience: VibeAudience; mutedByThem: boolean };
};

export type MessageRequest = {
  id: string;
  from: Omit<Contact, 'relationship' | 'vibe'>;
  text: string;
  hasImage: boolean;
  receivedAt: number;
};

export type GroupInvite = { id: string; groupName: string; invitedBy: ContactId; members: number; expiresAt: number };

export type VaultNote = { id: string; title: string; body: string; createdAt: number };

export type AutoDelete = 'off' | '30d' | '90d' | '6m' | '1y';

export type Settings = {
  theme: AppThemeId;
  displayFont: DisplayFontId;
  /** Handwritten fonts for all text, not just headlines. On by default; off for plain, maximally readable text. */
  cursive: boolean;
  textScale: 0 | 1 | 2 | 3;
  reduceMotion: 'system' | 'on' | 'off';
  effects: boolean;
  discoverable: boolean;
  groupInvitesFromStrangers: boolean;
  vibeAudience: VibeAudience;
  autoDelete: AutoDelete;
  requestFilters: string[];
  strangersSee: { displayName: boolean; avatar: boolean; bio: boolean };
};

export type Me = {
  username: string;
  displayName: string;
  skyId: string;
  avatar: AvatarConfig;
  useAvatarAsPhoto: boolean;
  bio: string;
  status: string;
  registrationLock: boolean;
};

export type State = {
  onboarded: boolean;
  /** What the encrypted database held is back in memory (or there was nothing to read). Never saved. */
  restored: boolean;
  me: Me;
  settings: Settings;
  ghost: GhostPrefs;
  contacts: Record<ContactId, Contact>;
  chats: Record<string, Chat>;
  messages: Record<string, Message[]>;
  requests: MessageRequest[];
  groupInvites: GroupInvite[];
  blocked: { id: string; username: string }[];
  /** The open space's Vault (real or decoy); empty while locked. */
  vault: { items: VaultItem[] };
  savedLooks: AvatarConfig[];
  /** Sticker library on this phone: recently sent and favourites. */
  stickerLib: { recent: StickerRef[]; favs: StickerRef[] };
  lastVibeAt: Record<ContactId, number>;
  /**
   * Chat lock, Vault and decoy PIN (src/features/lock). `open`: which space is
   * unlocked and loaded into memory (its locked chats and Vault). `mode`: what the
   * whole app shows; 'decoy' after the decoy PIN at the app lock screen.
   * `lockedIds`: which chats are locked, and in which space (saved, so arrivals
   * for a locked chat are sealed away instead of opening a new chat).
   */
  lock: { open: Space | null; mode: Space; lockedIds: Record<string, Space>; appLocked: boolean };
};
