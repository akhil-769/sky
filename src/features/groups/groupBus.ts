/**
 * Between the 1:1 messenger (which owns the relay socket and the chat screen's send
 * actions) and the group engine: relay frames for groups go one way, chat sends for
 * group chats the other.
 */
import type { Wire } from '@/features/messaging/protocol';

export type GroupFrame =
  | { type: 'group'; id: string; group: string; kind: 'app' | 'commit' | 'welcome'; epoch: number; body: string; sent_at: number; expires_at: number }
  | { type: 'group_event'; group: string }
  | { type: 'group_invite' }
  | { type: 'online' };

type Sender = (chatId: string, wire: Wire, trackId?: string) => void;

let viewing: string | null = null;

/** The chat open on screen (its arrivals don't count as unread). */
export function setViewingChat(id: string | null) {
  viewing = id;
}

export function viewingChat(): string | null {
  return viewing;
}

let frameListener: ((f: GroupFrame) => void) | null = null;
let sender: Sender | null = null;

export function onGroupFrame(fn: ((f: GroupFrame) => void) | null) {
  frameListener = fn;
}

export function emitGroupFrame(f: GroupFrame) {
  frameListener?.(f);
}

export function setGroupSender(fn: Sender | null) {
  sender = fn;
}

/** False when no group engine is running (then the send is marked failed). */
export function sendToGroup(chatId: string, wire: Wire, trackId?: string): boolean {
  if (!sender) return false;
  sender(chatId, wire, trackId);
  return true;
}
