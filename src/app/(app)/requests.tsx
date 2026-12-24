import React, { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Screen, TopBar } from '@/ui/components/Screen';
import { Code, T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Field, SectionLabel, Tag } from '@/ui/components/Controls';
import { EmptyState } from '@/ui/components/EmptyState';
import { Press } from '@/ui/components/Press';
import { ContactAvatar } from '@/ui/components/People';
import { useSheet } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { useActions, useAppState } from '@/state/store';
import type { MessageRequest } from '@/state/types';
import { matchesFilter } from '@/features/safety/filters';
import { formatAgo } from '@/lib/time';
import { useNow } from '@/ui/hooks';
import { useSkyApi } from '@/features/identity/api';
import type { ConnectionRequest } from '@/features/identity/types';
import { DEFAULT_AVATAR, sanitizeAvatar } from '@/features/avatar/config';
import { describeError } from '@/net/api';
import { ReportForm } from '@/features/safety/ReportForm';

export default function Requests() {
  const { t } = useTheme();
  const { requests, settings } = useAppState();
  const a = useActions();
  const [newFilter, setNewFilter] = useState('');
  const [showFiltered, setShowFiltered] = useState(false);
  const clean = requests.filter((r) => !matchesFilter(r, settings.requestFilters));
  const filtered = requests.filter((r) => matchesFilter(r, settings.requestFilters));
  const api = useSkyApi();
  const [incoming, setIncoming] = useState<ConnectionRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.requests().then((r) => { setIncoming(r.incoming); setError(null); }).catch((e) => setError(describeError(e)));
  }, [api]);
  useFocusEffect(load);
  const act = (fn: () => Promise<unknown>) => { fn().then(load).catch((e) => setError(describeError(e))); };
  const sheet = useSheet();
  const reportRequest = (username: string) => sheet.sheet({
    title: `Report @${username}`,
    render: (close) => <ReportForm recent={[]} emptyNote={null}
      intro="They haven’t been able to message you, so a request report has only the reason. SKY’s safety team sees who sent it and when."
      blockLabel={`Also block @${username}`}
      onSend={async (reason, evidence, block) => {
        await api.reportAccount(username, reason, evidence);
        if (block) await api.block(username);
        close();
        load();
      }} />,
  });

  return (
    <Screen>
      <TopBar kicker="Requests" />
      <T v="h1">Requests</T>
      <T muted style={{ marginTop: 6 }}>People who want to connect. Nothing reaches you until you accept, and declining is silent.</T>

      <SectionLabel n="01">Want to connect</SectionLabel>
      {error ? <T v="small" color={t.danger} style={{ marginTop: 10 }}>{error}</T> : null}
      {incoming?.length === 0 ? <T v="small" muted style={{ marginTop: 10 }}>No one waiting.</T> : null}
      {incoming?.map((r) => (
        <View key={r.id} style={{ marginTop: 12, padding: 16, borderRadius: radius.l, backgroundColor: t.surface, gap: 12 }}>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <ContactAvatar avatar={r.profile.avatar ? sanitizeAvatar(r.profile.avatar) : DEFAULT_AVATAR} size={44} />
            <View style={{ flex: 1 }}>
              <T v="bodyStrong">{r.profile.display_name ?? `@${r.profile.username}`}</T>
              <T v="small" muted>{r.profile.display_name ? `@${r.profile.username} · ` : ''}<Code>{r.profile.sky_id}</Code> · {r.via === 'qr' ? 'scanned your QR' : 'found your username'}</T>
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Button label="Accept" size="s" onPress={() => act(() => api.accept(r.id))} />
            <Button label="Decline" size="s" variant="ghost" onPress={() => act(() => api.dropRequest(r.id))} />
            <Button label="Block" size="s" variant="danger" onPress={() => act(() => api.block(r.profile.username))} />
            <Button label="Report" size="s" variant="outline" onPress={() => reportRequest(r.profile.username)} />
          </View>
        </View>
      ))}

      {requests.length ? (
        <>
          <SectionLabel n="02">Message requests</SectionLabel>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 8 }}>
            <Tag kind="prototype" text="Prototype" /><T v="small" muted style={{ flex: 1 }}>Sample messages, to show filters and blurred images. In SKY, strangers can only send a connection request above: nothing they write reaches you until you accept.</T>
          </View>
        </>
      ) : null}

      {incoming?.length === 0 && clean.length === 0 && filtered.length === 0 ? <EmptyState scene="people" title="All clear." body="When someone asks to connect, you decide here." /> : null}
      {clean.map((r) => <RequestCard key={r.id} r={r} />)}

      {filtered.length ? (
        <>
          <SectionLabel n="⌀">{`Filtered · ${filtered.length}`}</SectionLabel>
          {showFiltered ? filtered.map((r) => <RequestCard key={r.id} r={r} filteredBy={matchesFilter(r, settings.requestFilters) ?? undefined} />) : (
            <Button label={`Show ${filtered.length} filtered`} size="s" variant="ghost" onPress={() => setShowFiltered(true)} style={{ marginTop: 10 }} />
          )}
        </>
      ) : null}

      <SectionLabel n="03">Keyword & emoji filters</SectionLabel>
      <T v="small" muted style={{ marginTop: 8 }}>Filters run on your phone. Matching requests are tucked away here, and the sender isn’t told.</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
        {settings.requestFilters.map((f) => (
          <Press key={f} onPress={() => a.updateSettings({ requestFilters: settings.requestFilters.filter((x) => x !== f) })} accessibilityLabel={`Remove filter ${f}`}
            style={{ flexDirection: 'row', gap: 6, alignItems: 'center', paddingHorizontal: 12, height: 34, borderRadius: 17, backgroundColor: t.surfaceAlt }}>
            <T v="mono">{f}</T><T v="mono" muted>×</T>
          </Press>
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
        <Field value={newFilter} onChangeText={setNewFilter} placeholder="add a word or emoji" style={{ flex: 1 }} accessibilityLabel="New filter" maxLength={30} />
        <Button label="Add" size="m" variant="ink" disabled={!newFilter.trim()} onPress={() => {
          const v = newFilter.trim();
          if (!settings.requestFilters.includes(v)) a.updateSettings({ requestFilters: [...settings.requestFilters, v] });
          setNewFilter('');
        }} />
      </View>
    </Screen>
  );
}

function RequestCard({ r, filteredBy }: { r: MessageRequest; filteredBy?: string }) {
  const { t } = useTheme();
  const a = useActions();
  const sheet = useSheet();
  const [revealed, setRevealed] = useState(false);
  const now = useNow(60_000);
  return (
    <View style={{ marginTop: 18, padding: 16, borderRadius: radius.l, backgroundColor: t.surface, gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <ContactAvatar avatar={r.from.avatar} size={44} />
        <View style={{ flex: 1 }}>
          <T v="bodyStrong">@{r.from.username}</T>
          <T v="small" muted>{formatAgo(now - r.receivedAt)}{filteredBy ? ` · matched “${filteredBy}”` : ''}</T>
        </View>
      </View>
      <T>{r.text}</T>
      {r.hasImage ? (
        <Press onPress={() => setRevealed(true)} accessibilityLabel={revealed ? 'Image from request' : 'Blurred image. Tap to view'} scaleTo={0.98}
          style={{ height: 160, borderRadius: radius.m, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
          <Svg width="100%" height="100%" style={{ position: 'absolute' }}>
            <Defs><LinearGradient id="g" x1="0" y1="0" x2="1" y2="1"><Stop offset="0" stopColor="#FF7A3D" /><Stop offset="1" stopColor="#5B2BD9" /></LinearGradient></Defs>
            <Rect width="100%" height="100%" fill="url(#g)" />
            {revealed ? <><Circle cx="30%" cy="55%" r={34} fill="#C8FF2E" /><Circle cx="62%" cy="40%" r={22} fill="#FF5FA2" /></> : null}
          </Svg>
          {!revealed ? <View style={{ position: 'absolute', inset: 0, backgroundColor: '#0B0D17CC', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            <T v="label" color="#FFF">Blurred · from a non-friend</T>
            <T v="small" color="#FFFFFFAA">Tap to view</T>
          </View> : null}
        </Press>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        <Button label="Accept" size="s" onPress={() => a.acceptRequest(r.id)} />
        <Button label="Delete" size="s" variant="ghost" onPress={() => a.rejectRequest(r.id)} />
        <Button label="Block" size="s" variant="danger" onPress={() => a.blockRequest(r.id)} />
        <Button label="Report" size="s" variant="outline" onPress={() => sheet.show({ title: 'Report a request', kind: 'notice', body: 'This is a sample, so there’s no one to report. Real connection requests above have a Report button.' })} />
      </View>
    </View>
  );
}
