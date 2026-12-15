import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { DateTime } from 'luxon';
import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Button } from '@/components/ui';
import { api, ApiError, OfflineError } from '@/lib/api';
import { afterDeleteMessage, DELETE_CONFIRM_TEXT, DELETE_CONFIRM_TITLE } from '@/lib/deleteAll';
import { afterGmailOffMessage, gmailStatusText, GMAIL_OFF_CONFIRM_TEXT, GMAIL_OFF_CONFIRM_TITLE } from '@/lib/gmailOff';
import { storageCipher } from '@/lib/db';
import { DEFAULT_TZ, isValidZone, phoneZone } from '@/lib/dates';
import { LANGS, langStatus, statusText, type LangKey, type SupportedLocales } from '@/lib/languages';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { askPermission, permissionState } from '@/lib/reminders';
import { useStore } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import { useAccount } from '@/lib/account';

type Status = {
  serverTime: string;
  google: 'connected' | 'expired' | 'not_connected' | 'turned_off' | 'unreachable';
  ai: { month: string; spentUsd: number; capUsd: number; paused: boolean };
  devices: { id: string; name: string; lastSeen: string; revoked: boolean; current: boolean }[];
};

const when = (iso: string | null, tz: string) => (iso ? DateTime.fromISO(iso).setZone(tz).toFormat("ccc LLL d, h:mm a") : 'never');

