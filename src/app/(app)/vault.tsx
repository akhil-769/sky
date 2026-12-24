import React, { useEffect, useMemo, useState } from 'react';
import { useScreenProtection } from '@/features/media/screen';
import { Image, Modal, Pressable, ScrollView, Share, TextInput, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import Svg, { Path } from 'react-native-svg';
import { T } from '@/ui/components/T';
import { Button, IconButton } from '@/ui/components/Button';
import { Press } from '@/ui/components/Press';
import { useSheet } from '@/ui/components/PhaseSheet';
import { fonts, palette, radius } from '@/ui/theme/tokens';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { inOut, stamp } from '@/ui/motion';
import { localId, useActions, useAppState } from '@/state/store';
import { useLock } from '@/features/lock/LockProvider';
import { UnlockPanel } from '@/features/lock/UnlockPanel';
import type { VaultItem } from '@/features/lock/sealedSpace';
import { pickPhoto } from '@/features/media/photo';
import { openDocument, pickDocument, readableSize } from '@/features/media/files';
import { toDataUri } from '@/features/media/mediaMemory';

/**
 * SKY Vault: a deliberately different room (paper lavender, ink, index numbers).
 * Everything in it is sealed on this phone under a key only the PIN or biometrics
 * opens; files are sealed one by one. Search runs here, on the open copy.
 */
const V = { bg: '#E9E3FF', paper: '#F7F4FF', ink: '#170C3A', muted: '#6B5E9A', line: '#CFC4F5', accent: palette.violet, stamp: '#0F7B5F' };
const SHELVES = [['note', 'Notes'], ['image', 'Images'], ['doc', 'Documents']] as const;
type Shelf = (typeof SHELVES)[number][0];
type FileItem = Extract<VaultItem, { kind: 'image' | 'doc' }>;

export default function Vault() {
  useScreenProtection('vault', true);
  const insets = useSafeAreaInsets();
  const state = useAppState();
  const lock = useLock();
  // The doors part only when the lock really opens while you're standing here.
  const [arrivedLocked] = useState(!state.lock.open);
  if (!lock.hasPin || !state.lock.open) {
    return (
      <View style={{ flex: 1, backgroundColor: V.ink, paddingTop: insets.top + 8, paddingHorizontal: 22 }}>
        <StatusBar style="light" />
        <View style={{ marginLeft: -10 }}><IconButton name="back" label="Back" color="#FFF" onPress={() => router.back()} /></View>
        <T v="mega" color={V.bg} style={{ fontSize: 84, lineHeight: 80, marginTop: 10 }}>Vault.</T>
        <T color="#B9AEE6" style={{ marginBottom: 26 }}>Separate, encrypted, yours.</T>
        {lock.hasPin ? <UnlockPanel color={V.bg} muted="#B9AEE6" /> : (
          <View style={{ gap: 16 }}>
            <T color="#E9E3FF">Notes, photos and documents, sealed on this phone with a key only your PIN (or biometrics) can open. Nothing in the Vault is ever sent to SKY’s server.</T>
            <Button label="Set up a PIN" icon="lock" colors={{ bg: V.bg, fg: V.ink }} onPress={() => router.push('/lock-settings')} />
          </View>
        )}
      </View>
    );
  }
  return <VaultInside opening={arrivedLocked} />;
}

/** Two dark doors that slide apart, once. */
function Doors() {
  const { reduceMotion } = useTheme();
  const { width } = useWindowDimensions();
  const [gone, setGone] = useState(reduceMotion);
  const open = useSharedValue(0);
  useEffect(() => {
    if (gone) return;
    open.set(withDelay(60, withTiming(1, { duration: 520, easing: inOut })));
    const id = setTimeout(() => setGone(true), 640);
    return () => clearTimeout(id);
  }, [gone, open]);
  const left = useAnimatedStyle(() => ({ transform: [{ translateX: -open.get() * (width / 2 + 6) }] }));
  const right = useAnimatedStyle(() => ({ transform: [{ translateX: open.get() * (width / 2 + 6) }] }));
  if (gone) return null;
  const door = { position: 'absolute', top: 0, bottom: 0, width: width / 2 + 1, backgroundColor: V.ink, justifyContent: 'center' } as const;
  const handle = { width: 8, height: 58, borderRadius: 4, backgroundColor: V.line, marginHorizontal: 14 } as const;
  return (
    <View pointerEvents="none" aria-hidden style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 10 }}>
      <Animated.View style={[door, { left: 0, alignItems: 'flex-end' }, left]}><View style={handle} /></Animated.View>
      <Animated.View style={[door, { right: 0, alignItems: 'flex-start' }, right]}><View style={handle} /></Animated.View>
    </View>
  );
}

