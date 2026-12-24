import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, Row, SectionLabel, Segmented, Tag } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import {
  OFF, ORBOT, applySetting, loadSetting, networkProtectionSupported, parseSetting, saveSetting, testConnection,
  type NetSetting, type ProxyKind,
} from '@/features/network/networkProtection';

export default function NetworkProtection() {
  const { t } = useTheme();
  const supported = networkProtectionSupported();
  const [current, setCurrent] = useState<NetSetting>(OFF);
  const [kind, setKind] = useState<ProxyKind>('socks');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [test, setTest] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle');
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => { loadSetting().then((s) => { setCurrent(s); if (s.mode === 'custom') { setKind(s.kind); setHost(s.host); setPort(String(s.port)); } }).catch(() => {}); }, []);

  const choose = async (s: NetSetting) => {
    if (!applySetting(s)) { setNote('That couldn’t be applied. Check the address and port.'); return; }
    await saveSetting(s);
    setCurrent(s);
    setTest('idle');
    setNote(s.mode === 'off' ? 'Off. SKY connects directly again.' : 'On for new connections. Close and reopen SKY so every connection uses it.');
  };
  const runTest = async () => { setTest('testing'); setTest((await testConnection()) ? 'ok' : 'fail'); };
  const custom = parseSetting({ mode: 'custom', kind, host: host.trim(), port: Number(port) });

  return (
    <Screen>
      <TopBar kicker="Privacy" />
      <T v="h1">Network Protection</T>
      <T muted style={{ marginTop: 6 }}>Optional. Sends all of SKY’s traffic through Tor or a proxy you choose, so SKY’s server sees the proxy’s address instead of yours.</T>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
        <Tag kind={current.mode === 'off' ? 'planned' : 'live'} text={current.mode === 'off' ? 'Off' : current.mode === 'tor' ? 'Tor (Orbot)' : `Proxy ${current.host}:${current.port}`} />
      </View>

      {!supported ? (
        <View style={{ marginTop: 20, gap: 8 }}>
          <T v="bodyStrong">Not available in this build</T>
          <T v="small" muted>Network Protection works in the Android app. On iPhone, apps can’t route their own connections through Tor; use a system-wide VPN such as Orbot for iOS or Onion Browser’s VPN mode instead, which protects every app.</T>
        </View>
      ) : (
        <>
          <SectionLabel>Route</SectionLabel>
          <Row label="Off" detail="Connect directly (default)" right={current.mode === 'off' ? <Tag kind="live" text="On" /> : undefined} onPress={() => choose(OFF)} />
          <Row label="Tor via Orbot" detail={`Orbot must be running. SKY uses its SOCKS port ${ORBOT.host}:${ORBOT.port}.`} right={current.mode === 'tor' ? <Tag kind="live" text="On" /> : undefined} onPress={() => choose({ mode: 'tor' })} />

          <SectionLabel>Your own proxy</SectionLabel>
          <Segmented<ProxyKind> label="Proxy type" value={kind} onChange={setKind} options={[{ value: 'socks', label: 'SOCKS5' }, { value: 'http', label: 'HTTP(S) CONNECT' }]} />
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <Field value={host} onChangeText={setHost} placeholder="proxy.example.org" autoCapitalize="none" autoCorrect={false} style={{ flex: 1 }} accessibilityLabel="Proxy host" />
            <Field value={port} onChangeText={(v) => setPort(v.replace(/[^0-9]/g, '').slice(0, 5))} placeholder="1080" keyboardType="number-pad" style={{ width: 90 }} accessibilityLabel="Proxy port" />
          </View>
          <Button label="Use this proxy" size="m" style={{ marginTop: 10 }} disabled={custom.mode !== 'custom'} onPress={() => choose(custom)} />
          {note ? <T v="small" color={t.accentText} style={{ marginTop: 10 }}>{note}</T> : null}

          <SectionLabel>Check</SectionLabel>
          <Button label={test === 'testing' ? 'Testing…' : 'Test connection to SKY'} variant="ghost" icon="check" disabled={test === 'testing'} onPress={runTest} />
          {test === 'ok' ? <T v="small" color={t.accentText}>SKY’s server answered{current.mode === 'off' ? '' : ' through the route above'}.</T> : null}
          {test === 'fail' ? <T v="small" color={t.danger}>No answer. If a proxy is on, SKY won’t fall back to a direct connection: check that Orbot or your proxy is running.</T> : null}
        </>
      )}

      <SectionLabel>What it does and doesn’t do</SectionLabel>
      <T v="small" muted>• Hides your IP address from SKY’s server. With Tor, also from your network: it sees Tor, not SKY.</T>
      <T v="small" muted>• Fails closed: if the proxy stops, SKY stops connecting instead of going around it.</T>
      <T v="small" muted>• Name lookups go through the proxy too (SOCKS), and encryption stays end to end to SKY, with certificate pinning.</T>
      <T v="small" muted>• It doesn’t hide your account: SKY still knows it’s you, and when you’re online. A custom proxy’s operator sees that you connect to SKY.</T>
      <T v="small" muted>• Messages arrive more slowly over Tor. Push notifications don’t go through Tor: they come through Google Play services, which sees only that a push arrived.</T>
      <T v="small" muted>• It isn’t anonymity. Nothing is.</T>
    </Screen>
  );
}
