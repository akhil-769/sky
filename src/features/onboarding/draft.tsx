import React, { createContext, useContext, useState } from 'react';
import { DEFAULT_AVATAR, type AvatarConfig } from '@/features/avatar/config';

export type Draft = { username: string; displayName: string; skyId: string; avatar: AvatarConfig; regLock: boolean };
type Ctx = { draft: Draft; set: (p: Partial<Draft>) => void };
const C = createContext<Ctx | null>(null);

/** Onboarding answers live here, in memory, until "Enter SKY". */
export function DraftProvider({ children }: { children: React.ReactNode }) {
  const [draft, setDraft] = useState<Draft>({ username: '', displayName: '', skyId: '', avatar: DEFAULT_AVATAR, regLock: false });
  return <C.Provider value={{ draft, set: (p) => setDraft((d) => ({ ...d, ...p })) }}>{children}</C.Provider>;
}
export function useDraft(): Ctx {
  const v = useContext(C);
  if (!v) throw new Error('useDraft outside DraftProvider');
  return v;
}

export const STEPS = ['username', 'identity', 'self', 'recovery', 'pin', 'ghost', 'theme'] as const;