export default function Settings() {
  const c = useTheme();
  const st = useStore();
  const account = useAccount();
  const tz = st.settings.timeZone;
  const [status, setStatus] = useState<Status | null>(null);
  const [statusErr, setStatusErr] = useState('');
  const [notif, setNotif] = useState<'on' | 'ask' | 'off'>('ask');
  const [zoneText, setZoneText] = useState(tz);
  const [locales, setLocales] = useState<SupportedLocales | null>(null);
  const [downloading, setDownloading] = useState(false);
  const loadLocales = useCallback(async () => {
    try { setLocales(await ExpoSpeechRecognitionModule.getSupportedLocales({})); } catch { setLocales(null); }
  }, []);
  useEffect(() => { void loadLocales(); }, [loadLocales]);

  // Asks Android to download a language for offline dictation (Android 13 and newer).
  const download = async (k: LangKey) => {
    setDownloading(true);
    try {
      const r = await ExpoSpeechRecognitionModule.androidTriggerOfflineModelDownload({ locale: langStatus(k, locales).locale });
      const msg = r.status === 'download_success' ? `${LANGS[k].label} is downloaded. You can dictate in it offline now.`
        : r.status === 'download_scheduled' ? `${LANGS[k].label} will download soon (Android may wait for Wi-Fi). Check back here later.`
        : 'Android opened its download screen. Follow it, then come back here.';
      st.setNotice({ text: msg, kind: 'ok' });
    } catch {
      st.setNotice({ text: `This phone can't download ${LANGS[k].label} from here. In Android Settings, search for "offline speech recognition" and add it there.`, kind: 'warn' });
    } finally {
      setDownloading(false);
      void loadLocales();
    }
  };

  const load = useCallback(async () => {
    setNotif(await permissionState());
    try {
      setStatus(await api<Status>('status'));
      setStatusErr('');
    } catch (e) {
      setStatusErr(e instanceof OfflineError ? 'Offline: showing what this phone knows.' : "Couldn't reach the server.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const exportAll = async () => {
    try {
      const data: any = await api('export');
      const stamp = DateTime.now().toFormat('yyyy-LL-dd');
      const json = new File(Paths.cache, `voice-inbox-export-${stamp}.json`);
      json.write(JSON.stringify(data, null, 2));
      const csvRows = [['kind', 'status', 'text', 'due', 'reminder', 'who', 'workspace', 'created'].join(',')];
      for (const it of data.items ?? []) {
        csvRows.push([it.kind, it.status, it.text, it.due ?? '', it.remindAt ?? '', it.who ?? '', it.workspace, it.createdAt].map((v: string) => `"${String(v).replace(/"/g, '""')}"`).join(','));
      }
      const csv = new File(Paths.cache, `voice-inbox-export-${stamp}.csv`);
      csv.write(csvRows.join('\n'));
      await Sharing.shareAsync(json.uri, { dialogTitle: 'Save your Voice Inbox export' });
      await Sharing.shareAsync(csv.uri, { dialogTitle: 'Save the spreadsheet copy' });
    } catch (e) {
      st.setNotice({ text: e instanceof OfflineError ? 'Export needs a connection.' : "Couldn't export.", kind: 'warn' });
    }
  };

  const deleteAll = () => {
    Alert.alert(DELETE_CONFIRM_TITLE, DELETE_CONFIRM_TEXT, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete everything', style: 'destructive', onPress: async () => {
          try {
            const r = await api<{ gmailDisconnected?: boolean; message?: string }>('account/delete', { method: 'POST', body: { confirm: 'DELETE MY DATA' } });
            await account.wipeAndSignOut(afterDeleteMessage(r));
          } catch (e) {
            const text = e instanceof ApiError && e.userMessage ? e.userMessage : 'Delete needs a connection. Nothing was deleted.';
            st.setNotice({ text, kind: 'warn' });
          }
        },
      },
    ]);
  };

  const gmailOff = () => {
    Alert.alert(GMAIL_OFF_CONFIRM_TITLE, GMAIL_OFF_CONFIRM_TEXT, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Turn off', style: 'destructive', onPress: async () => {
          try {
            const r = await api<{ revokedAtGoogle?: boolean; message?: string }>('gmail/off', { method: 'POST', body: {} });
            const msg = afterGmailOffMessage(r);
            st.setNotice({ text: msg.text, kind: msg.kind });
          } catch (e) {
            st.setNotice({ text: e instanceof OfflineError ? 'Turning off Gmail needs a connection.' : "Couldn't turn off Gmail. Please try again.", kind: 'warn' });
          }
          void load();
        },
      },
    ]);
  };

  const revoke = (id: string, name: string, current: boolean) => {
    Alert.alert(`Cut off ${name}?`, current ? 'This phone will be signed out and its copy erased.' : 'That phone will lose access and erase its copy the next time it connects.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Cut off', style: 'destructive', onPress: async () => {
        try {
          await api(`devices/${id}/revoke`, { method: 'POST', body: {} });
          if (current) await account.wipeAndSignOut('This phone was signed out.');
          else void load();
        } catch { st.setNotice({ text: 'That needs a connection.', kind: 'warn' }); }
      } },
    ]);
  };

  const failed = st.outbox.filter(e => e.lastError);
  const google = status?.google;

  return (
    <ScrollView contentContainerStyle={s.wrap}>
      <Section title="Status">
        <Line label="Last sync" value={when(st.lastSync, tz)} warn={!st.lastSync} />
        <Line label="Connection" value={st.offline ? 'Offline' : 'Online'} warn={st.offline} />
        <Line label="Waiting to send" value={String(st.outbox.length)} />
        {!!failed.length && <Line label="Failed" value={`${failed.length}: ${failed[0].lastError}`} warn />}
        <Line label="Gmail" value={gmailStatusText(google, !!statusErr)} warn={!!google && google !== 'connected'} />
        <Line label="Phone storage" value={storageCipher() ? `Encrypted (SQLCipher ${storageCipher()})` : 'Not encrypted'} warn={!storageCipher()} />
        <Line label="Reminders" value={notif === 'on' ? 'On' : 'Off'} warn={notif !== 'on'} />
        {status && <Line label="AI this month" value={`$${status.ai.spentUsd.toFixed(2)} of $${status.ai.capUsd}${status.ai.paused ? ' (paused)' : ''}`} warn={status.ai.paused} />}
        {!!statusErr && <Text style={{ color: c.mute }}>{statusErr}</Text>}
        <View style={s.row}>
          <Button small ghost label="Sync now" onPress={() => void st.syncNow().then(load)} />
          {!!failed.length && <Button small ghost label="Retry failed" onPress={() => void st.retryFailed()} />}
          {notif !== 'on' && <Button small label="Turn on reminders" onPress={async () => { await askPermission(); void load(); }} />}
          {google === 'turned_off' && <Button small label="Sign in again" onPress={() => void account.signIn()} />}
          {google && google !== 'connected' && google !== 'turned_off' && <Button small label="Connect Gmail" onPress={() => void account.signIn()} />}
          {google === 'connected' && <Button small ghost label="Turn off Gmail now" onPress={gmailOff} />}
        </View>
      </Section>

      <Section title="Dictation language">
        <Text style={{ color: c.mute }}>Speech is turned into text on this phone, never sent to an outside service. Hold the red mic button to switch language. Yiddish on its own isn't supported by Android, but Yiddish words inside English or Hebrew are understood.</Text>
        {(Object.keys(LANGS) as LangKey[]).map(k => {
          const ls = langStatus(k, locales);
          const chosen = st.settings.speechLang === k;
          return (
            <View key={k} style={s.row}>
              <Text style={{ color: c.ink, flex: 1, fontSize: 15 }}>{LANGS[k].label}{chosen ? ' (in use)' : ''}{'\n'}<Text style={{ color: ls.status === 'missing' ? c.red : c.mute, fontSize: 13 }}>{statusText(ls.status)}</Text></Text>
              {!chosen && ls.status !== 'missing' && <Button small ghost label="Use" onPress={() => void st.saveSettings({ speechLang: k })} />}
              {(ls.status === 'download' || ls.status === 'unknown') && <Button small ghost label={downloading ? 'Asking…' : 'Download for offline'} disabled={downloading} onPress={() => void download(k)} />}
            </View>
          );
        })}
      </Section>

      <Section title="Time zone">
        <Text style={{ color: c.mute }}>Reminders use this zone. Change it when you travel.</Text>
        <TextInput value={zoneText} onChangeText={setZoneText} autoCapitalize="none" autoCorrect={false} style={[s.input, { color: c.ink, borderColor: c.line, backgroundColor: c.paper }]} />
        <View style={s.row}>
          <Button small label="Save" onPress={() => { if (isValidZone(zoneText)) void st.saveSettings({ timeZone: zoneText }); else st.setNotice({ text: 'That time zone name is not valid.', kind: 'warn' }); }} />
          <Button small ghost label={`Use phone's (${phoneZone()})`} onPress={() => { setZoneText(phoneZone()); void st.saveSettings({ timeZone: phoneZone() }); }} />
          <Button small ghost label="New York" onPress={() => { setZoneText(DEFAULT_TZ); void st.saveSettings({ timeZone: DEFAULT_TZ }); }} />
        </View>
      </Section>

      <Section title="Privacy">
        <View style={s.row}>
          <Text style={{ color: c.ink, flex: 1, fontSize: 15 }}>Show the task in reminder notifications</Text>
          <Switch value={st.settings.showReminderText} onValueChange={v => void st.saveSettings({ showReminderText: v })} />
        </View>
        <Text style={{ color: c.mute, fontSize: 13 }}>Off by default, so nothing private shows on your lock screen.</Text>
      </Section>

      <Section title="Phones signed in">
        {status?.devices.filter(d => !d.revoked).map(d => (
          <View key={d.id} style={s.row}>
            <Text style={{ color: c.ink, flex: 1 }}>{d.name}{d.current ? ' (this phone)' : ''} · last seen {when(d.lastSeen, tz)}</Text>
            <Button small ghost label="Cut off" onPress={() => revoke(d.id, d.name, d.current)} />
          </View>
        ))}
        <Text style={{ color: c.mute, fontSize: 13 }}>Cutting off a phone does not turn off Gmail. To stop Gmail access too, use "Turn off Gmail now" above.</Text>
      </Section>

      <Section title="Your data">
        <View style={s.row}>
          <Button small ghost label="Export everything" onPress={() => void exportAll()} />
          <Button small ghost label="Delete everything" onPress={deleteAll} />
        </View>
      </Section>
    </ScrollView>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const c = useTheme();
  return (
    <View style={[s.section, { borderBottomColor: c.line }]}>
      <Text style={[s.h2, { color: c.ink }]}>{title}</Text>
      {children}
    </View>
  );
}
function Line({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  const c = useTheme();
  return (
    <View style={s.line}>
      <Text style={{ color: c.mute, fontSize: 15 }}>{label}</Text>
      <Text style={{ color: warn ? c.red : c.ink, fontSize: 15, fontWeight: '500', flexShrink: 1, textAlign: 'right' }}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { padding: 16, paddingBottom: 48, gap: 4 },
  section: { gap: 10, paddingVertical: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  h2: { fontSize: 20, fontWeight: '700' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
});
