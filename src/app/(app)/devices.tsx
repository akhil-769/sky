import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Platform, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Row, SectionLabel, Tag } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { useSession } from '@/features/identity/session';
import { useMessenger } from '@/features/messaging/MessengerProvider';
import { parseLinkQr } from '@/features/identity/linking';
import { ApiError, describeError } from '@/net/api';

type Device = { id: string; name: string | null; created_at: number; linked: boolean; current: boolean };
type SecurityEvent = { id: string; kind: 'device_linked' | 'device_revoked' | 'recovered'; device_name: string | null; at: number };

const KIND: Record<SecurityEvent['kind'], string> = {
  device_linked: 'Device linked',
  device_revoked: 'Device removed',
  recovered: 'Account restored on a new phone',
};
const when = (ms: number) => new Date(ms).toLocaleString();

/**
 * Linked devices (up to five) and the account's security alerts. Linking: open
 * "Link this device" on the new device, then scan its QR here. Removing a device
 * needs a fresh signature from this one. The camera is asked for only on "Scan".
 */
export default function Devices() {
  const { t } = useTheme();
  const session = useSession();
  const messenger = useMessenger();
  const [permission, requestPermission] = useCameraPermissions();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [max, setMax] = useState(5);
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [scanning, setScanning] = useState(false);
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const handling = useRef(false);
  const { call } = session;
  const { securityAlerts, clearSecurityAlerts } = messenger;

  const load = useCallback(async () => {
    const [d, e] = await Promise.all([
      call<{ devices: Device[]; max: number }>('GET', '/v1/devices'),
      call<{ events: SecurityEvent[] }>('GET', '/v1/security-events'),
    ]);
    return { d, e };
  }, [call]);

  // Load on open, and again when a device change is pushed while this screen is open.
  // Clearing the alerts empties the list, which must not trigger another load.
  const loaded = useRef(false);
  const alertCount = securityAlerts.length;
  useEffect(() => {
    if (loaded.current && alertCount === 0) return;
    let live = true;
    load().then(({ d, e }) => {
      if (!live) return;
      loaded.current = true;
      setDevices(d.devices); setMax(d.max); setEvents(e.events);
      if (alertCount) clearSecurityAlerts();
    }).catch((err) => { if (live) setError(describeError(err)); });
    return () => { live = false; };
  }, [load, alertCount, clearSecurityAlerts]);

  // Step 1: a scanned or pasted code. Nothing is approved yet: first show what it is.
  const [pending, setPending] = useState<{ raw: string; name: string; expiresAt: number } | null>(null);
  const inspect = async (raw: string) => {
    if (handling.current) return;
    const q = parseLinkQr(raw);
    if (!q) { setError('That isn’t a SKY link code. On the new device, choose “Link to my SKY”.'); return; }
    handling.current = true;
    setError(null); setNote(null); setScanning(false);
    try {
      const info = await call<{ name: string; expires_at: number }>('GET', `/v1/links/${q.linkId}/info?d=${q.deviceKey}`);
      setPending({ raw, name: info.name, expiresAt: info.expires_at });
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'That code has expired or was already used. Start again on the new device.' : describeError(e));
    } finally {
      handling.current = false;
    }
  };

  // Step 2: only after the person confirms it's their own device.
  const approve = async () => {
    if (!pending || handling.current) return;
    const raw = pending.raw;
    handling.current = true;
    setBusy(true); setError(null);
    try {
      const { history } = await messenger.linkDevice(raw);
      setPending(null);
      setNote(history === 'full' ? 'Linked. The new device is finishing set-up: it gets your chats and keys, sealed so only it can open them. Private contact pictures stay on this phone.'
        : history === 'trimmed' ? 'Linked. Your chat history was too big to send whole, so the oldest messages stayed on this phone. Newer ones and your keys go to the new device, sealed so only it can open them.'
        : 'Linked, but your chat history was too big to send, so the new device starts with your keys and connections only. New messages reach both.');
      setPasted('');
      const { d, e } = await load();
      setDevices(d.devices); setEvents(e.events);
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'too_many_devices' ? `You already have ${max} devices. Remove one first.`
        : e instanceof ApiError && e.status === 404 ? 'That code has expired. Start again on the new device.'
        : describeError(e));
    } finally {
      handling.current = false;
      setBusy(false);
    }
  };

  const startCamera = async () => {
    const p = permission?.granted ? permission : await requestPermission();
    if (p.granted) setScanning(true);
    else setError('Camera is off for SKY. Paste the link from the new device instead, or allow the camera in system settings.');
  };

  const revoke = (d: Device) => {
    const go = async () => {
      try {
        await session.revokeDevice(d.id);
        const { d: list, e } = await load();
        setDevices(list.devices); setEvents(e.events);
      } catch (e) { setError(describeError(e)); }
    };
    if (Platform.OS === 'web') { go(); return; }
    Alert.alert(`Remove ${d.name ?? 'this device'}?`, 'It is signed out at once and gets no more messages. Messages already on it stay there.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: go },
    ]);
  };

  return (
    <Screen>
      <TopBar kicker="Linked devices" />
      <T v="h1">Your devices.</T>
      <T muted style={{ marginTop: 8 }}>Every device of yours gets every message, end to end. They share your safety number, so your contacts see no change when you add one.</T>

      <SectionLabel n="01">{`Devices · ${devices?.length ?? '…'} of ${max}`}</SectionLabel>
      {(devices ?? []).map((d) => (
        <Row key={d.id} label={d.name ?? (d.linked ? 'Linked device' : 'First device')} detail={`Added ${when(d.created_at)}`}
          tag={d.current ? <Tag kind="live" text="This device" /> : undefined}
          right={d.current ? undefined : <Button label="Remove" size="s" variant="ghost" onPress={() => revoke(d)} />} />
      ))}

      <SectionLabel n="02">Link a new device</SectionLabel>
      <T v="small" muted>On the new device: “I already have a SKY” → “Link to my SKY”. Then scan its code here.</T>
      {scanning ? (
        <View style={{ marginTop: 14, height: 300, borderRadius: radius.l, overflow: 'hidden', backgroundColor: '#000' }}>
          <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => { inspect(data); }} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        {scanning
          ? <Button label="Stop camera" size="m" variant="ghost" onPress={() => setScanning(false)} />
          : <Button label="Scan the new device" size="m" icon="qr" disabled={busy || (devices?.length ?? 0) >= max} onPress={startCamera} />}
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
        <Field value={pasted} onChangeText={(v) => { setPasted(v); setError(null); }} placeholder="sky://link/…" autoCapitalize="none" autoCorrect={false} style={{ flex: 1 }} accessibilityLabel="Link code" />
        <Button label="Check" size="m" variant="ink" disabled={!pasted.trim() || busy} onPress={() => inspect(pasted)} />
      </View>
      {pending ? (
        <View style={{ marginTop: 14, padding: 16, borderRadius: radius.l, backgroundColor: t.surface, borderWidth: 2, borderColor: t.danger, gap: 10 }} accessibilityLiveRegion="polite">
          <T v="h3">Link “{pending.name}” to your SKY?</T>
          <T>This device will be able to read all your messages, now and in the future, and send as you, until you remove it.</T>
          <T v="bodyStrong" color={t.danger}>Only link a device you own and are holding right now. If someone sent you this code or asked you to scan it, it’s a scam: SKY never asks you to scan a code to join, verify or get help.</T>
          <T v="small" muted>{`Code expires ${new Date(pending.expiresAt).toLocaleTimeString()}. Your other devices will be told.`}</T>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Button label="Yes, it’s my device" size="m" disabled={busy} onPress={approve} />
            <Button label="Cancel" size="m" variant="ghost" onPress={() => setPending(null)} />
          </View>
        </View>
      ) : null}
      {note ? <T v="small" style={{ marginTop: 10 }} accessibilityLiveRegion="polite">{note}</T> : null}
      {error ? <T v="small" color={t.danger} style={{ marginTop: 10 }} accessibilityLiveRegion="assertive">{error}</T> : null}

      <SectionLabel n="03">Security alerts · last 90 days</SectionLabel>
      {events.length === 0 ? <T v="small" muted>Nothing yet. You’ll see here when a device is added or removed, or your account is restored on a new phone.</T> : null}
      {events.map((e) => (
        <Row key={e.id} label={KIND[e.kind]} detail={`${e.device_name ? `${e.device_name} · ` : ''}${when(e.at)}`} />
      ))}
      <T v="small" muted style={{ marginTop: 12 }}>Not you? Remove the device above, then turn on Registration Lock in Settings.</T>
    </Screen>
  );
}
