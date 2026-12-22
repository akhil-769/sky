import React from 'react';
import { View } from 'react-native';
import { Screen, TopBar } from '@/ui/components/Screen';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { SectionLabel, Tag } from '@/ui/components/Controls';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius } from '@/ui/theme/tokens';
import { useMessenger } from '@/features/messaging/MessengerProvider';
import type { KtAlert, SelfKt } from '@/features/kt/transparency';

const WHY: Record<KtAlert['kind'], string> = {
  self_key: 'Someone may be trying to receive messages meant for you. If you didn’t just recover your account or reinstall SKY, contact SKY’s security team and tell your contacts to check your safety number.',
  self_missing: 'Your key should be in the public log within minutes. If it stays missing, SKY’s server may be hiding it.',
  rollback: 'The server showed an older log than it showed before. That shouldn’t happen.',
  split: 'The server signed two different logs for the same moment. This phone kept both as evidence.',
  bad_proof: 'An answer from the server didn’t check out against the log.',
  keys_changed: 'The keys this development build trusted for the log changed.',
};

function selfText(s: SelfKt): { tag: 'live' | 'planned' | 'prototype'; label: string; body: string } {
  switch (s.state) {
    case 'verified': return { tag: 'live', label: 'Checked', body: `Every version of your entry checks out, up to log epoch ${s.epoch}. Only your key has been published for you since this phone first checked.` };
    case 'pending': return { tag: 'planned', label: 'Waiting', body: 'Your key is queued for the next update of the log (every few seconds to minutes).' };
    case 'alert': return { tag: 'prototype', label: 'Problem', body: 'Something in the log doesn’t match this phone. See below.' };
    case 'unavailable':
      return { tag: 'planned', label: 'Not checked', body: s.why === 'no_pins'
        ? 'This build has no pinned log keys, so it doesn’t check the log. Official SKY builds do.'
        : s.why === 'no_core' ? 'Checking the log needs the SKY app (this preview can’t).' : 'Couldn’t reach SKY. It checks again later.' };
    default: return { tag: 'planned', label: 'Not yet', body: 'SKY checks when your keys are ready, then every few hours.' };
  }
}

/**
 * Key transparency (ADR-024): SKY publishes every account's identity key in a public,
 * append-only log. This phone checks your own entry and your contacts' against it, so
 * the server can't quietly swap a key.
 */
export default function KeyLog() {
  const { t } = useTheme();
  const { kt } = useMessenger();
  const st = selfText(kt.self);
  const open = kt.alerts.filter((a) => !a.acknowledged);
  return (
    <Screen>
      <TopBar kicker="Security" />
      <T v="h1">Public key log</T>
      <T muted style={{ marginTop: 8 }}>
        SKY publishes every account’s identity key in a public, append-only log (key transparency, using Meta’s audited AKD). Your phone checks the log, so SKY’s server can’t quietly give your contacts a different key for you, or you one for them, without it showing.
      </T>

      <SectionLabel n="01">Your entry</SectionLabel>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Tag kind={st.tag} text={st.label} />
      </View>
      <T v="small" muted style={{ marginTop: 8 }}>{st.body}</T>
      <Button label="Check now" size="s" variant="ghost" style={{ marginTop: 10, alignSelf: 'flex-start' }} onPress={kt.checkSelf} />

      <SectionLabel n={String(open.length).padStart(2, '0')}>Alerts</SectionLabel>
      {kt.alerts.length === 0 ? <T v="small" muted>None. Nothing in the log has contradicted this phone.</T> : null}
      {kt.alerts.map((a, i) => (
        <View key={`${a.kind}-${a.at}-${i}`} accessibilityLiveRegion={a.acknowledged ? 'none' : 'assertive'}
          style={{ marginTop: 10, padding: 14, borderRadius: radius.l, backgroundColor: t.surface, borderWidth: a.acknowledged ? 0 : 2, borderColor: t.danger, gap: 6 }}>
          <T v="bodyStrong" color={a.acknowledged ? t.textMuted : t.danger}>{a.detail}</T>
          <T v="small" muted>{WHY[a.kind]}</T>
          <T v="small" muted>{new Date(a.at).toLocaleString()}{a.acknowledged ? ' · acknowledged' : ''}</T>
          {!a.acknowledged ? <Button label="I’ve read this" size="s" variant="ghost" style={{ alignSelf: 'flex-start' }} onPress={() => kt.acknowledge(i)} /> : null}
        </View>
      ))}

      <SectionLabel n="·">What this does and doesn’t do</SectionLabel>
      <T v="small" muted>• The log is checked on this phone with SKY’s pinned keys; proofs that don’t verify are refused.</T>
      <T v="small" muted>• Anyone can audit that the log only ever grows (`sky-server kt-audit`).</T>
      <T v="small" muted>• It can’t stop a server from showing different people different logs, but every answer is signed, so a phone that sees two keeps proof. Comparing safety numbers in person is still the strongest check.</T>
    </Screen>
  );
}
