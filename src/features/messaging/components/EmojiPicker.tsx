import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { EMOJI_GROUPS, searchEmoji } from '@/features/messaging/emojiData';
import { Field } from '@/ui/components/Controls';
import { T } from '@/ui/components/T';
import { useTheme } from '@/ui/theme/ThemeProvider';

/** Any emoji as a reaction: one group at a time (light to render), or search by word. */
export function EmojiPicker({ selected, onPick }: { selected?: string; onPick: (emoji: string) => void }) {
  const { t } = useTheme();
  const [group, setGroup] = useState(EMOJI_GROUPS[0]!.id);
  const [q, setQ] = useState('');
  const shown = useMemo(() => (q.trim() ? searchEmoji(q) : EMOJI_GROUPS.find((g) => g.id === group)!.items.map(([e]) => e)), [q, group]);
  return (
    <View style={{ gap: 10 }}>
      <Field value={q} onChangeText={setQ} placeholder="Search emoji" accessibilityLabel="Search emoji" autoCorrect={false} />
      {!q.trim() ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 4 }}>
          {EMOJI_GROUPS.map((g) => (
            <Pressable key={g.id} onPress={() => setGroup(g.id)} accessibilityRole="tab" accessibilityState={{ selected: g.id === group }} accessibilityLabel={g.label}
              style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: g.id === group ? t.accent + '44' : 'transparent' }}>
              <Text style={{ fontSize: 20 }}>{g.icon}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <ScrollView style={{ maxHeight: 300 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {shown.map((e) => (
            <Pressable key={e} onPress={() => onPick(e)} accessibilityLabel={`React ${e}`}
              style={({ pressed }) => ({ width: '12.5%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: e === selected ? t.accent + '55' : pressed ? t.surfaceAlt : 'transparent', transform: [{ scale: pressed ? 1.25 : 1 }] })}>
              <Text style={{ fontSize: 28 }}>{e}</Text>
            </Pressable>
          ))}
        </View>
        {!shown.length ? <T v="small" muted align="center" style={{ padding: 20 }}>No emoji match “{q.trim()}”.</T> : null}
      </ScrollView>
    </View>
  );
}
