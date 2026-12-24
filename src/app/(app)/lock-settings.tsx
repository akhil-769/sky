import React, { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Dots } from '@/ui/components/Dots';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { PinPad } from '@/ui/components/PinPad';
import { Row, SectionLabel, Toggle } from '@/ui/components/Controls';
import { useSheet } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useAppState } from '@/state/store';
import { AUTO_LOCK_CHOICES, useLock } from '@/features/lock/LockProvider';
import { UnlockPanel } from '@/features/lock/UnlockPanel';
import { WIPE_CHOICES } from '@/features/lock/lockKeys';

/** Asks for a new 6-digit PIN twice. */
function NewPin({ onDone, note }: { onDone: (pin: string) => Promise<string | null>; note?: string }) {
  const [first, setFirst] = useState('');
  const { t } = useTheme();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  if (busy) return <View style={{ height: 300, alignItems: 'center', justifyContent: 'center', gap: 10 }}><Dots color={t.text} /><T v="small" muted align="center">Protecting your PIN. This takes a moment on purpose.</T></View>;
  return (
    <View style={{ gap: 12 }}>
      <T muted align="center">{first ? 'Type it again' : note ?? 'Choose a 6-digit PIN'}</T>
      <PinPad length={6} error={error} onComplete={async (pin) => {
        if (!first) { setFirst(pin); setError(undefined); return; }
        if (pin !== first) { setFirst(''); setError('Didn’t match. Start again.'); return; }
        setBusy(true);
        const err = await onDone(pin).catch(() => 'Something went wrong. Try again.');
        setBusy(false);
        if (err) { setFirst(''); setError(err); }
      }} />
    </View>
  );
}

