import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { Link, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { DraftCard, NoteCard, TaskRow } from '@/components/items';
import { Button, MicGlyph } from '@/components/ui';
import { dirStyle, LANGS, langStatus, otherLang, type SupportedLocales } from '@/lib/languages';
import { onListenRequest, takeListen } from '@/lib/listenRequest';
import { config } from '@/lib/config';
import { addDays, greeting, todayIn } from '@/lib/dates';
import { counts, priorities } from '@/lib/merge';
import { useStore } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import type { Item } from '@/lib/types';

type Tab = 'home' | 'tasks' | 'notes' | 'drafts';

export default function Home() {
  const c = useTheme();
  const st = useStore();
  const { focus } = useLocalSearchParams<{ focus?: string }>();
  const [tab, setTab] = useState<Tab>(focus ? 'tasks' : 'home');
  const [refreshing, setRefreshing] = useState(false);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const [partial, setPartial] = useState('');
  const [listening, setListening] = useState(false);
  const textRef = useRef('');
  // The dictation language code used for the words in the box (unset when typed).
  const spokenLang = useRef<string | undefined>(undefined);
  const [locales, setLocales] = useState<SupportedLocales | null>(null);
  useEffect(() => {
    ExpoSpeechRecognitionModule.getSupportedLocales({}).then(setLocales).catch(() => setLocales(null));
  }, []);
  const lang = st.settings.speechLang;
  const userStopped = useRef(false);
  const tz = st.settings.timeZone;
  const today = todayIn(tz);
  const setBox = (v: string) => { textRef.current = v; setText(v); };

  const send = async (raw?: string) => {
    const t = (raw ?? textRef.current).trim();
    if (!t) return;
    const usedLang = spokenLang.current;
    spokenLang.current = undefined;
    setBox('');
    setTyping(false);
    await st.capture(t, usedLang);
  };

  /* ---------- talking: speech is turned into text on the phone only ---------- */
  useSpeechRecognitionEvent('start', () => setListening(true));
  useSpeechRecognitionEvent('result', e => {
    const t = e.results?.[0]?.transcript ?? '';
    if (e.isFinal) { setPartial(''); setBox(textRef.current ? `${textRef.current} ${t.trim()}` : t.trim()); }
    else setPartial(t);
  });
  useSpeechRecognitionEvent('error', e => {
    if (e.error === 'not-allowed') st.setNotice({ text: `The microphone is off for Voice Inbox, or offline ${LANGS[lang].label} speech is not installed (see Settings). You can type instead.`, kind: 'warn' });
    else if (e.error === 'language-not-supported') st.setNotice({ text: `This phone can't take ${LANGS[lang].label} dictation offline yet. Download it in Settings, or hold the mic to switch language.`, kind: 'warn' });
    else if (e.error !== 'no-speech' && e.error !== 'aborted') st.setNotice({ text: 'The microphone stopped. Your words so far are kept.', kind: 'warn' });
  });
  useSpeechRecognitionEvent('end', () => {
    setListening(false);
    setPartial('');
    if (userStopped.current && textRef.current.trim()) void send();
    userStopped.current = false;
  });

  const onMic = async () => {
    if (listening) { userStopped.current = true; ExpoSpeechRecognitionModule.stop(); return; }
    if (!ExpoSpeechRecognitionModule.supportsOnDeviceRecognition()) {
      st.setNotice({ text: "This phone can't turn speech into text without sending it online, so voice is off. Type instead, or install offline speech in Android settings.", kind: 'warn' });
      setTyping(true);
      return;
    }
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) { st.setNotice({ text: 'Voice Inbox needs the microphone. You can type instead.', kind: 'warn' }); setTyping(true); return; }
    const ls = langStatus(lang, locales);
    if (ls.status === 'missing') {
      st.setNotice({ text: `This phone can't take ${LANGS[lang].label} dictation. Hold the mic to switch language.`, kind: 'warn' });
      return;
    }
    st.setNotice(null);
    spokenLang.current = ls.locale;
    // Always on the phone only (requiresOnDeviceRecognition): nothing is sent to an outside speech service.
    ExpoSpeechRecognitionModule.start({ lang: ls.locale, interimResults: true, continuous: true, addsPunctuation: true, requiresOnDeviceRecognition: true });
  };

  // Long-press the mic: switch between English and Hebrew.
  const onMicLong = () => {
    if (listening) { st.setNotice({ text: 'Tap to stop first, then hold to switch language.' }); return; }
    const next = otherLang(lang);
    if (langStatus(next, locales).status === 'missing') {
      st.setNotice({ text: `This phone can't take ${LANGS[next].label} dictation.`, kind: 'warn' });
      return;
    }
    void st.saveSettings({ speechLang: next });
    st.setNotice({ text: `Now listening in ${LANGS[next].label}.`, kind: 'ok' });
  };

  // Opened from the widget or the "Dictate" shortcut: start listening, once per tap.
  const onMicRef = useRef(onMic);
  onMicRef.current = onMic;
  const listeningRef = useRef(listening);
  listeningRef.current = listening;
  useEffect(() => {
    const check = () => {
      if (!takeListen()) return;
      setTab('home');
      setTyping(false);
      if (!listeningRef.current) void onMicRef.current();
    };
    check();
    return onListenRequest(check);
  }, []);

  /* ---------- lists ---------- */
  const view = useMemo(() => {
    const open = st.items.filter(i => i.status === 'open');
    const byDue = (a: Item, b: Item) => (a.due ?? '9').localeCompare(b.due ?? '9') || (a.remindAt ?? '').localeCompare(b.remindAt ?? '');
    const tasks = open.filter(i => i.kind === 'task').sort(byDue);
    const wk = addDays(today, 7);
    return {
      counts: counts(st.items, today),
      priorities: priorities(st.items, today),
      groups: ([
        ['Overdue', tasks.filter(i => i.due && i.due < today), true],
        ['Today', tasks.filter(i => i.due === today), false],
        ['Next 7 days', tasks.filter(i => i.due && i.due > today && i.due <= wk), false],
        ['Later', tasks.filter(i => i.due && i.due > wk), false],
        ['No date', tasks.filter(i => !i.due), false],
      ] as const).filter(g => g[1].length),
      notes: open.filter(i => i.kind === 'note').sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      drafts: open.filter(i => i.kind === 'draft').sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      done: st.items.filter(i => i.status === 'done').sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')).slice(0, 30),
    };
  }, [st.items, today]);

  const waiting = st.outbox.filter(e => e.kind === 'capture');
  const name = config.ownerName ? `, ${config.ownerName}` : '';

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={s.wrap}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void st.syncNow().finally(() => setRefreshing(false)); }} />}
        >
          <View style={s.top}>
            <Text style={[s.hello, { color: c.ink }]}>{greeting(tz)}{name}</Text>
            <Link href="/settings" style={{ color: c.mute, fontSize: 15, padding: 6 }}>Settings</Link>
          </View>

          {/* The one big button */}
          <View style={[s.pad, { backgroundColor: c.panel }]}>
            <View style={s.micRow}>
              <Pressable onPress={onMic} onLongPress={onMicLong} delayLongPress={500} accessibilityRole="button"
                accessibilityLabel={listening ? 'Stop talking' : `Start talking in ${LANGS[lang].label}`}
                accessibilityHint="Touch and hold to switch between English and Hebrew"
                accessibilityActions={[{ name: 'longpress', label: 'Switch language' }]}
                onAccessibilityAction={e => { if (e.nativeEvent.actionName === 'longpress') onMicLong(); }}
                style={({ pressed }) => [s.mic, { backgroundColor: c.red, transform: [{ scale: pressed ? 0.96 : 1 }] }, listening && { borderWidth: 8, borderColor: c.ink }]}>
                <MicGlyph color="#ffffff" />
              </Pressable>
              <View style={{ flex: 1 }}>
                <Text style={[s.micTitle, { color: c.ink }]}>{listening ? 'Listening… tap when done' : 'Tap to talk'}</Text>
                <Text style={{ color: c.ink, fontSize: 14, fontWeight: '600' }}>{LANGS[lang].short}{listening ? '' : '  ·  hold to switch'}</Text>
                <Text style={{ color: c.mute, fontSize: 14 }}>Add, change or finish anything. Ask for a reminder or an email draft.</Text>
              </View>
            </View>
            {!!partial && <Text style={[{ color: c.mute, fontSize: 18, fontStyle: 'italic' }, dirStyle(partial)]}>{partial}</Text>}
            {typing || text ? (
              <>
                <TextInput value={text} onChangeText={setBox} multiline autoFocus={typing} placeholder="Type what you'd say…" placeholderTextColor={c.mute}
                  style={[s.box, { color: c.ink, backgroundColor: c.paper, borderColor: c.line }, dirStyle(text)]} />
                <View style={s.row}>
                  <Button label="Send" disabled={!text.trim()} onPress={() => void send()} />
                  <Button ghost label="Clear" onPress={() => { setBox(''); setTyping(false); spokenLang.current = undefined; }} />
                </View>
              </>
            ) : (
              <Pressable onPress={() => setTyping(true)}><Text style={{ color: c.ink, textDecorationLine: 'underline', fontSize: 15 }}>Type instead</Text></Pressable>
            )}
          </View>

          <Notices />

          {tab === 'home' && (
            <>
              <View style={s.figs}>
                <Fig n={view.counts.dueToday} label="Due today" onPress={() => setTab('tasks')} />
                <Fig n={view.counts.overdue} label="Overdue" red onPress={() => setTab('tasks')} />
                <Link href="/review" asChild><Pressable><FigBody n={view.counts.review} label="Needs a look" /></Pressable></Link>
              </View>
              {!!waiting.length && (
                <View style={[s.card, { borderColor: c.line }]}>
                  <Text style={[s.h2, { color: c.mute, marginTop: 0 }]}>Waiting to be sorted</Text>
                  {waiting.map(w => (
                    <Text key={w.id} style={[{ color: c.ink, fontSize: 15 }, dirStyle(w.kind === 'capture' ? w.body.text : '')]} numberOfLines={2}>
                      “{w.kind === 'capture' ? w.body.text : ''}”{w.lastError ? `  ·  ${w.lastError}` : st.offline ? '  ·  waiting for a connection' : ''}
                    </Text>
                  ))}
                  {waiting.some(w => w.lastError) && <Button small ghost label="Try again" onPress={() => void st.retryFailed()} />}
                </View>
              )}
              <Text style={[s.h2, { color: c.mute }]}>Today's priorities</Text>
              {view.priorities.length ? view.priorities.map(it => <TaskRow key={it.id} it={it} />) : <Text style={{ color: c.mute, fontSize: 15 }}>Nothing due today.</Text>}
            </>
          )}

          {tab === 'tasks' && (
            view.groups.length ? view.groups.map(([label, list, red]) => (
              <View key={label}>
                <Text style={[s.h2, { color: red ? c.red : c.mute }]}>{label}</Text>
                {list.map(it => <TaskRow key={it.id} it={it} highlight={it.id === focus} />)}
              </View>
            )) : <Empty text="No open tasks." />
          )}
          {tab === 'tasks' && !!view.done.length && (
            <>
              <Text style={[s.h2, { color: c.mute }]}>Recently done</Text>
              {view.done.map(it => <TaskRow key={it.id} it={it} />)}
            </>
          )}
          {tab === 'notes' && (view.notes.length ? view.notes.map(it => <NoteCard key={it.id} it={it} />) : <Empty text="No notes yet. Say an idea and it lands here." />)}
          {tab === 'drafts' && (view.drafts.length ? view.drafts.map(it => <DraftCard key={it.id} it={it} />) : <Empty text={'No drafts. Say "draft an email to Dana about…"'} />)}
        </ScrollView>
      </KeyboardAvoidingView>

      <View style={[s.tabs, { borderTopColor: c.line, backgroundColor: c.bg }]} accessibilityRole="tablist">
        {(['home', 'tasks', 'notes', 'drafts'] as Tab[]).map(t => (
          <Pressable key={t} onPress={() => setTab(t)} accessibilityRole="tab" accessibilityState={{ selected: tab === t }} style={s.tab}>
            <Text style={{ fontSize: 15, fontWeight: tab === t ? '700' : '500', color: tab === t ? c.ink : c.mute }}>{t[0].toUpperCase() + t.slice(1)}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function Notices() {
  const c = useTheme();
  const st = useStore();
  return (
    <View style={{ gap: 8 }}>
      {!!st.notice && <Text accessibilityLiveRegion="polite" style={{ fontSize: 15, color: st.notice.kind === 'warn' ? c.red : st.notice.kind === 'ok' ? c.ok : c.mute }}>{st.notice.text}</Text>}
      {st.offline && <Text style={{ fontSize: 14, color: c.mute }}>Offline. Everything you say is kept and sent when you're back online.</Text>}
      {!!st.pendingBulk && (
        <View style={[s.card, { borderColor: c.ink }]}>
          <Text style={{ fontSize: 16, color: c.ink, fontWeight: '600' }}>{st.pendingBulk.label}?</Text>
          <View style={s.row}>
            <Button small label="Yes, do it" onPress={() => void st.confirmPending()} />
            <Button small ghost label="No" onPress={() => void st.cancelPending()} />
          </View>
        </View>
      )}
      {!!st.undoInfo && (
        <View style={s.row}>
          <Text style={{ color: c.mute, fontSize: 14, flex: 1 }}>{st.undoInfo.label}</Text>
          <Button small ghost label="Undo" onPress={() => void st.undo()} />
        </View>
      )}
    </View>
  );
}

function FigBody({ n, label, red }: { n: number; label: string; red?: boolean }) {
  const c = useTheme();
  return (
    <View style={{ minWidth: 90 }}>
      <Text style={{ fontSize: 30, fontWeight: '700', color: red && n ? c.red : c.ink, fontVariant: ['tabular-nums'] }}>{n}</Text>
      <Text style={{ fontSize: 13, color: c.mute }}>{label}</Text>
    </View>
  );
}
const Fig = ({ onPress, ...p }: { n: number; label: string; red?: boolean; onPress: () => void }) => <Pressable onPress={onPress}><FigBody {...p} /></Pressable>;

function Empty({ text }: { text: string }) {
  const c = useTheme();
  return <Text style={{ color: c.mute, fontSize: 15, paddingVertical: 24 }}>{text}</Text>;
}

const s = StyleSheet.create({
  wrap: { padding: 16, paddingBottom: 32, gap: 16 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  hello: { fontSize: 26, fontWeight: '700' },
  pad: { borderRadius: 18, padding: 18, gap: 12 },
  micRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  mic: { width: 96, height: 96, borderRadius: 48, alignItems: 'center', justifyContent: 'center' },
  micTitle: { fontSize: 20, fontWeight: '700' },
  box: { minHeight: 90, fontSize: 16, lineHeight: 22, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, textAlignVertical: 'top' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' },
  figs: { flexDirection: 'row', gap: 24 },
  card: { borderWidth: 1, borderRadius: 12, padding: 14, gap: 8 },
  h2: { fontSize: 14, fontWeight: '600', marginTop: 8, marginBottom: 2 },
  tabs: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingBottom: 8 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 14 },
});
