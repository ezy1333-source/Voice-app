import * as Clipboard from 'expo-clipboard';
import { DateTime } from 'luxon';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { addDays, localToUtc, niceDate, niceTime, nextMonday, todayIn } from '@/lib/dates';
import { dirStyle } from '@/lib/languages';
import { describeRepeat } from '@/lib/recurrence';
import { useStore } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import type { Item } from '@/lib/types';
import { Button } from './ui';

function Tag({ text, outline, warn }: { text: string; outline?: boolean; warn?: boolean }) {
  const c = useTheme();
  return (
    <Text style={[s.tag, { color: warn ? c.red : c.mute }, outline || warn ? { borderWidth: 1, borderColor: warn ? c.red : c.line } : { backgroundColor: c.panel }]}>
      {text}
    </Text>
  );
}

function Delete({ onPress }: { onPress: () => void }) {
  const c = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Delete" onPress={onPress} hitSlop={8} style={s.x}>
      <Text style={{ fontSize: 24, lineHeight: 26, color: c.mute }}>×</Text>
    </Pressable>
  );
}

export function TaskRow({ it, highlight }: { it: Item; highlight?: boolean }) {
  const c = useTheme();
  const { update, settings } = useStore();
  const tz = settings.timeZone;
  const [open, setOpen] = useState(!!highlight);
  const today = todayIn(tz);
  const late = !!it.due && it.due < today && it.status === 'open';
  const setDue = (due: string | null) => { void update(it.id, { due }, 'Changed the date'); setOpen(false); };
  const setRemind = (utc: string | null) => { void update(it.id, { remindAt: utc, remindTz: utc ? tz : null }, 'Changed the reminder'); setOpen(false); };
  const inOneHour = DateTime.now().plus({ hours: 1 }).startOf('minute').toUTC().toISO()!;
  return (
    <View style={[s.row, { borderBottomColor: c.line }, highlight && { backgroundColor: c.panel }]}>
      <View style={s.rowTop}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: it.status === 'done' }}
          accessibilityLabel={it.status === 'done' ? 'Mark not done' : 'Mark done'}
          onPress={() => void update(it.id, { status: it.status === 'done' ? 'open' : 'done' }, it.status === 'done' ? 'Reopened' : 'Marked done')}
          hitSlop={8}
          style={[s.tick, { borderColor: c.ink, backgroundColor: it.status === 'done' ? c.ink : 'transparent' }]}>
          {it.status === 'done' && <Text style={{ color: c.onInk, fontSize: 14, fontWeight: '700' }}>✓</Text>}
        </Pressable>
        <Pressable style={{ flex: 1 }} onPress={() => setOpen(o => !o)} accessibilityHint="Shows date and reminder choices">
          <Text style={[s.txt, { color: it.status === 'done' ? c.mute : c.ink }, it.status === 'done' && { textDecorationLine: 'line-through' }, dirStyle(it.text)]}>{it.text}</Text>
          <View style={s.meta}>
            {!!it.remindAt && <Tag text={`⏰ ${niceDate(DateTime.fromISO(it.remindAt).setZone(tz).toISODate()!, tz)} ${niceTime(it.remindAt, tz)}`} />}
            {!!it.repeat && <Tag text={`↻ ${describeRepeat(it.repeat).replace(/^Repeats /, '')}`} />}
            {!!it.who && <Tag text={it.who} />}
            {!!it.project && <Tag text={it.project} />}
            {it.workspace !== 'personal' && <Tag text={it.workspace === 'family' ? 'Family' : 'Work'} outline />}
            {!!it.review && <Tag text="Needs a look" warn />}
            {it.pending && <Tag text="Waiting to send" outline />}
          </View>
        </Pressable>
        <Pressable onPress={() => setOpen(o => !o)} accessibilityRole="button" accessibilityLabel={`Due ${niceDate(it.due, tz)}. Change`} style={[s.due, { borderColor: late ? c.red : c.line }]}>
          <Text style={{ fontSize: 14, fontWeight: '500', color: late ? c.red : it.due ? c.ink : c.mute }}>{niceDate(it.due, tz)}</Text>
        </Pressable>
        <Delete onPress={() => void update(it.id, { status: 'deleted' }, 'Deleted')} />
      </View>
      {open && (
        <View style={s.pickWrap}>
          <Text style={[s.pickLabel, { color: c.mute }]}>Date</Text>
          <View style={s.pick}>
            <Button small ghost label="Today" onPress={() => setDue(today)} />
            <Button small ghost label="Tomorrow" onPress={() => setDue(addDays(today, 1))} />
            <Button small ghost label="Next Monday" onPress={() => setDue(nextMonday(tz))} />
            <Button small ghost label="In a week" onPress={() => setDue(addDays(today, 7))} />
            <Button small ghost label="No date" onPress={() => setDue(null)} />
          </View>
          <Text style={[s.pickLabel, { color: c.mute }]}>Reminder</Text>
          <View style={s.pick}>
            <Button small ghost label="In 1 hour" onPress={() => setRemind(inOneHour)} />
            <Button small ghost label="Tomorrow 9 am" onPress={() => setRemind(localToUtc(addDays(today, 1), 9, 0, tz))} />
            {!!it.due && it.due >= today && <Button small ghost label={`${niceDate(it.due, tz)} 9 am`} onPress={() => setRemind(localToUtc(it.due!, 9, 0, tz))} />}
            {!!it.remindAt && <Button small ghost label="No reminder" onPress={() => setRemind(null)} />}
            {!!it.repeat && <Button small ghost label="Stop repeating" onPress={() => { void update(it.id, { repeat: null }, 'Stopped repeating'); setOpen(false); }} />}
          </View>
        </View>
      )}
    </View>
  );
}

