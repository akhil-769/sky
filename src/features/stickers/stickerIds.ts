/** The built-in sticker ids, as plain data (checked against `STICKERS` by a test). */
export const STICKER_IDS: readonly string[] = ['brb-vanishing', 'no-thoughts', 'ghosted', 'say-less', 'its-giving', 'on-my-way', 'lowkey', 'iconic', 'gn', 'deleted'];
export const isStickerId = (x: unknown): x is string => typeof x === 'string' && STICKER_IDS.includes(x);
