import type { Message } from './types';
import { stickerById } from '@/features/stickers/stickers';

export function previewText(m: Message | undefined, nameOf: (id: string) => string): string {
  if (!m) return 'No messages. Everything here has faded.';
  const who = m.from === 'me' ? 'you: ' : '';
  switch (m.kind) {
    case 'text': return who + m.text;
    case 'sticker': return `${who}sticker · ${stickerById(m.stickerId)?.text.replace('\n', ' ') ?? ''}`;
    case 'avatarSticker': return `${who}SKY Self · ${m.caption}`;
    case 'gif': return `${who}GIF`;
    case 'video': return `${who}video · ${m.maxViews === 1 ? 'watch once' : `${Math.max(1, Math.round(m.ms / 1000))} s`}`;
    case 'file': return `${who}file · ${m.name}${m.maxViews === 1 ? ' · open once' : ''}`;
    case 'duo': return `${who}duo sticker · ${m.caption}`;
    case 'poll': return `poll · ${m.question}`;
    case 'vibe': return `${who}VIBE · ${m.pattern}`;
    case 'voice': return `${who}voice note · ${m.maxViews === 1 ? 'listen once' : `${Math.max(1, Math.round(m.ms / 1000))} s`}`;
    case 'image': return `${who}photo${m.maxViews ? ` · ${viewLabel(m.maxViews)}` : ''}`;
    case 'event': return m.text.replace(/^chaos/, nameOf(m.from));
  }
}

export const viewLabel = (n: number) => (n === 1 ? 'view once' : `${n} views`);
