/** The report form for groups and 1:1 chats: reason, the messages to include, and block. */
import React, { useState } from 'react';
import { View } from 'react-native';
import { T } from '@/ui/components/T';
import { Button } from '@/ui/components/Button';
import { Row, Segmented, Toggle } from '@/ui/components/Controls';
import { Press } from '@/ui/components/Press';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { describeError } from '@/net/api';
import { REPORT_REASONS, buildEvidence, type ReportCandidate, type ReportReason } from './report';

export function ReportForm({ recent, intro, blockLabel, onSend, emptyNote = 'No messages from them to include. You can still send the report.' }: {
  recent: ReportCandidate[];
  intro: string;
  /** Shown when there are no messages to pick; null for none. */
  emptyNote?: string | null;
  blockLabel: string;
  onSend: (reason: ReportReason, evidence: string | undefined, block: boolean) => Promise<void>;
}) {
  const { t } = useTheme();
  const [reason, setReason] = useState<ReportReason>('spam');
  const [picked, setPicked] = useState<string[]>([]);
  const [block, setBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = REPORT_REASONS.slice(0, 3);
  const rest = REPORT_REASONS.slice(3);
  return (
    <View style={{ gap: 8 }}>
      <Segmented label="Reason" options={[...first]} value={first.some((r) => r.value === reason) ? reason : ''} onChange={(v) => setReason(v as ReportReason)} />
      <Segmented label="Reason" options={[...rest]} value={rest.some((r) => r.value === reason) ? reason : ''} onChange={(v) => setReason(v as ReportReason)} />
      <T v="small" muted>{intro}</T>
      {recent.length === 0 && emptyNote ? <T v="small" muted>{emptyNote}</T> : null}
      {recent.map((m) => {
        const on = picked.includes(m.id);
        return (
          <Press key={m.id} onPress={() => setPicked(on ? picked.filter((x) => x !== m.id) : [...picked, m.id])} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={m.text}
            style={{ flexDirection: 'row', gap: 10, alignItems: 'center', paddingVertical: 6 }}>
            <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: on ? t.accent : t.line, backgroundColor: on ? t.accent : 'transparent' }} />
            <T v="small" style={{ flex: 1 }} numberOfLines={2}>{m.text}</T>
          </Press>
        );
      })}
      <Row label={blockLabel} right={<Toggle label={blockLabel} value={block} onChange={setBlock} />} />
      {error ? <T v="small" color={t.danger}>{error}</T> : null}
      <Button label={busy ? 'Sending…' : 'Send report'} full disabled={busy} onPress={async () => {
        setBusy(true);
        setError(null);
        try {
          await onSend(reason, buildEvidence(recent, picked), block);
        } catch (e) {
          setError(describeError(e));
          setBusy(false);
        }
      }} />
    </View>
  );
}