function VaultInside({ opening }: { opening: boolean }) {
  const { reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const { vault } = useAppState();
  const a = useActions();
  const lock = useLock();
  const sheet = useSheet();
  const [shelf, setShelf] = useState<Shelf>('note');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<{ id?: string; title: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);

  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return vault.items.filter((v) => v.kind === shelf && (!needle || (v.kind === 'note' ? `${v.title} ${v.body}` : `${v.title} ${v.name}`).toLowerCase().includes(needle)));
  }, [vault.items, shelf, q]);

  const fail = (title: string, body: string) => sheet.sheet({ title, render: () => <T muted>{body}</T> });

  const addImage = async () => {
    setBusy(true);
    try {
      const p = await pickPhoto(2048);
      if (!p) return;
      const id = localId('v');
      await lock.addVaultFile({ id, kind: 'image', title: 'Photo', name: 'photo.jpg', mime: 'image/jpeg', size: p.bytes.length, createdAt: Date.now(), w: p.w, h: p.h }, p.bytes);
    } catch { fail('Not added', 'That photo couldn’t be prepared.'); } finally { setBusy(false); }
  };

  const addDoc = async () => {
    setBusy(true);
    try {
      const f = await pickDocument();
      if (!f) return;
      await lock.addVaultFile({ id: localId('v'), kind: 'doc', title: f.name, name: f.name, mime: f.mime, size: f.bytes.length, createdAt: Date.now() }, f.bytes);
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      fail('Not added', m === 'file_too_big' ? 'Documents can be up to 15 MB.' : m === 'file_type' ? 'SKY keeps PDFs, text, and Office or OpenDocument files. That file isn’t one of them (or isn’t what its name says).' : 'That file couldn’t be read.');
    } finally { setBusy(false); }
  };

  const exportItem = (v: VaultItem) => sheet.sheet({
    title: 'Export',
    render: (close) => (
      <View style={{ gap: 12 }}>
        <T muted>An exported copy leaves the Vault. Wherever you put it, it’s no longer protected by your PIN.</T>
        <Button label={v.kind === 'note' ? 'Share note text' : 'Open or save a copy'} full onPress={async () => {
          close();
          if (v.kind === 'note') { await Share.share({ message: `${v.title}\n\n${v.body}` }).catch(() => {}); return; }
          const bytes = await lock.readVaultFile(v);
          if (bytes) await openDocument(bytes, v.name, v.mime).catch(() => fail('Can’t open', 'No app on this phone can show that file.'));
        }} />
      </View>
    ),
  });

  const confirmDelete = (v: VaultItem) => sheet.sheet({
    title: 'Delete from the Vault?',
    render: (close) => (
      <View style={{ gap: 12 }}>
        <T muted>“{v.title}” is deleted from this phone. This can’t be undone.</T>
        <Button label="Delete" variant="danger" full onPress={() => { close(); lock.deleteVaultItem(v.id).catch(() => {}); }} />
      </View>
    ),
  });

  const openFile = async (v: FileItem) => {
    const bytes = await lock.readVaultFile(v);
    if (!bytes) return fail('Can’t open', 'This item couldn’t be decrypted.');
    if (v.kind === 'image') setViewing(toDataUri(bytes));
    else await openDocument(bytes, v.name, v.mime).catch(() => fail('Can’t open', 'No app on this phone can show that file.'));
  };

  return (
    <View style={{ flex: 1, backgroundColor: V.bg, overflow: 'hidden' }}>
      <StatusBar style="dark" />
      {opening ? <Doors /> : null}
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 8, paddingHorizontal: 22, paddingBottom: insets.bottom + 40 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginLeft: -10 }}>
          <IconButton name="back" label="Back" color={V.ink} onPress={() => router.back()} />
          <Button label="Lock" size="s" icon="lock" colors={{ bg: V.ink, fg: V.bg }} onPress={() => { lock.close().catch(() => {}); router.back(); }} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
          <T v="mega" color={V.ink} style={{ fontSize: 84, lineHeight: 80 }}>Vault.</T>
          <Animated.View entering={stamp(opening && !reduceMotion, 480)}>
          <View style={{ transform: [{ rotate: '-10deg' }], borderWidth: 2.5, borderColor: V.stamp, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, marginBottom: 14 }}>
            <T v="label" color={V.stamp}>Sealed</T>
          </View>
          </Animated.View>
        </View>
        <T color={V.muted}>Sealed on this phone. Never sent to SKY. Locks again when you leave SKY.</T>

        <TextInput value={q} onChangeText={setQ} placeholder="Search the Vault (on this phone)" placeholderTextColor={V.muted} accessibilityLabel="Search vault"
          style={{ fontFamily: fonts.body, fontSize: 16, color: V.ink, borderBottomWidth: 1.5, borderColor: V.ink, paddingVertical: 8, marginTop: 16 }} />

        <View style={{ flexDirection: 'row', marginTop: 20 }}>
          {SHELVES.map(([k, label]) => {
            const on = k === shelf;
            const n = vault.items.filter((v) => v.kind === k).length;
            return (
              <Press key={k} onPress={() => setShelf(k)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${label}, ${n}`}
                style={{ flexGrow: 1, flexDirection: 'row', gap: 5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, minHeight: 44, borderTopLeftRadius: 10, borderTopRightRadius: 10, backgroundColor: on ? V.paper : 'transparent', borderBottomWidth: on ? 0 : 2, borderColor: V.ink }}>
                <T v="h3" color={on ? V.ink : V.muted} numberOfLines={1} style={{ fontSize: 15 }}>{label}</T>
                <T v="mono" color={V.muted} style={{ fontSize: 11 }}>{n}</T>
              </Press>
            );
          })}
        </View>

        <View style={{ backgroundColor: V.paper, borderRadius: radius.m, borderTopLeftRadius: 0, padding: 16, minHeight: 300, gap: 4 }}>
          {shelf === 'note' && editing ? (
            <View style={{ gap: 8, marginBottom: 16 }}>
              <TextInput value={editing.title} onChangeText={(title) => setEditing({ ...editing, title })} placeholder="Title" placeholderTextColor={V.muted} autoFocus accessibilityLabel="Note title" maxLength={120}
                style={{ fontFamily: fonts.display, fontSize: 22, color: V.ink }} />
              <TextInput value={editing.body} onChangeText={(body) => setEditing({ ...editing, body })} placeholder="Write something only you can see" placeholderTextColor={V.muted} multiline accessibilityLabel="Note body" maxLength={20_000}
                style={{ fontFamily: fonts.body, fontSize: 16, lineHeight: 23, color: V.ink, minHeight: 100, textAlignVertical: 'top' }} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button label="Save note" size="s" colors={{ bg: V.ink, fg: V.bg }} disabled={!editing.title.trim() && !editing.body.trim()} onPress={() => {
                  const title = editing.title.trim() || 'Untitled';
                  if (editing.id) a.updateVaultItem(editing.id, { title, body: editing.body });
                  else a.addVaultItem({ id: localId('v'), kind: 'note', title, body: editing.body, createdAt: Date.now() });
                  setEditing(null);
                }} />
                <Button label="Cancel" size="s" colors={{ bg: 'transparent', fg: V.ink }} onPress={() => setEditing(null)} />
              </View>
            </View>
          ) : (
            <Button label={shelf === 'note' ? 'New note' : shelf === 'image' ? 'Add a photo' : 'Add a document'} size="s" icon="plus" loading={busy}
              colors={{ bg: V.accent, fg: '#FFF' }} style={{ marginBottom: 12, alignSelf: 'flex-start' }}
              onPress={() => (shelf === 'note' ? setEditing({ title: '', body: '' }) : shelf === 'image' ? addImage() : addDoc())} />
          )}
          {items.length === 0 ? (
            <View style={{ alignItems: 'center', paddingVertical: 30, gap: 10 }}>
              <Svg width={90} height={70} viewBox="0 0 90 70"><Path d="M4 14h30l6 8h46v44H4z" fill="none" stroke={V.ink} strokeWidth={3} strokeLinejoin="round" /><Path d="M4 30h82" stroke={V.ink} strokeWidth={3} /></Svg>
              <T v="h3" color={V.ink}>{q ? 'Nothing matches.' : 'Empty shelf.'}</T>
              {shelf === 'doc' && !q ? <T v="small" color={V.muted} align="center">PDFs, text, and Office or OpenDocument files, up to 15 MB. Picked with your phone’s file picker: no storage permission.</T> : null}
            </View>
          ) : items.map((v, i) => (
            <Pressable key={v.id} onPress={() => (v.kind === 'note' ? setEditing({ id: v.id, title: v.title, body: v.body }) : openFile(v))} accessibilityRole="button" accessibilityLabel={`${v.title}. Open`}
              style={{ flexDirection: 'row', gap: 12, paddingVertical: 12, borderTopWidth: 1, borderColor: V.line, alignItems: 'center' }}>
              <T v="mono" color={V.muted}>{String(i + 1).padStart(3, '0')}</T>
              <View style={{ flex: 1, gap: 2 }}>
                <T v="h3" color={V.ink} numberOfLines={1}>{v.title}</T>
                <T v="small" color={V.muted} numberOfLines={2}>{v.kind === 'note' ? v.body : `${readableSize(v.size)} · ${new Date(v.createdAt).toLocaleDateString()}`}</T>
              </View>
              <IconButton name="share" label={`Export ${v.title}`} color={V.muted} size={36} onPress={() => exportItem(v)} />
              <IconButton name="trash" label={`Delete ${v.title}`} color={V.muted} size={36} onPress={() => confirmDelete(v)} />
            </Pressable>
          ))}
        </View>
        <T v="small" color={V.muted} style={{ marginTop: 14 }}>Backups: the Vault isn’t backed up anywhere, so if you lose this phone or forget your PIN, its contents are gone. Linking a new phone doesn’t copy it.</T>
      </ScrollView>
      <Modal visible={!!viewing} transparent animationType="fade" onRequestClose={() => setViewing(null)}>
        <Pressable onPress={() => setViewing(null)} accessibilityLabel="Close photo" style={{ flex: 1, backgroundColor: '#000000EE', alignItems: 'center', justifyContent: 'center' }}>
          {viewing ? <Image source={{ uri: viewing }} style={{ width: '100%', height: '80%' }} resizeMode="contain" accessibilityLabel="Vault photo" /> : null}
        </Pressable>
      </Modal>
    </View>
  );
}
