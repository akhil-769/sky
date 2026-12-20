import type { MessageRequest } from '@/state/types';

/** On-device keyword/emoji filter for message requests. Returns the matching filter, if any. */
export function matchesFilter(r: MessageRequest, filters: string[]): string | null {
  const hay = `${r.text} ${r.from.username} ${r.from.displayName}`.toLowerCase();
  return filters.find((f) => f && hay.includes(f.toLowerCase())) ?? null;
}
