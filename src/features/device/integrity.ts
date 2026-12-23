/**
 * Device integrity (ADR-027): heuristic signs of a rooted or jailbroken phone, or a
 * hooking tool in SKY's process. SKY never blocks on them: they are easy to hide from
 * and sometimes wrong. They exist so an honest user learns that apps with root access
 * can read SKY's data while it's unlocked. Nothing is sent anywhere.
 */
import { requireOptionalNativeModule } from 'expo';

type SkyDevice = { integritySignals(): Promise<string[]>; excludeFromBackup(path: string): Promise<boolean> | boolean };

export type Integrity =
  | { state: 'clear' }
  | { state: 'warning'; signals: string[]; title: string; body: string }
  | { state: 'unknown' };

const KNOWN: Record<string, string> = {
  su_binary: 'a root (su) binary',
  magisk: 'Magisk',
  test_keys: 'a system signed with test keys',
  debug_build: 'a debug build of Android',
  jailbreak_files: 'jailbreak files',
  sandbox_escape: 'apps can write outside their sandbox',
  hooking_framework: 'a hooking tool (Frida, Xposed or Substrate) inside SKY',
};

/** Pure: what to tell the person, from the native signals. Unknown names are ignored. */
export function summarise(signals: readonly unknown[] | null | undefined): Integrity {
  if (!Array.isArray(signals)) return { state: 'unknown' };
  const found = [...new Set(signals.filter((s): s is string => typeof s === 'string' && s in KNOWN))];
  if (found.length === 0) return { state: 'clear' };
  const hooked = found.includes('hooking_framework');
  return {
    state: 'warning',
    signals: found,
    title: hooked ? 'Something is hooked into SKY' : 'This phone looks rooted or jailbroken',
    body: `SKY found ${found.map((s) => KNOWN[s]).join(', ')}. SKY still works, and your messages are still `
      + 'end-to-end encrypted on the way. But on a phone like this, other apps with root access can read '
      + 'SKY’s data while it’s unlocked, and change what SKY shows you. These checks are hints, not proof.',
  };
}

function native(): SkyDevice | null {
  return requireOptionalNativeModule<SkyDevice>('SkyDevice');
}

/** Reads the signals once; 'unknown' where the module isn't built in (web, Expo Go). */
export async function checkIntegrity(): Promise<Integrity> {
  const m = native();
  if (!m) return { state: 'unknown' };
  try {
    return summarise(await m.integritySignals());
  } catch {
    return { state: 'unknown' };
  }
}

/** iOS: keeps a path (the database directory) out of iCloud and Finder backups. */
export async function excludeFromBackup(path: string): Promise<boolean> {
  const m = native();
  if (!m) return false;
  try {
    return (await m.excludeFromBackup(path)) === true;
  } catch {
    return false;
  }
}
