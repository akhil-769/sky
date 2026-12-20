import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import { secureRandomBytes } from '@/lib/random';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius, space } from '@/ui/theme/tokens';
import { T } from '@/ui/components/T';
import { Press } from '@/ui/components/Press';
import { IconButton } from '@/ui/components/Button';
import { Toggle } from '@/ui/components/Controls';
import { AVATAR_OPTIONS, HAIR_COLORS, OUTFIT_COLORS, SKIN_TONES, randomizeAvatar, type AvatarConfig, type AvatarOptionKey } from './config';
import { SkySelf } from './SkySelf';

type Cat =
  | { id: string; label: string; kind: 'option'; key: AvatarOptionKey; frame: 'head' | 'bust' }
  | { id: string; label: string; kind: 'swatch'; key: 'skin' | 'hairColor' | 'outfitColor' | 'headwearColor'; colors: readonly string[] }
  | { id: string; label: string; kind: 'extras' };

const CATS: Cat[] = [
  { id: 'face', label: 'Face', kind: 'option', key: 'face', frame: 'head' },
  { id: 'skin', label: 'Skin', kind: 'swatch', key: 'skin', colors: SKIN_TONES },
  { id: 'eyes', label: 'Eyes', kind: 'option', key: 'eyes', frame: 'head' },
  { id: 'brows', label: 'Brows', kind: 'option', key: 'brows', frame: 'head' },
  { id: 'nose', label: 'Nose', kind: 'option', key: 'nose', frame: 'head' },
  { id: 'mood', label: 'Mood', kind: 'option', key: 'expression', frame: 'head' },
  { id: 'hair', label: 'Hair', kind: 'option', key: 'hair', frame: 'head' },
  { id: 'hairColor', label: 'Hair colour', kind: 'swatch', key: 'hairColor', colors: HAIR_COLORS },
  { id: 'facialHair', label: 'Facial hair', kind: 'option', key: 'facialHair', frame: 'head' },
  { id: 'glasses', label: 'Glasses', kind: 'option', key: 'glasses', frame: 'head' },
  { id: 'headwear', label: 'Headwear', kind: 'option', key: 'headwear', frame: 'head' },
  { id: 'headwearColor', label: 'Headwear colour', kind: 'swatch', key: 'headwearColor', colors: OUTFIT_COLORS },
  { id: 'outfit', label: 'Outfit', kind: 'option', key: 'outfit', frame: 'bust' },
  { id: 'outfitColor', label: 'Outfit colour', kind: 'swatch', key: 'outfitColor', colors: OUTFIT_COLORS },
  { id: 'body', label: 'Body', kind: 'option', key: 'body', frame: 'bust' },
  { id: 'age', label: 'Age', kind: 'option', key: 'age', frame: 'head' },
  { id: 'pose', label: 'Pose', kind: 'option', key: 'pose', frame: 'bust' },
  { id: 'extras', label: 'Access & extras', kind: 'extras' },
];

