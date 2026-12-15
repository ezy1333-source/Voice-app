import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { DraftCard, NoteCard, TaskRow } from '@/components/items';
import { Button } from '@/components/ui';
import { useStore } from '@/lib/store';
import { useTheme } from '@/lib/theme';

// Items the AI wasn't sure about. Fix what's wrong (date, person, task), then
// tap "Looks right". Nothing here was guessed.

export default function Review() {
  const c = useTheme();
  const { items, update } = useStore();
  const list = items.filter(i => i.status === 'open' && i.review);
  return (
    <ScrollView contentContainerStyle={s.wrap}>
      <Text style={{ color: c.mute, fontSize: 15 }}>These need a quick look. Fix anything that's wrong, then tap "Looks right".</Text>
      {!list.length && <Text style={{ color: c.mute, fontSize: 16, paddingVertical: 24 }}>Nothing to review.</Text>}
      {list.map(it => (
        <View key={it.id} style={[s.card, { borderColor: c.line }]}>
          <Text style={{ color: c.red, fontSize: 14 }}>{it.review!.reason}</Text>
          {it.kind === 'task' && <TaskRow it={it} highlight />}
          {it.kind === 'note' && <NoteCard it={it} />}
          {it.kind === 'draft' && <DraftCard it={it} />}
          {it.kind !== 'draft' && <Button small label="Looks right" onPress={() => void update(it.id, { review: null }, 'Confirmed')} />}
        </View>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  wrap: { padding: 16, gap: 14, paddingBottom: 40 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
});
