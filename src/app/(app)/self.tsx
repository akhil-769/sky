import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Row, SectionLabel, Toggle } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { useSheet } from '@/ui/components/PhaseSheet';
import { AvatarCreator } from '@/features/avatar/AvatarCreator';
import { SkySelf } from '@/features/avatar/SkySelf';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { useActions, useAppState } from '@/state/store';

export default function SelfEditor() {
  const { t } = useTheme();
  const { me, savedLooks } = useAppState();
  const a = useActions();
  const sheet = useSheet();
  const [draft, setDraft] = useState(me.avatar);
  const dirty = JSON.stringify(draft) !== JSON.stringify(me.avatar);
  return (
    <Screen>
      <TopBar kicker="SKY Self" right={dirty ? <Button label="Save" size="s" onPress={() => a.setAvatar(draft)} /> : undefined} />
      <AvatarCreator value={draft} onChange={setDraft} />

      <SectionLabel n="01">Saved looks</SectionLabel>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
        {savedLooks.map((l, i) => (
          <Press key={i} onPress={() => setDraft(l)} onLongPress={() => a.deleteLook(i)} accessibilityLabel={`Saved look ${i + 1}. Long press to delete`}
            style={{ width: 76, height: 76, borderRadius: radius.m, backgroundColor: t.surface, alignItems: 'center', justifyContent: 'center' }}>
            <SkySelf config={l} size={66} framing="head" shadow="transparent" />
          </Press>
        ))}
        <Press onPress={() => a.saveLook(draft)} accessibilityLabel="Save this look" style={{ width: 76, height: 76, borderRadius: radius.m, borderWidth: 1.5, borderStyle: 'dashed', borderColor: t.textMuted, alignItems: 'center', justifyContent: 'center' }}>
          <T v="label" muted align="center">Save{'\n'}look</T>
        </Press>
      </View>

      <SectionLabel n="02">Use it</SectionLabel>
      <Row label="Use as profile picture" right={<Toggle label="Use SKY Self as profile picture" value={me.useAvatarAsPhoto} onChange={(v) => a.updateMe({ useAvatarAsPhoto: v })} />} />
      <Row label="My avatar stickers" detail="Six moods, in every chat's sticker tray" onPress={() => router.push('/stickers')} />
      <Row label="Duo stickers" detail="Only when both of you allow them" onPress={() => sheet.show({ title: 'Duo stickers', phase: 6, body: 'Stickers featuring you and a friend together. Each of you turns on “Allow duo stickers” for the other; without both, they can’t be made.' })} />
      <Row label="Build from a selfie" detail="Off by default · on-device only" onPress={() => sheet.show({ title: 'Build from selfie', phase: 6, body: 'An on-device model suggests features from one selfie. The photo is never uploaded and is deleted right after. No face geometry or biometric template is stored, and every suggestion is editable.' })} />
      <Row label="Avatar in photos" detail="Drop SKY Self into pictures" onPress={() => sheet.show({ title: 'Avatar in photos', phase: 6, body: 'Your avatar becomes a layer you can drag, resize, rotate and flip. Works on photos from the picker too, so no camera permission is needed.' })} />
      <T v="small" muted style={{ marginTop: 14 }}>Your avatar is a small settings file drawn on each phone. Only your connections see it, per your profile settings.</T>
    </Screen>
  );
}
