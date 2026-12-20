import React, { useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import Svg, { Path } from 'react-native-svg';
import { T } from '@/ui/components/T';
import { Button, IconButton } from '@/ui/components/Button';
import { PinPad } from '@/ui/components/PinPad';
import { Press } from '@/ui/components/Press';
import { useSheet } from '@/ui/components/PhaseSheet';
import { StickerArt, STICKERS } from '@/features/stickers/stickers';
import { fonts, palette, radius } from '@/ui/theme/tokens';
import { useActions, useAppState } from '@/state/store';

/**
 * SKY Vault: a deliberately different room. Paper lavender, ink, index numbers,
 * like an archive drawer. Ignores the app theme on purpose.
 */
const V = { bg: '#E9E3FF', paper: '#F7F4FF', ink: '#170C3A', muted: '#6B5E9A', line: '#CFC4F5', accent: palette.violet, stamp: '#E0337E' };
const SHELVES = ['Notes', 'Images', 'Documents', 'Stickers', 'Collections'] as const;

export default function Vault() {
  const insets = useSafeAreaInsets();
  const { unlocked } = useAppState();
  const a = useActions();
  if (!unlocked.vault) {
    return (
      <View style={{ flex: 1, backgroundColor: V.ink, paddingTop: insets.top + 8, paddingHorizontal: 22 }}>
        <StatusBar style="light" />
        <View style={{ marginLeft: -10 }}><IconButton name="back" label="Back" color="#FFF" onPress={() => router.back()} /></View>
        <T v="mega" color={V.bg} style={{ fontSize: 84, lineHeight: 80, marginTop: 10 }}>Vault.</T>
        <T color="#B9AEE6" style={{ marginBottom: 26 }}>Separate, encrypted, yours.</T>
        <PinPad color={V.bg} onComplete={() => a.setUnlocked('vault', true)} />
        <T v="small" color="#B9AEE6" align="center" style={{ marginTop: 22 }}>PROTOTYPE · any 4 digits. Phase 7 unlocks with device authentication, and a decoy PIN can open a harmless decoy Vault.</T>
      </View>
    );
  }
  return <VaultInside />;
}

function VaultInside() {
  const insets = useSafeAreaInsets();
  const { vault } = useAppState();
  const a = useActions();
  const sheet = useSheet();
  const [shelf, setShelf] = useState<(typeof SHELVES)[number]>('Notes');
  const [q, setQ] = useState('');
  const [composing, setComposing] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const notes = vault.notes.filter((n) => `${n.title} ${n.body}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <View style={{ flex: 1, backgroundColor: V.bg }}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 8, paddingHorizontal: 22, paddingBottom: insets.bottom + 40 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginLeft: -10 }}>
          <IconButton name="back" label="Back" color={V.ink} onPress={() => router.back()} />
          <Button label="Lock" size="s" icon="lock" colors={{ bg: V.ink, fg: V.bg }} onPress={() => { a.setUnlocked('vault', false); router.back(); }} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
          <T v="mega" color={V.ink} style={{ fontSize: 84, lineHeight: 80 }}>Vault.</T>
          <View style={{ transform: [{ rotate: '-10deg' }], borderWidth: 2.5, borderColor: V.stamp, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, marginBottom: 14 }}>
            <T v="label" color={V.stamp}>Not encrypted yet</T>
          </View>
        </View>
        <T color={V.muted}>Prototype: these items live in app memory and vanish when SKY closes. Don’t keep real secrets here yet.</T>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 20 }}>
          {SHELVES.map((s, i) => {
            const on = s === shelf;
            return (
              <Press key={s} onPress={() => setShelf(s)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={s}
                style={{ flexDirection: 'row', gap: 6, alignItems: 'baseline', paddingHorizontal: 12, paddingVertical: 8, borderTopLeftRadius: 10, borderTopRightRadius: 10, backgroundColor: on ? V.paper : 'transparent', borderBottomWidth: on ? 0 : 2, borderColor: V.ink }}>
                <T v="mono" color={V.muted} style={{ fontSize: 11 }}>{String(i + 1).padStart(2, '0')}</T>
                <T v="h3" color={V.ink} style={{ fontSize: 16 }}>{s}</T>
              </Press>
            );
          })}
        </View>

        <View style={{ backgroundColor: V.paper, borderRadius: radius.m, borderTopLeftRadius: 0, padding: 16, minHeight: 300 }}>
          {shelf === 'Notes' ? (
            <>
              <TextInput value={q} onChangeText={setQ} placeholder="Search the Vault (on this phone)" placeholderTextColor={V.muted} accessibilityLabel="Search vault"
                style={{ fontFamily: fonts.body, fontSize: 15, color: V.ink, borderBottomWidth: 1.5, borderColor: V.ink, paddingVertical: 8, marginBottom: 12 }} />
              {composing ? (
                <View style={{ gap: 8, marginBottom: 16 }}>
                  <TextInput value={title} onChangeText={setTitle} placeholder="Title" placeholderTextColor={V.muted} autoFocus accessibilityLabel="Note title"
                    style={{ fontFamily: fonts.display, fontSize: 22, color: V.ink }} />
                  <TextInput value={body} onChangeText={setBody} placeholder="Write something only you can see" placeholderTextColor={V.muted} multiline accessibilityLabel="Note body"
                    style={{ fontFamily: fonts.body, fontSize: 15, color: V.ink, minHeight: 80, textAlignVertical: 'top' }} />
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <Button label="Save note" size="s" colors={{ bg: V.ink, fg: V.bg }} disabled={!title.trim() && !body.trim()} onPress={() => { a.addNote(title.trim() || 'Untitled', body); setTitle(''); setBody(''); setComposing(false); }} />
                    <Button label="Cancel" size="s" colors={{ bg: 'transparent', fg: V.ink }} onPress={() => setComposing(false)} />
                  </View>
                </View>
              ) : <Button label="New note" size="s" icon="plus" colors={{ bg: V.accent, fg: '#FFF' }} onPress={() => setComposing(true)} style={{ marginBottom: 14 }} />}
              {notes.length === 0 ? <T color={V.muted}>{q ? 'Nothing matches.' : 'No notes yet.'}</T> : notes.map((n, i) => (
                <View key={n.id} style={{ flexDirection: 'row', gap: 12, paddingVertical: 12, borderTopWidth: 1, borderColor: V.line }}>
                  <T v="mono" color={V.muted}>{String(i + 1).padStart(3, '0')}</T>
                  <View style={{ flex: 1, gap: 2 }}>
                    <T v="h3" color={V.ink}>{n.title}</T>
                    <T v="small" color={V.ink}>{n.body}</T>
                  </View>
                  <IconButton name="trash" label={`Delete note ${n.title}`} color={V.muted} size={36} onPress={() => a.deleteNote(n.id)} />
                </View>
              ))}
            </>
          ) : shelf === 'Stickers' ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'center' }}>
              {STICKERS.slice(0, 4).map((s) => <StickerArt key={s.id} id={s.id} size={130} />)}
              <T v="small" color={V.muted} align="center">Saved stickers live here.</T>
            </View>
          ) : (
            <View style={{ alignItems: 'center', paddingVertical: 30, gap: 12 }}>
              <Svg width={90} height={70} viewBox="0 0 90 70"><Path d="M4 14h30l6 8h46v44H4z" fill="none" stroke={V.ink} strokeWidth={3} strokeLinejoin="round" /><Path d="M4 30h82" stroke={V.ink} strokeWidth={3} /></Svg>
              <T v="h3" color={V.ink}>Empty shelf.</T>
              <T v="small" color={V.muted} align="center">{shelf} can be added from the photo picker or files, which arrives in Phase 7.</T>
              <Button label={`Add ${shelf.toLowerCase()}`} size="s" colors={{ bg: V.ink, fg: V.bg }} onPress={() => sheet.show({ title: `Vault ${shelf.toLowerCase()}`, phase: 7, body: 'Each item gets its own key and is stored encrypted on this phone. Optional encrypted backup uses a key SKY never sees.', points: ['Search runs only on your phone', 'Export and delete controls', 'Decoy Vault support'] })} />
            </View>
          )}
        </View>
        <Button label="Export or back up" size="s" colors={{ bg: 'transparent', fg: V.ink }} style={{ marginTop: 14, borderWidth: 1.5, borderColor: V.ink }} onPress={() => sheet.show({ title: 'Export & backup', phase: 7, body: 'Export decrypts items to a location you choose; SKY will warn you that exported copies are no longer protected. Backups are encrypted with a key derived from your recovery key, which the server never sees.' })} />
      </ScrollView>
    </View>
  );
}
