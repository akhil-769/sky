import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field } from '@/ui/components/Controls';
import { QR } from '@/ui/components/QR';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { useSession, type PendingLink } from '@/features/identity/session';
import { e2eeAvailable } from '@/features/security/signal/appSignal';
import { ApiError, describeError } from '@/net/api';

/**
 * New device: link to an account that lives on another device. Shows a QR the
 * other device scans; nothing about the account is here until it approves.
 */
export default function Link() {
  const { t } = useTheme();
  const session = useSession();
  const [name, setName] = useState('My new device');
  const [link, setLink] = useState<PendingLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const polling = useRef(false);

  useEffect(() => {
    if (!link) return;
    const tick = async () => {
      if (polling.current) return;
      if (!link.approved() && Date.now() > link.expiresAt) { setLink(null); setError('The code expired. Make a new one.'); return; }
      polling.current = true;
      try {
        if ((await link.poll()) === 'linked') router.replace('/');
        else if (link.approved()) setFinishing(true);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'link_payload') {
          setLink(null);
          setError('The other device’s answer couldn’t be opened. Remove this device under Linked devices there, then start again.');
        } else if (link.approved()) {
          // Approved but not finished: keep trying (every 2 s) rather than give up.
          setFinishing(true);
          setError(`Approved, but finishing set-up failed (${describeError(e)}). Retrying… If it keeps failing, remove “${name.trim() || 'My new device'}” under Linked devices on your other device and start again.`);
        } else {
          setLink(null);
          setError(describeError(e));
        }
      } finally {
        polling.current = false;
      }
    };
    const id = setInterval(tick, 2000);
    return () => clearInterval(id);
  }, [link, name]);

  const start = async () => {
    setError(null);
    setFinishing(false);
    try { setLink(await session.startLink(name.trim().slice(0, 40) || 'My new device')); } catch (e) { setError(describeError(e)); }
  };

  if (!e2eeAvailable()) {
    return (
      <Screen>
        <TopBar kicker="Link to my SKY" />
        <T v="h1">Needs the app.</T>
        <T muted style={{ marginTop: 8 }}>Linking moves your keys end to end. That needs the SKY app on a phone or tablet, not this preview.</T>
      </Screen>
    );
  }

  return (
    <Screen>
      <TopBar kicker="Link to my SKY" />
      <T v="h1">Link this device.</T>
      <T muted style={{ marginTop: 8 }}>On the device that has your SKY: Settings → Linked devices → Scan the new device. Your chats and keys come over sealed to this device; the server can’t open them.</T>
      {link ? (
        <View style={{ marginTop: 22, alignItems: 'center', gap: 14 }}>
          <View style={{ padding: 16, borderRadius: radius.l, backgroundColor: '#fff' }}>
            <QR value={link.qr} size={240} />
          </View>
          <T v="small" muted accessibilityLiveRegion="polite">{finishing ? 'Approved. Bringing over your keys and chats…' : 'Waiting for your other device… The code works for 10 minutes and only once.'}</T>
          {finishing ? null : <Button label="Cancel" size="m" variant="ghost" onPress={() => setLink(null)} />}
        </View>
      ) : (
        <View style={{ marginTop: 22, gap: 12 }}>
          <T v="bodyStrong">Name this device</T>
          <Field value={name} onChangeText={setName} maxLength={40} accessibilityLabel="Device name" />
          <Button label="Show my link code" icon="qr" full onPress={start} />
        </View>
      )}
      {error ? <T v="small" color={t.danger} style={{ marginTop: 12 }} accessibilityLiveRegion="assertive">{error}</T> : null}
    </Screen>
  );
}
