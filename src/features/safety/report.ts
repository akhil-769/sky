/**
 * Reports (§20, §25): SKY can't read chats, so a report carries only the messages the
 * reporter picks, decrypted on their phone, in the order they were sent.
 */
export const REPORT_REASONS = [
  { value: 'spam', label: 'Spam' }, { value: 'harassment', label: 'Harassment' }, { value: 'abuse', label: 'Abuse' },
  { value: 'illegal', label: 'Illegal content' }, { value: 'impersonation', label: 'Impersonation' }, { value: 'other', label: 'Something else' },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]['value'];
export type ReportCandidate = { id: string; text: string };

/** The server's limit on evidence, in characters. */
export const EVIDENCE_MAX = 12_000;

/**
 * Only picked messages, in chat order, one per line, cut to the server's limit at a
 * line boundary where possible. Nothing picked means no evidence at all.
 */
export function buildEvidence(recent: readonly ReportCandidate[], picked: readonly string[]): string | undefined {
  const chosen = new Set(picked);
  const lines = recent.filter((m) => chosen.has(m.id)).map((m) => m.text.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (lines.length === 0) return undefined;
  let out = '';
  for (const l of lines) {
    const next = out ? `${out}\n${l}` : l;
    if ([...next].length > EVIDENCE_MAX) {
      if (!out) out = [...l].slice(0, EVIDENCE_MAX).join('');
      break;
    }
    out = next;
  }
  return out;
}
