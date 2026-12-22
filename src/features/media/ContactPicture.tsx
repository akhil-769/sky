import React, { useState } from 'react';
import { View } from 'react-native';
import { pickPhoto } from './photo';
import { toDataUri } from './mediaMemory';
import { Button } from '@/ui/components/Button';
import { T } from '@/ui/components/T';

/**
 * Alias Mode picture: picked with the system picker (no permission), shrunk to
 * 256 px, stripped of metadata, kept in the encrypted database on this phone.
 * It is never sent to them or to SKY.
 */
export function ContactPictureControls({ has, onChange }: { has: boolean; onChange: (picture: string | undefined) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const choose = async () => {
    setBusy(true); setErr(false);
    try {
      const p = await pickPhoto(256);
      if (p) onChange(toDataUri(p.bytes));
    } catch {
      setErr(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 6 }}>
      <T v="label" muted>Private picture (only on this phone)</T>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button label={busy ? 'Opening…' : has ? 'Change picture' : 'Choose picture'} size="m" variant="ghost" icon="image" onPress={choose} disabled={busy} />
        {has ? <Button label="Use their avatar" size="m" variant="ghost" onPress={() => onChange(undefined)} /> : null}
      </View>
      {err ? <T v="small" muted>That picture couldn’t be used. Try another.</T> : null}
    </View>
  );
}
