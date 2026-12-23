import React, { useCallback, useRef, useState } from 'react';
import { Image, Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import Svg, { Path } from 'react-native-svg';
import { captureRef } from 'react-native-view-shot';
import { useAppState } from '@/state/store';
import { useMessenger } from '@/features/messaging/MessengerProvider';
import { VIEW_LIMITS, type ViewLimit } from '@/features/messaging/protocol';
import { viewLabel } from '@/features/messaging/preview';
import { pickPhoto, prepareCaptured, prepareUri, type PreparedPhoto } from '@/features/media/photo';
import { toDataUri } from '@/features/media/mediaMemory';
import { AVATAR_OPTIONS } from '@/features/avatar/config';
import { STICKERS, StickerArt } from '@/features/stickers/stickers';
import { LayerView } from '@/features/camera/LayerView';
import { EMPTY, PRESETS, addLayer, amend, addStroke, applyPreset, commit, removeLayer, strokePath, toFront, undo, updateLayer, type History, type Preset, type Stroke } from '@/features/camera/layers';
import { Button, IconButton } from '@/ui/components/Button';
import { Field, Row } from '@/ui/components/Controls';
import { useSheet } from '@/ui/components/PhaseSheet';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import { palette } from '@/ui/theme/tokens';

const INK = ['#FFFFFF', palette.lime, palette.pink, palette.electric, palette.sunset, '#0B0D17'];
let seq = 0;
const nid = () => `l${Date.now().toString(36)}${(seq++).toString(36)}`;

/**
 * SKY Camera: take a photo (camera asked for only here, after SKY explains why)
 * or pick one (no permission), then add your SKY Self, stickers, text and doodles.
 * The result is flattened in memory, stripped of metadata and sent like any photo:
 * end to end encrypted, with the chat's expiry and an optional view limit.
 */
export default function SkyCamera() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const state = useAppState();
  const msgr = useMessenger();
  const sheet = useSheet();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [perm, requestPerm] = useCameraPermissions();
  const [step, setStep] = useState<'source' | 'explain' | 'camera' | 'edit'>('source');
  const [photo, setPhoto] = useState<(PreparedPhoto & { uri: string }) | null>(null);
  const [hist, setHist] = useState<History>({ past: [], now: EMPTY });
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<'move' | 'draw'>('move');
  const [ink, setInk] = useState(INK[1]!);
  const [drawing, setDrawing] = useState<Stroke | null>(null);
  const [facing, setFacing] = useState<'back' | 'front'>('back');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cam = useRef<CameraView>(null);
  const canvas = useRef<React.ComponentRef<typeof View>>(null);
  const chat = state.chats[id];

  // Canvas: the photo fitted to the screen.
  const ratio = photo ? photo.w / photo.h : 3 / 4;
  const maxH = height - insets.top - insets.bottom - 230;
  const cw = Math.min(width, maxH * ratio);
  const ch = cw / ratio;
  const edit = hist.now;
  const set = useCallback((f: (e: typeof EMPTY) => typeof EMPTY) => setHist((h) => commit(h, f(h.now))), []);
  const selected = edit.layers.find((l) => l.id === sel);

  const adoptPhoto = (p: PreparedPhoto) => { setPhoto({ ...p, uri: toDataUri(p.bytes) }); setStep('edit'); };
  const fromPicker = async () => {
    setError(null);
    try { const p = await pickPhoto(); if (p) adoptPhoto(p); } catch { setError('That photo couldn’t be used. Try another.'); }
  };
  const allowCamera = async () => {
    const p = perm?.granted ? perm : await requestPerm();
    if (p.granted) setStep('camera');
    else { setStep('source'); setError('Camera is off for SKY. You can still pick a photo, or allow the camera in system settings.'); }
  };
  const shoot = async () => {
    if (!cam.current || busy) return;
    setBusy('Taking photo…');
    try {
      const shot = await cam.current.takePictureAsync({ quality: 0.9, exif: false });
      if (!shot?.uri) throw new Error('no_photo');
      adoptPhoto(await prepareUri(shot.uri, shot.width, shot.height));
    } catch {
      setError('Couldn’t take the photo. Try again.');
    } finally { setBusy(null); }
  };

  // Doodles: plain JS touch tracking, points stored as canvas fractions.
  const at = (e: { nativeEvent: { locationX: number; locationY: number } }) => ({ x: e.nativeEvent.locationX / cw, y: e.nativeEvent.locationY / ch });
  const drawHandlers = {
    onStartShouldSetResponder: () => true,
    onResponderGrant: (e: { nativeEvent: { locationX: number; locationY: number } }) => setDrawing({ colour: ink, width: 5, points: [at(e)] }),
    onResponderMove: (e: { nativeEvent: { locationX: number; locationY: number } }) => setDrawing((d) => (d && d.points.length < 400 ? { ...d, points: [...d.points, at(e)] } : d)),
    onResponderRelease: () => { if (drawing) setHist((h) => commit(h, addStroke(h.now, drawing))); setDrawing(null); },
  };

  const addText = () => sheet.sheet({
    title: 'Add text',
    render: (close) => <TextEntry onDone={(text) => { close(); if (text.trim()) { const lid = nid(); set((e) => addLayer(e, { type: 'text', text: text.trim(), colour: ink }, lid)); setSel(lid); } }} />,
  });
  const addSelf = () => { const lid = nid(); set((e) => addLayer(e, { type: 'avatar', expression: 'happy', ...PRESETS['bottom-right'] }, lid)); setSel(lid); setMode('move'); };
  const addSticker = () => sheet.sheet({
    title: 'Add a sticker',
    render: (close) => (
      <ScrollView contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }} style={{ maxHeight: 420 }}>
        {STICKERS.map((s) => (
          <Press key={s.id} onPress={() => { close(); const lid = nid(); set((e) => addLayer(e, { type: 'sticker', stickerId: s.id }, lid)); setSel(lid); setMode('move'); }} accessibilityLabel={`Add sticker ${s.text}`} style={{ width: '48%', alignItems: 'center', paddingVertical: 6 }}>
            <StickerArt id={s.id} size={120} />
          </Press>
        ))}
      </ScrollView>
    ),
  });

  const send = () => sheet.sheet({
    title: 'Send photo',
    render: (close) => (
      <View style={{ gap: 10 }}>
        {VIEW_LIMITS.map((v) => <Row key={v} label={v === 1 ? 'View once' : viewLabel(v)} onPress={() => { close(); setTimeout(() => finish(v), 300); }} />)}
        <Row label="Until it expires" onPress={() => { close(); setTimeout(() => finish(), 300); }} />
      </View>
    ),
  });
  const finish = async (views?: ViewLimit) => {
    if (!photo || !canvas.current) return;
    setSel(null);
    setBusy('Encrypting and sending…');
    try {
      await new Promise((r) => setTimeout(r, 60)); // let the selection outline disappear
      const scale = Math.min(1, 2048 / Math.max(photo.w, photo.h));
      const w = Math.round(photo.w * scale); const h = Math.round(photo.h * scale);
      // In memory only: base64 straight back, no temporary file.
      const b64 = await captureRef(canvas, { format: 'jpg', quality: 0.85, result: 'base64', width: w, height: h });
      await msgr.sendImage(id, prepareCaptured(b64, w, h), views);
      router.back();
    } catch (e) {
      setError(e instanceof Error && e.message === 'photo_too_big' ? 'It’s too large to send.' : 'Couldn’t send it. Check your connection and try again.');
    } finally { setBusy(null); }
  };

  if (!chat?.peer && !(chat?.group && !chat.group.left && !chat.group.pending)) {
    return <View style={{ flex: 1, backgroundColor: '#000', padding: 24, paddingTop: insets.top + 24 }}><T color="#fff">SKY Camera works in real chats.</T><Button label="Back" onPress={() => router.back()} /></View>;
  }

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <StatusBar style="light" />
      <View style={{ paddingTop: insets.top + 6, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <IconButton name="close" label="Close SKY Camera" color="#fff" onPress={() => router.back()} />
        <T v="mono" color="#FFFFFFCC" style={{ flex: 1 }}>SKY Camera</T>
        {step === 'edit' ? <>
          <IconButton name="undo" label="Undo" color={hist.past.length ? '#fff' : '#FFFFFF44'} onPress={() => setHist(undo)} />
          <Button label="Send" size="m" icon="send" onPress={send} disabled={!!busy} />
        </> : null}
      </View>

      {step === 'source' ? (
        <View style={{ flex: 1, padding: 24, justifyContent: 'center', gap: 14 }}>
          <T v="h1" color="#fff">Make it yours.</T>
          <T color="#FFFFFFAA">Add your SKY Self, stickers, text and doodles to a photo. It’s sent end to end encrypted, with the chat’s timer.</T>
          {Platform.OS !== 'web' ? <Button label="Take a photo" icon="camera" full onPress={() => (perm?.granted ? setStep('camera') : setStep('explain'))} /> : null}
          <Button label="Choose a photo" variant="ghost" icon="image" full onPress={fromPicker} />
          <T v="small" color="#FFFFFF88">Choosing a photo needs no permission: SKY gets only the one you pick.</T>
          {error ? <T v="small" color={palette.pink}>{error}</T> : null}
        </View>
      ) : step === 'explain' ? (
        <View style={{ flex: 1, padding: 24, justifyContent: 'center', gap: 14 }}>
          <T v="h2" color="#fff">Camera, only while this is open.</T>
          <T color="#FFFFFFAA">SKY uses the camera only on this screen, to take the photo you’re about to edit. Never in the background, nothing recorded until you tap the shutter. Your phone will ask next.</T>
          <Button label="Continue" full onPress={allowCamera} />
          <Button label="Pick a photo instead" variant="ghost" full onPress={() => { setStep('source'); fromPicker(); }} />
        </View>
      ) : step === 'camera' ? (
        <View style={{ flex: 1 }}>
          <CameraView ref={cam} style={{ flex: 1 }} facing={facing} />
          <View style={{ position: 'absolute', bottom: insets.bottom + 24, left: 0, right: 0, flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center' }}>
            <Button label="Photos" size="m" variant="ghost" onPress={fromPicker} />
            <Press onPress={shoot} accessibilityLabel="Take photo" style={{ width: 76, height: 76, borderRadius: 38, borderWidth: 5, borderColor: '#fff', backgroundColor: busy ? '#FFFFFF55' : 'transparent' }} />
            <Button label="Flip" size="m" variant="ghost" onPress={() => setFacing((f) => (f === 'back' ? 'front' : 'back'))} />
          </View>
        </View>
      ) : photo ? (
        <View style={{ flex: 1 }}>
          <View style={{ alignItems: 'center', marginTop: 8 }}>
            <View ref={canvas} collapsable={false} style={{ width: cw, height: ch, backgroundColor: '#111', overflow: 'hidden' }}>
              <Image source={{ uri: photo.uri }} style={{ width: cw, height: ch }} accessibilityLabel="Your photo" />
              <Svg width={cw} height={ch} style={{ position: 'absolute', left: 0, top: 0 }} pointerEvents="none">
                {[...edit.strokes, ...(drawing ? [drawing] : [])].map((s, i) => <Path key={i} d={strokePath(s, cw, ch)} stroke={s.colour} strokeWidth={s.width} strokeLinecap="round" strokeLinejoin="round" fill="none" />)}
              </Svg>
              {edit.layers.map((l) => (
                <LayerView key={l.id} l={l} w={cw} h={ch} me={state.me.avatar} selected={l.id === sel} editable={mode === 'move'}
                  onSelect={(lid) => { setSel(lid); setHist((h) => amend(h, toFront(h.now, lid))); }} onCommit={(lid, patch) => set((e) => updateLayer(e, lid, patch))} />
              ))}
              {mode === 'draw' ? <View {...drawHandlers} style={{ position: 'absolute', left: 0, top: 0, width: cw, height: ch }} accessibilityLabel="Drawing area" /> : null}
            </View>
          </View>
          <View style={{ padding: 12, gap: 10 }}>
            {selected && mode === 'move' ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
                <Chip label="Smaller" onPress={() => set((e) => updateLayer(e, selected.id, { scale: selected.scale / 1.2 }))} />
                <Chip label="Bigger" onPress={() => set((e) => updateLayer(e, selected.id, { scale: selected.scale * 1.2 }))} />
                <Chip label="Rotate" onPress={() => set((e) => updateLayer(e, selected.id, { rot: selected.rot + 15 }))} />
                <Chip label="Flip" onPress={() => set((e) => updateLayer(e, selected.id, { flip: !selected.flip }))} />
                {selected.type === 'avatar' ? <>
                  <Chip label="Mood" onPress={() => { const ex = AVATAR_OPTIONS.expression; set((e) => updateLayer(e, selected.id, { expression: ex[(ex.indexOf(selected.expression as never) + 1) % ex.length] })); }} />
                  {(Object.keys(PRESETS) as Preset[]).map((p) => <Chip key={p} label={p.replace('-', ' ')} onPress={() => set((e) => applyPreset(e, selected.id, p))} />)}
                </> : null}
                <Chip label="Remove" danger onPress={() => { set((e) => removeLayer(e, selected.id)); setSel(null); }} />
              </ScrollView>
            ) : null}
            {mode === 'draw' ? (
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                {INK.map((c) => <Press key={c} onPress={() => setInk(c)} accessibilityLabel={`Ink ${c}`} accessibilityState={{ selected: ink === c }} style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: c, borderWidth: ink === c ? 3 : 1, borderColor: '#fff' }} />)}
              </View>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              <Chip label="+ SKY Self" onPress={addSelf} />
              <Chip label="+ Sticker" onPress={addSticker} />
              <Chip label="+ Text" onPress={addText} />
              <Chip label={mode === 'draw' ? 'Done drawing' : 'Doodle'} active={mode === 'draw'} onPress={() => { setMode((m) => (m === 'draw' ? 'move' : 'draw')); setSel(null); }} />
            </View>
            {busy ? <T v="small" color="#FFFFFFAA">{busy}</T> : null}
            {error ? <T v="small" color={palette.pink}>{error}</T> : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function Chip({ label, onPress, active, danger }: { label: string; onPress: () => void; active?: boolean; danger?: boolean }) {
  return (
    <Press onPress={onPress} accessibilityLabel={label} style={{ paddingHorizontal: 14, height: 36, borderRadius: 18, justifyContent: 'center', backgroundColor: active ? palette.lime : danger ? '#FF4D5E33' : '#FFFFFF1F' }}>
      <T v="mono" color={active ? '#0B0D17' : danger ? '#FF8A95' : '#fff'}>{label}</T>
    </Press>
  );
}

function TextEntry({ onDone }: { onDone: (t: string) => void }) {
  const [v, setV] = useState('');
  return (
    <View style={{ gap: 10 }}>
      <Field value={v} onChangeText={setV} placeholder="Say something" maxLength={80} autoFocus accessibilityLabel="Text for the photo" />
      <Button label="Add" full onPress={() => onDone(v)} />
    </View>
  );
}
