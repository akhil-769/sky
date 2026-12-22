import React, { useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { router } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useActions, useAppState } from '@/state/store';
import { SkySelf } from '@/features/avatar/SkySelf';
import { HAIR_COLORS, SKIN_TONES } from '@/features/avatar/config';
import { FACE_REGION, HAIR_REGION, suggestFromJpeg, type SelfieSuggestion } from '@/features/avatar/selfieAssist';
import { pickPhoto, prepareUri } from '@/features/media/photo';
import { Screen, TopBar } from '@/ui/components/Screen';
import { Button } from '@/ui/components/Button';
import { Toggle } from '@/ui/components/Controls';
import { T } from '@/ui/components/T';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';

const SMALL = 96; // the photo is shrunk to this before anything looks at it

/**
 * Build from a selfie (optional; nothing happens unless you open this). Suggests a
 * skin tone and hair colour from colours only, on this phone. The photo is shrunk
 * to 96 px in memory, its file deleted, and dropped once the suggestion is made.
 */
export default function SelfieAssist() {
  const { t } = useTheme();
  const { me } = useAppState();
  const a = useActions();
  const [perm, requestPerm] = useCameraPermissions();
  const [step, setStep] = useState<'intro' | 'explain' | 'camera' | 'result'>('intro');
  const [sug, setSug] = useState<SelfieSuggestion | null>(null);
  const [use, setUse] = useState({ skin: true, hair: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cam = useRef<CameraView>(null);

  const analyse = (jpeg: Uint8Array) => {
    const s = suggestFromJpeg(jpeg); // the bytes go out of scope after this
    setSug(s); setUse({ skin: s.skin !== null, hair: s.hairColor !== null }); setStep('result');
  };
  const fromPhoto = async () => {
    setError(null);
    try { const p = await pickPhoto(SMALL); if (p) analyse(p.bytes); } catch { setError('That photo couldn’t be read.'); }
  };
  const allow = async () => {
    const p = perm?.granted ? perm : await requestPerm();
    if (p.granted) setStep('camera'); else { setStep('intro'); setError('Camera is off for SKY. You can use a photo instead.'); }
  };
  const shoot = async () => {
    if (!cam.current || busy) return;
    setBusy(true);
    try {
      const shot = await cam.current.takePictureAsync({ quality: 0.7, exif: false });
      if (!shot?.uri) throw new Error('no_photo');
      analyse((await prepareUri(shot.uri, shot.width, shot.height, SMALL)).bytes);
    } catch { setError('Couldn’t take the photo.'); setStep('intro'); } finally { setBusy(false); }
  };

  const preview = { ...me.avatar, ...(sug && use.skin && sug.skin !== null ? { skin: sug.skin } : {}), ...(sug && use.hair && sug.hairColor !== null ? { hairColor: sug.hairColor } : {}) };
  const guide = (r: readonly number[], round: boolean) => ({ position: 'absolute' as const, left: `${r[0]! * 100}%` as const, top: `${r[1]! * 100}%` as const, width: `${(r[2]! - r[0]!) * 100}%` as const, height: `${(r[3]! - r[1]!) * 100}%` as const, borderWidth: 2, borderColor: t.accent, borderRadius: round ? 999 : 8 });

  return (
    <Screen>
      <TopBar kicker="Build from a selfie" />
      {step === 'intro' || step === 'explain' ? (
        <View style={{ gap: 12, marginTop: 8 }}>
          <T v="h1">Colours from{'\n'}a selfie.</T>
          <T muted>SKY looks at the colours in two spots of a tiny copy of your photo and suggests a skin tone and hair colour. That’s all it does.</T>
          {['On this phone only: the photo is never uploaded', 'Shrunk to 96 pixels, then deleted; nothing is saved', 'No face recognition, no face shape, no biometric data', 'Every suggestion is yours to keep or skip'].map((x) => <T key={x} v="small">✦ {x}</T>)}
          {step === 'explain' ? (
            <>
              <T v="small" muted>The camera is used only on the next screen, for this one photo. Your phone will ask first.</T>
              <Button label="Continue" full onPress={allow} />
            </>
          ) : (
            <>
              {Platform.OS !== 'web' ? <Button label="Take a selfie" icon="camera" full onPress={() => (perm?.granted ? setStep('camera') : setStep('explain'))} /> : null}
              <Button label="Use a photo" variant="ghost" icon="image" full onPress={fromPhoto} />
            </>
          )}
          {error ? <T v="small" color={t.danger}>{error}</T> : null}
        </View>
      ) : step === 'camera' ? (
        <View style={{ marginTop: 8, gap: 12 }}>
          <View style={{ aspectRatio: 3 / 4, borderRadius: radius.l, overflow: 'hidden', backgroundColor: '#000' }}>
            <CameraView ref={cam} style={{ flex: 1 }} facing="front" />
            <View pointerEvents="none" style={guide(FACE_REGION, true)} />
            <View pointerEvents="none" style={guide(HAIR_REGION, false)} />
          </View>
          <T v="small" muted>Face in the oval, hair in the box above it, in even light.</T>
          <Button label={busy ? 'Looking…' : 'Take selfie'} icon="camera" full onPress={shoot} disabled={busy} />
          <Button label="Cancel" variant="ghost" full onPress={() => setStep('intro')} />
        </View>
      ) : sug ? (
        <View style={{ gap: 14, marginTop: 8 }}>
          <View style={{ alignItems: 'center' }}><SkySelf config={preview} size={200} framing="bust" /></View>
          <T muted>The photo is gone. Here’s what the colours suggest:</T>
          <Suggestion label="Skin tone" colour={sug.skin !== null ? SKIN_TONES[sug.skin]! : null} on={use.skin} onChange={(v) => setUse({ ...use, skin: v })} />
          <Suggestion label="Hair colour" colour={sug.hairColor !== null ? HAIR_COLORS[sug.hairColor]! : null} on={use.hair} onChange={(v) => setUse({ ...use, hair: v })} />
          <Button label="Apply to my SKY Self" full icon="check" disabled={!(use.skin && sug.skin !== null) && !(use.hair && sug.hairColor !== null)} onPress={() => { a.setAvatar(preview); router.back(); }} />
          <Button label="Edit everything" variant="ghost" full onPress={() => { a.setAvatar(preview); router.replace('/self'); }} />
          <T v="small" muted>Lighting changes colours. If it’s off, skip it or pick the colour yourself in the editor.</T>
        </View>
      ) : null}
    </Screen>
  );
}

function Suggestion({ label, colour, on, onChange }: { label: string; colour: string | null; on: boolean; onChange: (v: boolean) => void }) {
  const { t } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: colour ?? 'transparent', borderWidth: 1, borderColor: t.line }} />
      <View style={{ flex: 1 }}>
        <T v="bodyStrong">{label}</T>
        <T v="small" muted>{colour ? 'Suggested' : 'No clear suggestion: keep yours'}</T>
      </View>
      {colour ? <Toggle label={`Use suggested ${label.toLowerCase()}`} value={on} onChange={onChange} /> : null}
    </View>
  );
}
