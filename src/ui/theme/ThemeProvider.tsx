import React, { createContext, useContext, useMemo } from 'react';
import { useReducedMotion } from 'react-native-reanimated';
import { useAppState } from '@/state/store';
import { APP_THEMES, type AppTheme } from './themes';
import type { DisplayFontId } from './tokens';

type ThemeCtx = { t: AppTheme; reduceMotion: boolean; textScale: number; effects: boolean; displayFont: DisplayFontId; cursive: boolean };
const Ctx = createContext<ThemeCtx | null>(null);

export const TEXT_SCALES = [0.9, 1, 1.12, 1.25] as const;

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { settings } = useAppState();
  const systemReduce = useReducedMotion();
  const value = useMemo<ThemeCtx>(() => {
    const reduceMotion = settings.reduceMotion === 'system' ? systemReduce : settings.reduceMotion === 'on';
    return { t: APP_THEMES[settings.theme], reduceMotion, textScale: TEXT_SCALES[settings.textScale], effects: settings.effects && !reduceMotion, displayFont: settings.displayFont, cursive: settings.cursive };
  }, [settings.cursive, settings.displayFont, settings.theme, settings.reduceMotion, settings.textScale, settings.effects, systemReduce]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTheme(): ThemeCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useTheme outside ThemeProvider');
  return v;
}
