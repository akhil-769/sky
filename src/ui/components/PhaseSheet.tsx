import React, { createContext, useCallback, useContext, useState } from 'react';
import { Modal, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radius, space } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { Button } from './Button';
import { Tag } from './Controls';
import { T } from './T';

/**
 * Two kinds of short sheet:
 * - `planned` (the default): a feature that is designed but not built yet opens this
 *   instead of pretending to work, and says so. This is how SKY keeps "no dead
 *   buttons" without faking functionality.
 * - `notice`: an explanation or an error, about something that exists. No tag.
 */
export type PhaseInfo = { title: string; body: string; points?: string[]; kind?: 'planned' | 'notice'; phase?: number };
type Ctx = { show: (info: PhaseInfo) => void; sheet: (content: SheetContent) => void; close: () => void };
type SheetContent = { title: string; render: (close: () => void) => React.ReactNode };

const C = createContext<Ctx | null>(null);

export function SheetProvider({ children }: { children: React.ReactNode }) {
  const [info, setInfo] = useState<PhaseInfo | null>(null);
  const [custom, setCustom] = useState<SheetContent | null>(null);
  const close = useCallback(() => { setInfo(null); setCustom(null); }, []);
  const value = React.useMemo<Ctx>(() => ({ show: setInfo, sheet: setCustom, close }), [close]);
  return (
    <C.Provider value={value}>
      {children}
      <Sheet visible={!!info || !!custom} onClose={close}>
        {info ? <PhaseBody info={info} onClose={close} /> : custom ? (
          <View style={{ gap: space.l }}>
            <T v="h2">{custom.title}</T>
            {custom.render(close)}
          </View>
        ) : null}
      </Sheet>
    </C.Provider>
  );
}

function PhaseBody({ info, onClose }: { info: PhaseInfo; onClose: () => void }) {
  const { t } = useTheme();
  return (
    <View style={{ gap: space.l }}>
      {info.kind === 'notice' ? null : (
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <Tag kind="planned" text={info.phase ? `Phase ${info.phase}` : 'Planned'} />
          <T v="label" muted>Designed · not built yet</T>
        </View>
      )}
      <T v="h2">{info.title}</T>
      <T muted>{info.body}</T>
      {info.points?.map((p) => (
        <View key={p} style={{ flexDirection: 'row', gap: 10 }}>
          <T v="mono" color={t.accent2 === t.bg ? t.text : t.textMuted}>—</T>
          <T v="small" style={{ flex: 1 }}>{p}</T>
        </View>
      ))}
      <Button label="Got it" variant="ink" onPress={onClose} />
    </View>
  );
}

export function Sheet({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: React.ReactNode }) {
  const { t } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable accessibilityLabel="Close" style={{ flex: 1, backgroundColor: 'rgba(3,5,15,0.55)' }} onPress={onClose} />
      <View style={{ backgroundColor: t.surface, borderTopLeftRadius: radius.l, borderTopRightRadius: radius.l, padding: space.xl, paddingBottom: insets.bottom + space.xl, maxHeight: '85%' }}>
        <View style={{ alignSelf: 'center', width: 44, height: 5, borderRadius: 3, backgroundColor: t.line, marginBottom: space.l }} />
        {children}
      </View>
    </Modal>
  );
}

export function useSheet(): Ctx {
  const v = useContext(C);
  if (!v) throw new Error('useSheet outside SheetProvider');
  return v;
}
