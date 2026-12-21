/** Bottom-sheet bodies for account settings: Registration Lock, blocks, sign out, delete. */
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Row } from '@/ui/components/Controls';
import { PinPad } from '@/ui/components/PinPad';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useActions, useAppState } from '@/state/store';
import { b64url, fromB64url } from '@/lib/b64';
import { secureRandomBytes } from '@/lib/random';
import { ApiError, describeError, request } from '@/net/api';
import { persistsAcrossLaunches } from '@/storage/secure';
import { useSkyApi } from './api';
import { pinVerifier, type PinKdf } from './secrets';
import { useSession } from './session';

export function RegistrationLockSheet({ close }: { close: () => void }) {
  const { t } = useTheme();
  const { me } = useAppState();
  const a = useActions();
  const api = useSkyApi();
  const [mode, setMode] = useState<'menu' | 'current' | 'enter' | 'confirm' | 'working'>('menu');
  const [intent, setIntent] = useState<'change' | 'off'>('change');
  const [current, setCurrent] = useState<string | undefined>();
  const [first, setFirst] = useState('');
  const [error, setError] = useState<string | undefined>();

  const failed = (e: unknown) => {
    setError(describeError(e));
    // A wrong current PIN sends you back to re-enter it; anything else to the start.
    const pinProblem = e instanceof ApiError && (e.code === 'wrong_pin' || e.code === 'pin_required');
    setCurrent(undefined);
    setMode(pinProblem ? 'current' : 'menu');
  };

  /** The server checks the PIN in use now before the lock can change or go off. */
  const withCurrent = async (pin: string) => {
    setMode('working');
    try {
      const p = await request<{ registration_lock: boolean; salt?: string; kdf?: PinKdf }>('POST', '/v1/recovery/params', { body: { username: me.username } });
      if (!p.salt || !p.kdf) throw new Error('no lock');
      const v = b64url(await pinVerifier(pin, fromB64url(p.salt), p.kdf));
      if (intent === 'off') {
        await api.clearLock(v);
        a.updateMe({ registrationLock: false });
        close();
        return;
      }
      setCurrent(v);
      setError(undefined);
      setMode('enter');
    } catch (e) {
      failed(e);
    }
  };

  const save = async (pin: string) => {
    setMode('working');
    try {
      const salt = secureRandomBytes(16);
      const verifier = await pinVerifier(pin, salt);
      await api.setLock(b64url(salt), b64url(verifier), current);
      a.updateMe({ registrationLock: true });
      close();
    } catch (e) {
      failed(e);
    }
  };

  if (mode === 'working') return <T muted>Stretching your PIN on this phone…</T>;
  if (mode === 'current') {
    return (
      <View style={{ gap: 12 }}>
        <T v="bodyStrong">{intent === 'off' ? 'Enter your current PIN to turn the lock off' : 'Enter your current PIN'}</T>
        <T v="small" muted>So someone holding your unlocked phone can’t quietly change it.</T>
        <PinPad length={6} error={error} onComplete={withCurrent} />
      </View>
    );
  }
  if (mode === 'enter' || mode === 'confirm') {
    return (
      <View style={{ gap: 12 }}>
        <T v="bodyStrong">{mode === 'enter' ? 'Choose a 6-digit PIN' : 'Once more to confirm'}</T>
        <PinPad length={6} error={error} onComplete={(pin) => {
          if (mode === 'enter') { setFirst(pin); setError(undefined); setMode('confirm'); return; }
          if (pin !== first) { setFirst(''); setError('Didn’t match. Start again.'); setMode('enter'); return; }
          setFirst('');
          save(pin);
        }} />
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      <T>{me.registrationLock
        ? `On. Restoring @${me.username} on a new phone needs your recovery key and this PIN.`
        : `Off. Anyone with your recovery key could restore @${me.username} on their phone.`}</T>
      <T v="small" muted>SKY stores only an Argon2id fingerprint of the PIN. Each wrong PIN, when restoring or changing it, doubles the wait, up to a day.</T>
      {error ? <T v="small" color={t.danger}>{error}</T> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button label={me.registrationLock ? 'Change PIN' : 'Set a PIN'} size="m" icon="lock" onPress={() => { setError(undefined); setIntent('change'); setMode(me.registrationLock ? 'current' : 'enter'); }} />
        {me.registrationLock ? <Button label="Turn off" size="m" variant="ghost" onPress={() => { setError(undefined); setIntent('off'); setMode('current'); }} /> : null}
      </View>
    </View>
  );
}

export function BlockedSheet() {
  const api = useSkyApi();
  const [list, setList] = useState<{ username: string; sky_id: string }[] | null>(null);
  const load = () => { api.blocks().then((r) => setList(r.blocks)).catch(() => setList([])); };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once on open
  useEffect(load, []);
  if (!list) return <T muted>Loading…</T>;
  if (!list.length) return <T muted>Nobody is blocked.</T>;
  return (
    <View>
      {list.map((b) => (
        <Row key={b.username} label={'@' + b.username} detail={b.sky_id}
          right={<Button label="Unblock" size="s" variant="ghost" onPress={() => { api.unblock(b.username).then(load).catch(() => {}); }} />} />
      ))}
      <T v="small" muted style={{ marginTop: 10 }}>They were never told. Unblocking doesn’t reconnect you.</T>
    </View>
  );
}

export function LeaveSheet({ kind, close }: { kind: 'signout' | 'delete'; close: () => void }) {
  const { t } = useTheme();
  const session = useSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await (kind === 'delete' ? session.deleteAccount() : session.signOut());
      close();
      router.replace('/onboarding');
    } catch (e) {
      setBusy(false);
      setError(describeError(e));
    }
  };
  return (
    <View style={{ gap: 12 }}>
      <T>{kind === 'delete'
        ? 'This erases your account from SKY’s server: username, SKY ID, profile, connections, requests and blocks. Your username becomes free for anyone. This can’t be undone.'
        : 'This removes this phone’s identity key. To come back you’ll need your recovery key (and PIN, if set).'}</T>
      {!persistsAcrossLaunches && kind === 'signout' ? <T v="small" muted>In the web preview nothing is saved anyway: closing the tab already signs you out.</T> : null}
      {error ? <T v="small" color={t.danger}>{error}</T> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button label={busy ? 'Working…' : kind === 'delete' ? 'Delete forever' : 'Sign out'} size="m" variant="danger" disabled={busy} onPress={go} />
        <Button label="Cancel" size="m" variant="ghost" onPress={close} />
      </View>
    </View>
  );
}
