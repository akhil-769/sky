import React, { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { QR } from '@/ui/components/QR';
import { SectionLabel, Tag, Toggle } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { palette, radius } from '@/ui/theme/tokens';
import { useMessenger, type SafetyInfo } from '@/features/messaging/MessengerProvider';
import type { ContactKt } from '@/features/kt/transparency';
import { groupDigits } from '@/features/security/signal/safetyFormat';

/**
 * Safety numbers (Signal's, from libsignal): the same 60 digits on both phones if
 * no one is in the middle. Compare them in person, or scan each other's code.
 * The camera is asked for only when "Scan their code" is tapped.
 */
export default function SafetyNumber() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const { t } = useTheme();
  const msgr = useMessenger();
  const [info, setInfo] = useState<SafetyInfo | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<'match' | 'mismatch' | null>(null);
  const [scanning, setScanning] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const busy = useRef(false);
  const [log, setLog] = useState<ContactKt | null>(null);
  const { ktContact } = msgr;
  useEffect(() => {
    let live = true;
    ktContact(name).then((r) => { if (live) setLog(r); }, () => { if (live) setLog({ state: 'unavailable', why: 'offline' }); });
    return () => { live = false; };
  }, [ktContact, name]);

  const { safety, e2ee } = msgr;
  const fetchInfo = useCallback(() => safety(name).then(
    (i) => ({ info: i, error: null }),
    () => ({ info: null, error: e2ee === 'unavailable' ? 'Safety numbers need the SKY app; this preview has no encryption keys.' : 'Couldn’t load the safety number. Try again in a moment.' }),
  ), [safety, e2ee, name]);
  const load = useCallback(async () => {
    const r = await fetchInfo();
    setInfo(r.info);
    setError(r.error);
  }, [fetchInfo]);
  useEffect(() => {
    let live = true;
    fetchInfo().then((r) => { if (live) { setInfo(r.info); setError(r.error); } });
    return () => { live = false; };
  }, [fetchInfo]);

  const onScan = async (data: string) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const ok = await msgr.verifyScan(name, data);
      setResult(ok ? 'match' : 'mismatch');
      setScanning(false);
      await load();
    } finally {
      busy.current = false;
    }
  };

  const startCamera = async () => {
    const p = permission?.granted ? permission : await requestPermission();
    if (p.granted) { setResult(null); setScanning(true); } else setError('Camera is off for SKY. Compare the numbers by reading them instead.');
  };

  return (
    <Screen>
      <TopBar kicker="Safety number" />
      <T v="h1">@{name}</T>
      <T muted style={{ marginTop: 8 }}>
        If these 60 digits match what @{name} sees, your messages go only to them: no one is in the middle.
      </T>

      {info?.needsApproval ? (
        <View style={{ marginTop: 16, padding: 16, borderRadius: radius.l, backgroundColor: t.surface, borderWidth: 2, borderColor: t.danger, gap: 10 }} accessibilityLiveRegion="assertive">
          <T v="h3" color={t.danger}>Their safety number changed</T>
          <T v="small">You had verified @{name}. A new number usually means a new phone, but check with them before you continue. Sending is paused until you approve.</T>
          <Button label="I checked: approve the new number" size="m" onPress={async () => { await msgr.approveKey(name); await load(); }} />
        </View>
      ) : null}

      {info === undefined ? <T muted style={{ marginTop: 24 }}>Loading…</T> : null}
      {info === null && !error ? (
        <T muted style={{ marginTop: 24 }}>No keys yet. Send or receive one message with @{name} and the number appears here.</T>
      ) : null}

      {info ? (
        <>
          <View style={{ marginTop: 20, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {info.verified ? <Tag kind="live" text="Verified" /> : <Tag kind="planned" text="Not verified" />}
          </View>
          <View style={{ marginTop: 14, padding: 16, borderRadius: radius.l, backgroundColor: t.surface, flexDirection: 'row', flexWrap: 'wrap', rowGap: 10 }}
            accessible accessibilityLabel={`Safety number: ${groupDigits(info.digits).join(', ')}`}>
            {groupDigits(info.digits).map((g, i) => (
              <View key={i} style={{ width: '33.3%', alignItems: 'center' }}>
                <T v="code" style={{ fontSize: 20, lineHeight: 26, letterSpacing: 2 }}>{g}</T>
              </View>
            ))}
          </View>

          <SectionLabel n="01">Scan in person</SectionLabel>
          <View style={{ alignItems: 'center', marginTop: 8, padding: 16, borderRadius: radius.l, backgroundColor: palette.softWhite }}>
            <QR value={info.qr} size={200} bg={palette.softWhite} />
          </View>
          {scanning ? (
            <View style={{ marginTop: 12, height: 300, borderRadius: radius.l, overflow: 'hidden', backgroundColor: '#000' }}>
              <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => { onScan(data); }} />
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
            {scanning
              ? <Button label="Stop camera" size="m" variant="ghost" onPress={() => setScanning(false)} />
              : <Button label="Scan their code" size="m" icon="qr" onPress={startCamera} />}
          </View>
          {result === 'match' ? <T v="small" color={t.accentText} style={{ marginTop: 8 }} accessibilityLiveRegion="polite">It matches. @{name} is now verified.</T> : null}
          {result === 'mismatch' ? (
            <T v="small" color={t.danger} style={{ marginTop: 8 }} accessibilityLiveRegion="assertive">
              That code doesn’t match. Make sure you scanned @{name}’s safety code for this chat. If it still doesn’t match, someone may be in the middle.
            </T>
          ) : null}

          <SectionLabel n="02">Or compare by reading</SectionLabel>
          <View style={{ marginTop: 8 }}>
            <Toggle label="I compared the numbers and they match" value={info.verified} onChange={async (v) => { await msgr.setVerified(name, v); await load(); }} />
          </View>
          <T v="small" muted style={{ marginTop: 8 }}>
            Verified people are protected: if their number ever changes, SKY pauses sending until you check it again.
          </T>
        </>
      ) : null}

      <SectionLabel n="03">Public key log</SectionLabel>
      <LogStatus log={log} name={name} />
      <Button label="About the public key log" size="s" variant="ghost" style={{ marginTop: 8, alignSelf: 'flex-start' }} onPress={() => router.push('/key-log')} />

      {error ? <T v="small" color={t.danger} style={{ marginTop: 12 }}>{error}</T> : null}
    </Screen>
  );
}

function LogStatus({ log, name }: { log: ContactKt | null; name: string }) {
  const { t } = useTheme();
  if (!log) return <T v="small" muted>Checking…</T>;
  const [tag, label, body, danger] = ((): [ 'live' | 'planned' | 'prototype', string, string, boolean] => {
    switch (log.state) {
      case 'verified': return ['live', 'Matches', `The key this phone uses for @${name} is the one in SKY’s public log (epoch ${log.epoch}).`, false];
      case 'changed': return ['prototype', 'Different', `@${name}’s key in the public log isn’t the one this phone uses. A new phone or reinstall explains it, and their next message brings the new key. Otherwise compare safety numbers.`, true];
      case 'deleted': return ['planned', 'Deleted', `The log says @${name}’s account was deleted.`, true];
      case 'pending': return ['planned', 'Waiting', `@${name} isn’t in the log yet (new accounts appear within minutes).`, false];
      case 'failed': return ['prototype', 'Problem', 'The server’s answer didn’t check out. See Settings › Public key log.', true];
      default: return ['planned', 'Not checked', log.why === 'no_pins' ? 'This build doesn’t check the log.' : log.why === 'no_core' ? 'Needs the SKY app.' : 'Couldn’t reach SKY right now.', false];
    }
  })();
  return (
    <View style={{ gap: 6 }} accessibilityLiveRegion={danger ? 'assertive' : 'polite'}>
      <View style={{ flexDirection: 'row' }}><Tag kind={tag} text={label} /></View>
      <T v="small" color={danger ? t.danger : t.textMuted}>{body}</T>
    </View>
  );
}
