import React from 'react';
import { View } from 'react-native';
import { T } from './T';
import { Press } from './Press';
import { useTheme } from '../theme/ThemeProvider';
import { APP_THEMES, type AppThemeId } from '../theme/themes';
import { radius } from '../theme/tokens';
import { useActions, useAppState } from '@/state/store';

/** Live theme picker: tapping a card re-themes the app immediately. */
export function ThemeCards() {
  const { t } = useTheme();
  const { settings } = useAppState();
  const { updateSettings } = useActions();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {(Object.keys(APP_THEMES) as AppThemeId[]).map((id) => {
        const th = APP_THEMES[id];
        const on = settings.theme === id;
        return (
          <Press key={id} onPress={() => updateSettings({ theme: id })} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${th.name} theme`}
            style={{ width: '47%', flexGrow: 1, borderRadius: radius.l, backgroundColor: th.bg, padding: 14, height: 168, justifyContent: 'space-between', borderWidth: 3, borderColor: on ? t.accent : th.line }}>
            <View style={{ gap: 6 }}>
              <View style={{ alignSelf: 'flex-start', backgroundColor: th.surfaceAlt, borderRadius: 12, borderBottomLeftRadius: 3, paddingHorizontal: 10, paddingVertical: 6 }}><T v="small" color={th.text}>u up?</T></View>
              <View style={{ alignSelf: 'flex-end', backgroundColor: th.accent2, borderRadius: 12, borderBottomRightRadius: 3, paddingHorizontal: 10, paddingVertical: 6 }}><T v="small" color={th.onAccent2}>always</T></View>
              <View style={{ width: 26, height: 6, borderRadius: 3, backgroundColor: th.accent }} />
            </View>
            <View>
              <T v="h3" color={th.text}>{th.name}</T>
              <T v="small" color={th.textMuted}>{th.tagline}</T>
            </View>
          </Press>
        );
      })}
    </View>
  );
}

