/**
 * Username rules. Validation here is for UX only; the server re-validates
 * every rule (server/src/username.rs) and never trusts the client.
 */
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;

const RESERVED = new Set([
  'sky', 'skyapp', 'admin', 'administrator', 'support', 'help', 'official',
  'security', 'root', 'system', 'moderator', 'mod', 'staff', 'team', 'null', 'undefined',
]);

export type UsernameResult =
  | { ok: true; normalized: string }
  | { ok: false; normalized: string; reason: string };

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@/, '').toLowerCase();
}

export function validateUsername(raw: string): UsernameResult {
  const normalized = normalizeUsername(raw);
  const fail = (reason: string): UsernameResult => ({ ok: false, normalized, reason });

  if (normalized.length < USERNAME_MIN) return fail(`At least ${USERNAME_MIN} characters`);
  if (normalized.length > USERNAME_MAX) return fail(`At most ${USERNAME_MAX} characters`);
  if (!/^[a-z0-9._]+$/.test(normalized)) return fail('Only a–z, 0–9, dot and underscore');
  if (!/^[a-z]/.test(normalized)) return fail('Start with a letter');
  if (/[._]$/.test(normalized)) return fail('Can’t end with a dot or underscore');
  if (/[._]{2}/.test(normalized)) return fail('No double dots or underscores');
  if (RESERVED.has(normalized.replace(/[._]/g, ''))) return fail('That name is reserved');
  return { ok: true, normalized };
}
