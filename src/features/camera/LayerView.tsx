import React, { useEffect } from 'react';
import { Text, View } from 'react-native';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { GestureDetector, usePanGesture, usePinchGesture, useRotationGesture, useSimultaneousGestures } from 'react-native-gesture-handler';
import { SkySelf } from '@/features/avatar/SkySelf';
import type { AvatarConfig } from '@/features/avatar/config';
import { StickerArt } from '@/features/stickers/stickers';
import type { Layer, LayerBase } from './layers';

/** Base sizes as fractions of the canvas width, so preview and capture match. */
export const layerSize = (l: Layer, w: number) => w * (l.type === 'avatar' ? 0.38 : l.type === 'sticker' ? 0.32 : 0.8) * (l.type === 'text' ? 1 : l.scale);

/**
 * One layer. Drag, pinch and twist together; the change is committed to the edit
 * (and its undo history) once every finger has lifted.
 */
export function LayerView({ l, w, h, me, selected, editable, onSelect, onCommit }: {
  l: Layer; w: number; h: number; me: AvatarConfig; selected: boolean; editable: boolean;
  onSelect: (id: string) => void; onCommit: (id: string, patch: Partial<LayerBase>) => void;
}) {
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const sc = useSharedValue(1);
  const rt = useSharedValue(0);
  const active = useSharedValue(0);
  useEffect(() => { tx.set(0); ty.set(0); sc.set(1); rt.set(0); }, [l.x, l.y, l.scale, l.rot, tx, ty, sc, rt]);

  const finish = (dx: number, dy: number, ds: number, dr: number) =>
    onCommit(l.id, { x: l.x + dx / w, y: l.y + dy / h, scale: l.scale * ds, rot: l.rot + (dr * 180) / Math.PI });
  const begin = () => { 'worklet'; active.set(active.get() + 1); if (active.get() === 1) runOnJS(onSelect)(l.id); };
  const end = () => { 'worklet'; active.set(Math.max(0, active.get() - 1)); if (active.get() === 0) runOnJS(finish)(tx.get(), ty.get(), sc.get(), rt.get()); };

  const pan = usePanGesture({ enabled: editable, onBegin: begin, onFinalize: end, onUpdate: (e) => { 'worklet'; tx.set(e.translationX); ty.set(e.translationY); } });
  const pinch = usePinchGesture({ enabled: editable, onBegin: begin, onFinalize: end, onUpdate: (e) => { 'worklet'; sc.set(e.scale); } });
  const rotate = useRotationGesture({ enabled: editable, onBegin: begin, onFinalize: end, onUpdate: (e) => { 'worklet'; rt.set(e.rotation); } });
  const all = useSimultaneousGestures(pan, pinch, rotate);

  const size = layerSize(l, w);
  const live = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value }, { translateY: ty.value },
      { rotate: `${l.rot + (rt.value * 180) / Math.PI}deg` },
      { scale: sc.value }, { scaleX: l.flip ? -1 : 1 },
    ],
  }));

  const content = l.type === 'avatar'
    ? <SkySelf config={me} size={size} framing="bust" expressionOverride={l.expression as AvatarConfig['expression']} shadow="rgba(0,0,0,0.35)" />
    : l.type === 'sticker'
      ? <StickerArt id={l.stickerId} size={size} />
      : <Text style={{ color: l.colour, fontSize: w * 0.075 * l.scale, fontWeight: '800', textAlign: 'center', textShadowColor: 'rgba(0,0,0,0.55)', textShadowRadius: 6 }}>{l.text}</Text>;

  const boxW = l.type === 'text' ? w * 0.8 : size;
  return (
    <GestureDetector gesture={all}>
      <Animated.View accessibilityLabel={`${l.type} layer${selected ? ', selected' : ''}`}
        style={[{ position: 'absolute', left: l.x * w - boxW / 2, top: l.y * h - (l.type === 'text' ? w * 0.06 * l.scale : size / 2), width: boxW, alignItems: 'center' }, live]}>
        <View style={{ borderWidth: selected && editable ? 1.5 : 0, borderColor: '#FFFFFFAA', borderStyle: 'dashed', borderRadius: 10, padding: selected && editable ? 2 : 3.5 }}>
          {content}
        </View>
      </Animated.View>
    </GestureDetector>
  );
}