const nice = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function AvatarCreator({ value, onChange, stageColor }: { value: AvatarConfig; onChange: (c: AvatarConfig) => void; stageColor?: string }) {
  const { t, reduceMotion } = useTheme();
  const [cat, setCat] = useState<Cat>(CATS[0]!);
  const [past, setPast] = useState<AvatarConfig[]>([]);
  const [future, setFuture] = useState<AvatarConfig[]>([]);

  const commit = (next: AvatarConfig) => { setPast((p) => [...p.slice(-30), value]); setFuture([]); onChange(next); };
  const undo = () => { const prev = past[past.length - 1]; if (!prev) return; setPast(past.slice(0, -1)); setFuture((f) => [value, ...f]); onChange(prev); };
  const redo = () => { const next = future[0]; if (!next) return; setFuture(future.slice(1)); setPast((p) => [...p, value]); onChange(next); };

  // gentle idle float for the preview
  const y = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) { y.value = 0; return; }
    y.value = withRepeat(withSequence(withTiming(-6, { duration: 1400, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: 1400, easing: Easing.inOut(Easing.sin) })), -1);
  }, [reduceMotion, y]);
  const floatStyle = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));

  const visibleCats = useMemo(() => CATS.filter((c) => !(c.id === 'headwearColor' && value.headwear === 'none')), [value.headwear]);

  return (
    <View style={{ gap: space.l }}>
      <View style={{ backgroundColor: stageColor ?? t.accent2, borderRadius: radius.l, height: 270, alignItems: 'center', justifyContent: 'flex-end', overflow: 'hidden' }}>
        <View style={{ position: 'absolute', top: 18, left: 18 }}>
          <T v="label" color={t.onAccent2}>SKY Self · preview</T>
        </View>
        <Animated.View style={floatStyle}><SkySelf config={value} size={220} /></Animated.View>
        <View style={{ position: 'absolute', right: 10, top: 10, gap: 6 }}>
          <IconButton name="undo" label="Undo" onPress={undo} color={past.length ? t.onAccent2 : t.onAccent2 + '55'} bg="#0000001F" />
          <IconButton name="redo" label="Redo" onPress={redo} color={future.length ? t.onAccent2 : t.onAccent2 + '55'} bg="#0000001F" />
          <IconButton name="dice" label="Randomise look" onPress={() => commit(randomizeAvatar(value, secureRandomBytes))} color={t.onAccent2} bg="#0000001F" />
        </View>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        {visibleCats.map((c) => {
          const on = c.id === cat.id;
          return (
            <Press key={c.id} onPress={() => setCat(c)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={c.label}
              style={{ paddingHorizontal: 14, height: 36, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: on ? t.text : t.surfaceAlt }}>
              <T v="mono" color={on ? t.bg : t.text}>{c.label}</T>
            </Press>
          );
        })}
      </ScrollView>

      {cat.kind === 'option' ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {(AVATAR_OPTIONS[cat.key] as readonly string[]).map((opt) => {
            const on = value[cat.key] === opt;
            const preview = { ...value, [cat.key]: opt } as AvatarConfig;
            return (
              <Press key={opt} onPress={() => commit(preview)} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${cat.label}: ${opt}`}
                style={{ width: 92, alignItems: 'center', paddingVertical: 8, borderRadius: radius.m, backgroundColor: t.surface, borderWidth: 2, borderColor: on ? t.accent : 'transparent' }}>
                <SkySelf config={preview} size={cat.frame === 'head' ? 64 : 58} framing={cat.frame} shadow="transparent" />
                <T v="small" style={{ marginTop: 4 }}>{nice(opt)}</T>
              </Press>
            );
          })}
        </View>
      ) : cat.kind === 'swatch' ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {cat.colors.map((col, i) => {
            const on = value[cat.key] === i;
            return (
              <Press key={col} onPress={() => commit({ ...value, [cat.key]: i })} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${cat.label} ${i + 1}`}
                style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: col, borderWidth: on ? 4 : 1.5, borderColor: on ? t.accent : t.line }} />
            );
          })}
        </View>
      ) : (
        <View style={{ gap: 4 }}>
          {([
            ['wheelchair', 'Wheelchair'], ['hearingAid', 'Hearing aid'], ['bindi', 'Bindi'], ['earrings', 'Earrings'], ['freckles', 'Freckles'],
          ] as const).map(([k, label]) => {
            const v = k === 'wheelchair' ? value.wheelchair : value.accessories[k];
            return (
              <View key={k} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, borderBottomWidth: 1, borderColor: t.line }}>
                <T v="bodyStrong">{label}</T>
                <Toggle label={label} value={v} onChange={(nv) => commit(k === 'wheelchair' ? { ...value, wheelchair: nv } : { ...value, accessories: { ...value.accessories, [k]: nv } })} />
              </View>
            );
          })}
          <T v="small" muted style={{ marginTop: 8 }}>Randomise never changes religious headwear, mobility or hearing choices.</T>
        </View>
      )}
    </View>
  );
}
