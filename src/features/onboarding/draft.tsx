import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { DEFAULT_AVATAR, type AvatarConfig } from '@/features/avatar/config';
import type { DeviceKey } from '@/features/identity/deviceKey';

/**
 * Onboarding answers, in memory only, until the account is registered.
 * Only the recovery key's verifier is kept, never the key itself, and only the
 * PIN's Argon2id verifier, never the PIN.
 */
export type Draft = {
  username: string;
  displayName: string;
  avatar: AvatarConfig;
  key: DeviceKey | null;
  recoveryVerifier: Uint8Array | null;
  regLock: { salt: Uint8Array; verifier: Uint8Array } | null;
};
type Ctx = { draft: Draft; set: (p: Partial<Draft>) => void };
const C = createContext<Ctx | null>(null);

export function DraftProvider({ children }: { children: React.ReactNode }) {
  const [draft, setDraft] = useState<Draft>({ username: '', displayName: '', avatar: DEFAULT_AVATAR, key: null, recoveryVerifier: null, regLock: null });
  const set = useCallback((p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p })), []);
  const value = useMemo(() => ({ draft, set }), [draft, set]);
  return <C.Provider value={value}>{children}</C.Provider>;
}
export function useDraft(): Ctx {
  const v = useContext(C);
  if (!v) throw new Error('useDraft outside DraftProvider');
  return v;
}

export const STEPS = ['username', 'identity', 'self', 'recovery', 'pin', 'ghost', 'theme'] as const;
