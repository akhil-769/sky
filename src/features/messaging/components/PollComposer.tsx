import React, { useState } from 'react';
import { View } from 'react-native';
import { POLL_MAX, POLL_OPTION_MAX, POLL_QUESTION_MAX, draftPoll } from '@/features/messaging/reactions';
import { Button, IconButton } from '@/ui/components/Button';
import { Field, Toggle } from '@/ui/components/Controls';
import { T } from '@/ui/components/T';
import { useTheme } from '@/ui/theme/ThemeProvider';

/** Make a poll: a question, 2–12 options (a new empty one appears as you fill the last), one or several answers. */
export function PollComposer({ onSend }: { onSend: (poll: { question: string; options: { id: string; label: string }[]; multi: boolean }) => void }) {
  const { t } = useTheme();
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const draft = draftPoll(question, options);

  const setOption = (i: number, v: string) => setOptions((list) => {
    const next = list.map((x, j) => (j === i ? v : x));
    if (i === next.length - 1 && v.trim() && next.length < POLL_MAX) next.push('');
    return next;
  });
  const remove = (i: number) => setOptions((list) => (list.length > 2 ? list.filter((_, j) => j !== i) : list));

  return (
    <View style={{ gap: 12 }}>
      <Field value={question} onChangeText={setQuestion} placeholder="Ask a question" maxLength={POLL_QUESTION_MAX} autoFocus accessibilityLabel="Poll question" />
      <T v="label" muted>Options</T>
      {options.map((o, i) => (
        <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Field value={o} onChangeText={(v) => setOption(i, v)} placeholder={`Option ${i + 1}`} maxLength={POLL_OPTION_MAX} style={{ flex: 1 }} accessibilityLabel={`Option ${i + 1}`} />
          {options.length > 2 ? <IconButton name="close" label={`Remove option ${i + 1}`} size={36} color={t.textMuted} onPress={() => remove(i)} /> : null}
        </View>
      ))}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1 }}>
          <T v="bodyStrong">Allow several answers</T>
          <T v="small" muted>Otherwise each person picks one.</T>
        </View>
        <Toggle label="Allow several answers" value={multi} onChange={setMulti} />
      </View>
      <Button label="Send poll" variant="accent" full disabled={!draft} onPress={() => draft && onSend({ ...draft, multi })} />
      <T v="small" muted>{draft ? 'Votes are end-to-end encrypted and disappear with the poll.' : `Needs a question and at least two different options (up to ${POLL_MAX}).`}</T>
    </View>
  );
}