export default function LockSettings() {
  const { t } = useTheme();
  const state = useAppState();
  const lock = useLock();
  const sheet = useSheet();

  // In the decoy view this screen shows nothing that hints at the real settings.
  if (state.lock.mode === 'decoy') {
    return (
      <Screen>
        <TopBar kicker="Security" />
        <T v="h1">Lock</T>
        <Button label="Lock SKY now" icon="lock" full style={{ marginTop: 20 }} onPress={() => { lock.close().catch(() => {}); router.back(); }} />
      </Screen>
    );
  }

  if (!lock.hasPin) {
    return (
      <Screen>
        <TopBar kicker="Security" />
        <T v="h1">Chat lock & Vault PIN</T>
        <T muted style={{ marginTop: 8 }}>One PIN, only on this phone, for locked chats and the Vault. Locked chats and Vault items are encrypted with a key your PIN unlocks: not just hidden. SKY never sees the PIN.</T>
        <View style={{ marginTop: 24 }}><NewPin onDone={async (pin) => { await lock.setupPin(pin); return null; }} /></View>
        <T v="small" muted style={{ marginTop: 20 }}>If you forget it, what’s locked can’t be recovered: SKY has no copy. Your ordinary chats aren’t affected.</T>
      </Screen>
    );
  }

  if (state.lock.open !== 'real') {
    return (
      <Screen>
        <TopBar kicker="Security" />
        <T v="h1" align="center" style={{ marginTop: 10, marginBottom: 18 }}>Enter PIN</T>
        <UnlockPanel muted={t.textMuted} autoBiometric={false} />
      </Screen>
    );
  }

  const s = lock.settings;
  const changePin = () => sheet.sheet({
    title: 'Change PIN',
    render: (close) => <ChangePin onDone={close} />,
  });
  const setDecoy = () => sheet.sheet({
    title: lock.hasDecoy ? 'Change decoy PIN' : 'Decoy PIN',
    render: (close) => (
      <View style={{ gap: 12 }}>
        <T v="small" muted>A second PIN that opens a harmless decoy Vault and an empty locked-chats list. With “Lock SKY itself” on, typing it when SKY opens shows an empty chat list and the decoy Vault: your real chats, contacts, Vault and settings aren’t shown. It protects you from someone looking over your shoulder or making you unlock, not from forensic analysis of the phone.</T>
        <NewPin note="Choose a different 6-digit PIN" onDone={async (pin) => {
          const r = await lock.setDecoyPin(pin);
          if (r === 'same_as_real') return 'That’s your real PIN. Choose another.';
          if (r !== 'ok') return 'Unlock with your real PIN first.';
          close();
          return null;
        }} />
      </View>
    ),
  });

  return (
    <Screen>
      <TopBar kicker="Security" right={<Button label="Lock" size="s" variant="ghost" icon="lock" onPress={() => { lock.close().catch(() => {}); router.back(); }} />} />
      <T v="h1">Chat lock & Vault</T>
      <T muted style={{ marginTop: 6 }}>Locked chats and the Vault are sealed on this phone under a key your PIN or biometrics open.</T>

      <SectionLabel>PIN</SectionLabel>
      <Row label="Change PIN" detail="Six digits, only on this phone" onPress={changePin} />
      {lock.biometricsAvailable ? (
        <ToggleRow label="Unlock with biometrics" detail="Face ID or fingerprint. If new biometrics are added to this phone, SKY asks for the PIN again." value={s.biometric}
          onChange={(v) => { lock.updateSettings({ biometric: v }).catch(() => sheet.show({ title: 'Not turned on', kind: 'notice', body: 'Biometrics couldn’t be set up on this phone. Your PIN still works.' })); }} />
      ) : null}

      <SectionLabel>Locking</SectionLabel>
      <ToggleRow label="Lock SKY itself" detail="Ask for the PIN (or biometrics) whenever SKY opens. Off: only locked chats and the Vault need it." value={s.appLock} onChange={(v) => { lock.updateSettings({ appLock: v }).catch(() => {}); }} />
      <T v="label" muted style={{ marginTop: 14, marginBottom: 6 }}>Lock again when SKY is in the background</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {AUTO_LOCK_CHOICES.map((c) => (
          <Button key={c.ms} label={c.label} size="s" variant={s.autoLockMs === c.ms ? 'accent' : 'ghost'} onPress={() => { lock.updateSettings({ autoLockMs: c.ms }).catch(() => {}); }} />
        ))}
      </View>

      <SectionLabel>Decoy</SectionLabel>
      <Row label={lock.hasDecoy ? 'Change decoy PIN' : 'Set a decoy PIN'} detail="Opens a harmless decoy Vault instead of the real one" onPress={setDecoy} />
      {lock.hasDecoy ? <Row label="Remove decoy PIN" danger detail="Deletes the decoy Vault" onPress={() => { lock.removeDecoyPin().catch(() => {}); }} /> : null}

      <SectionLabel>Wrong PINs</SectionLabel>
      <T v="small" muted>After 4 wrong tries SKY makes you wait: 30 seconds, then 1, 5 and 15 minutes, an hour, and longer up to a day.</T>
      <T v="label" muted style={{ marginTop: 12, marginBottom: 6 }}>Erase SKY from this phone after</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {WIPE_CHOICES.map((n) => (
          <Button key={n} label={n ? `${n} wrong PINs` : 'Never'} size="s" variant={s.wipeAfter === n ? (n ? 'danger' : 'accent') : 'ghost'} onPress={() => { lock.updateSettings({ wipeAfter: n }).catch(() => {}); }} />
        ))}
      </View>
      {s.wipeAfter ? <T v="small" color={t.danger} style={{ marginTop: 8 }}>On: after {s.wipeAfter} wrong PINs in a row, SKY signs out and deletes everything on this phone: chats, Vault, keys. You can get your account back with your recovery key, but not what was on the phone.</T> : null}

      <SectionLabel>Turn off</SectionLabel>
      <Row label="Turn off the PIN" danger detail="Only when nothing is locked and the Vault is empty" onPress={async () => {
        const r = await lock.turnOff();
        if (r === 'not_empty') sheet.show({ title: 'Not yet', kind: 'notice', body: 'Move your locked chats back to the inbox and empty the Vault first, so nothing is lost by accident.' });
        else router.back();
      }} />
      <T v="small" muted style={{ marginTop: 18 }}>Honest limits: this protects against someone using your phone. It isn’t protection against forensic tools with full access to the phone: a 6-digit PIN can be guessed offline with enough effort. Notifications never show message text, and a VIBE from someone in a locked chat says only “Someone”.</T>
    </Screen>
  );
}

function ToggleRow({ label, detail, value, onChange }: { label: string; detail: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 }}>
      <View style={{ flex: 1 }}>
        <T v="bodyStrong">{label}</T>
        <T v="small" muted>{detail}</T>
      </View>
      <Toggle label={label} value={value} onChange={onChange} />
    </View>
  );
}

function ChangePin({ onDone }: { onDone: () => void }) {
  const lock = useLock();
  const [old, setOld] = useState('');
  const [error, setError] = useState<string | undefined>();
  if (!old) return <View style={{ gap: 12 }}><T muted align="center">Your current PIN</T><PinPad length={6} error={error} onComplete={(p) => { setOld(p); setError(undefined); }} /></View>;
  return (
    <NewPin note="Your new PIN" onDone={async (pin) => {
      const r = await lock.changePin(old, pin);
      if (r === 'wrong') { setOld(''); setError('That wasn’t your current PIN.'); return null; }
      if (r === 'same_as_decoy') return 'That’s your decoy PIN. Choose another.';
      onDone();
      return null;
    }} />
  );
}