export function DraftCard({ it }: { it: Item }) {
  const c = useTheme();
  const { update, saveDraft, setNotice } = useStore();
  const [saving, setSaving] = useState(false);
  const d = it.draft!;
  const saved = !!d.gmailDraftId;
  return (
    <View style={[s.card, { borderBottomColor: c.line }]}>
      <View style={s.cardTop}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 14, color: c.mute }}>To: {d.toEmail ? `${d.toName} (${d.toEmail})` : `${d.toName}, address not chosen`}</Text>
          <Text style={[{ fontSize: 16, fontWeight: '600', color: c.ink }, dirStyle(d.subject)]}>{d.subject}</Text>
        </View>
        <Delete onPress={() => void update(it.id, { status: 'deleted' }, 'Deleted the draft')} />
      </View>
      {!d.toEmail && !!d.candidates?.length && (
        <View style={{ gap: 6 }}>
          <Text style={{ color: c.red, fontSize: 14 }}>{it.review?.reason ?? 'Which person did you mean?'}</Text>
          <View style={s.pick}>
            {d.candidates.map(m => (
              <Button key={m.email} small ghost label={`${m.name} · ${m.email}`} onPress={() => void update(it.id, { draft: { toEmail: m.email, toName: m.name }, review: null }, 'Picked the recipient')} />
            ))}
          </View>
        </View>
      )}
      {!d.toEmail && !d.candidates?.length && <Text style={{ color: c.red, fontSize: 14 }}>{it.review?.reason ?? 'No address found. Add it in Gmail after saving, or say the email address.'}</Text>}
      <Text selectable style={[s.body, { color: c.ink, backgroundColor: c.paper, borderColor: c.line }, dirStyle(d.body)]}>{d.body}</Text>
      <View style={s.acts}>
        {saved ? (
          <Text style={{ color: c.ok, fontWeight: '600', fontSize: 14 }}>In your Gmail drafts, not sent</Text>
        ) : (
          <Button small label={saving ? 'Saving…' : 'Save to Gmail drafts'} disabled={saving || !d.toEmail} onPress={async () => { setSaving(true); try { await saveDraft(it.id); } finally { setSaving(false); } }} />
        )}
        <Button small ghost label="Copy" onPress={async () => { await Clipboard.setStringAsync(`${d.subject}\n\n${d.body}`); setNotice({ text: 'Copied.', kind: 'ok' }); }} />
        <Button small ghost label="Done with it" onPress={() => void update(it.id, { status: 'done' }, 'Finished the draft')} />
      </View>
    </View>
  );
}

export function NoteCard({ it }: { it: Item }) {
  const c = useTheme();
  const { update, settings } = useStore();
  return (
    <View style={[s.card, { borderBottomColor: c.line }]}>
      <View style={s.cardTop}>
        <Text selectable style={[s.txt, { flex: 1, color: c.ink }, dirStyle(it.text)]}>{it.text}</Text>
        <Delete onPress={() => void update(it.id, { status: 'deleted' }, 'Deleted the note')} />
      </View>
      <View style={s.meta}>
        {!!it.project && <Tag text={it.project} />}
        <Tag text={niceDate(DateTime.fromISO(it.createdAt).setZone(settings.timeZone).toISODate()!, settings.timeZone)} />
        {!!it.review && <Tag text="Needs a look" warn />}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  row: { paddingVertical: 12, paddingHorizontal: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderRadius: 6 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  tick: { width: 26, height: 26, borderRadius: 13, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  txt: { fontSize: 16, lineHeight: 22 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4, alignItems: 'center' },
  tag: { fontSize: 13, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 1, overflow: 'hidden' },
  due: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  x: { width: 32, height: 36, alignItems: 'center', justifyContent: 'center' },
  pickWrap: { paddingLeft: 38, marginTop: 10, gap: 6 },
  pickLabel: { fontSize: 13, fontWeight: '600' },
  pick: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  card: { paddingVertical: 14, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  body: { fontSize: 15, lineHeight: 21, borderWidth: 1, borderRadius: 10, padding: 12 },
  acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
});
