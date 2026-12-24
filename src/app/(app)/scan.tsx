import React, { useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Platform, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, SectionLabel, Tag } from '@/ui/components/Controls';
import { ContactAvatar } from '@/ui/components/People';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { parseQrLink, useSkyApi } from '@/features/identity/api';
import { parseJoinLink } from '@/features/groups/links';
import type { Profile } from '@/features/identity/types';
import { DEFAULT_AVATAR, sanitizeAvatar } from '@/features/avatar/config';
import { describeError } from '@/net/api';

/**
 * Scan or paste a SKY QR link. The camera permission is requested only when
 * the person taps "Scan with camera", never earlier. Every scanned value is
 * validated as a SKY link before anything is sent to the server, and the server
 * is asked who it belongs to before any request is sent.
 */
export default function Scan() {
  const { t } = useTheme();
  const api = useSkyApi();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [pasted, setPasted] = useState('');
  const [found, setFound] = useState<{ token: string; profile: Profile } | null>(null);
  const [sent, setSent] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const { t: linked } = useLocalSearchParams<{ t?: string }>();

  const handle = async (raw: string) => {
    if (busy.current) return;
    const join = parseJoinLink(raw);
    if (join) {
      // A group invite: show it (never joins by itself).
      router.push({ pathname: '/join/[t]', params: { t: `${join.token}.${join.key}` } });
      return;
    }
    const token = parseQrLink(raw);
    if (!token) {
      // A device-link code here is how QR phishing works ("scan to add me").
      setError(raw.trim().startsWith('sky://link/')
        ? 'That’s a code for linking a device to an account, not a person. Never scan one someone sent you: it would let them read your messages.'
        : 'That isn’t a SKY code.');
      return;
    }
    busy.current = true;
    setError(null);
    try {
      setFound({ token, profile: await api.resolveQr(token) });
      setScanning(false);
    } catch (e) {
      setError(describeError(e) === 'Not found.' ? 'That code doesn’t work any more. Ask them to show it again.' : describeError(e));
    } finally {
      busy.current = false;
    }
  };

  // Opened from a sky://add/… link: preview it (never auto-send).
  useEffect(() => {
    if (!linked) return;
    const id = setTimeout(() => { handle(linked); }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per link
  }, [linked]);

  const startCamera = async () => {
    const p = permission?.granted ? permission : await requestPermission();
    if (p.granted) setScanning(true);
    else setError('Camera is off for SKY. You can paste their link instead, or allow the camera in system settings.');
  };

  const send = async () => {
    if (!found) return;
    try {
      setSent(await api.redeemQr(found.token));
      setFound(null);
    } catch (e) {
      setError(describeError(e));
    }
  };

  return (
    <Screen>
      <TopBar kicker="Scan a SKY code" />
      <T v="h1">Add someone{'\n'}you met.</T>
      <T muted style={{ marginTop: 8 }}>Scanning sends them a request. Nothing connects until they accept.</T>

      {scanning ? (
        <View style={{ marginTop: 20, height: 320, borderRadius: radius.l, overflow: 'hidden', backgroundColor: '#000' }}>
          <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => { handle(data); }} />
          <View pointerEvents="none" style={{ position: 'absolute', inset: 40, borderWidth: 3, borderColor: t.accent, borderRadius: radius.m }} />
        </View>
      ) : null}

      {!found && !sent ? (
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 20, flexWrap: 'wrap' }}>
          {scanning
            ? <Button label="Stop camera" size="m" variant="ghost" onPress={() => setScanning(false)} />
            : <Button label="Scan with camera" size="m" icon="qr" onPress={startCamera} />}
        </View>
      ) : null}
      {!scanning && !found && !sent ? (
        <T v="small" muted style={{ marginTop: 8 }}>{Platform.OS === 'web' ? 'Your browser will ask first.' : 'Your phone will ask first. SKY uses the camera only while this screen is scanning.'}</T>
      ) : null}

      {found ? (
        <View style={{ marginTop: 20, padding: 16, borderRadius: radius.l, backgroundColor: t.surface, gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <ContactAvatar avatar={found.profile.avatar ? sanitizeAvatar(found.profile.avatar) : DEFAULT_AVATAR} size={52} />
            <View style={{ flex: 1 }}>
              <T v="h3">@{found.profile.username}</T>
              <T v="code" muted>{found.profile.sky_id}</T>
            </View>
          </View>
          <T v="small" muted>Check the SKY ID matches the one on their screen.</T>
          {found.profile.connected ? <Tag kind="live" text="Already connected" /> : (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button label={found.profile.request === 'outgoing' ? 'Already requested' : 'Send request'} size="m" disabled={found.profile.request === 'outgoing'} onPress={send} />
              <Button label="Cancel" size="m" variant="ghost" onPress={() => setFound(null)} />
            </View>
          )}
        </View>
      ) : null}

      {sent ? (
        <View style={{ marginTop: 20, padding: 16, borderRadius: radius.l, backgroundColor: t.surface, gap: 6 }} accessibilityLiveRegion="polite">
          <T v="h3">{sent.status === 'connected' ? `You’re connected with @${sent.username}` : `Request sent to @${sent.username}`}</T>
          <T v="small" muted>{sent.status === 'connected' ? 'They had already asked you.' : 'They’ll see it in Requests.'}</T>
        </View>
      ) : null}

      {error ? <T v="small" color={t.danger} style={{ marginTop: 12 }} accessibilityLiveRegion="assertive">{error}</T> : null}

      <SectionLabel n="01">Or paste their link</SectionLabel>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <Field value={pasted} onChangeText={(v) => { setPasted(v); setError(null); }} placeholder="sky://add/…" autoCapitalize="none" autoCorrect={false} style={{ flex: 1 }} accessibilityLabel="SKY link" />
        <Button label="Check" size="m" variant="ink" disabled={!pasted.trim()} onPress={() => handle(pasted)} />
      </View>
    </Screen>
  );
}
