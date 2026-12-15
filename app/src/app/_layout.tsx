import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import { router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '@/components/ui';
import { AccountProvider, useAccount } from '@/lib/account';
import { isCaptureUrl, requestListen } from '@/lib/listenRequest';
import { LockGate } from '@/lib/lock';
import { ACTIONS } from '@/lib/reminders';
import { StoreProvider, useStore } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import '@/widgets/register';

export default function RootLayout() {
  useCaptureLinks();
  return (
    <SafeAreaProvider>
      <AccountProvider>
        <StatusBar style="auto" />
        <Gate />
      </AccountProvider>
    </SafeAreaProvider>
  );
}

function Gate() {
  const c = useTheme();
  const a = useAccount();
  if (a.phase === 'loading') return <Center><ActivityIndicator color={c.ink} /></Center>;
  if (a.phase === 'not-configured')
    return <Center title="Almost ready" body="This copy of the app isn't connected to your server yet. Follow SETUP.md to fill in the server addresses, then rebuild." />;
  if (a.phase === 'no-encryption')
    return <Center title="Can't open safely" body="This build doesn't include database encryption, so Voice Inbox won't store anything. Rebuild with the expo-sqlite SQLCipher setting turned on (see SETUP.md)." />;
  if (a.phase === 'offline-blocked')
    return <Center title="Connect to the internet" body="For your security, the offline copy can't be opened after 72 hours without checking in. Connect and try again."><Button label="Try again" onPress={a.retry} /></Center>;
  if (a.phase === 'signed-out')
    return (
      <Center title="Voice Inbox" body={a.message || 'Sign in with your Google account to start. The app saves Gmail drafts but can never send email.'}>
        <Button label={a.busy ? 'Signing in…' : 'Sign in with Google'} disabled={a.busy} onPress={() => void a.signIn()} />
      </Center>
    );
  return (
    <LockGate>
      <StoreProvider onRevoked={() => void a.wipeAndSignOut('This phone was cut off, so its copy was erased.')} onSignedOut={a.signedOut}>
        <ReminderActions />
        <Stack screenOptions={{ headerStyle: { backgroundColor: c.bg }, headerTintColor: c.ink, headerShadowVisible: false, contentStyle: { backgroundColor: c.bg } }}>
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="capture" options={{ headerShown: false, animation: 'none' }} />
          <Stack.Screen name="review" options={{ title: 'Needs a look' }} />
          <Stack.Screen name="settings" options={{ title: 'Settings and status' }} />
        </Stack>
      </StoreProvider>
    </LockGate>
  );
}

/**
 * voiceinbox://capture from the widget or the "Dictate" shortcut. Caught here,
 * above the app lock, so a tap while the app is locked is not lost; the home
 * screen starts listening once it is unlocked and open.
 */
function useCaptureLinks() {
  useEffect(() => {
    void Linking.getInitialURL().then(u => { if (isCaptureUrl(u)) requestListen(); }).catch(() => {});
    const sub = Linking.addEventListener('url', e => { if (isCaptureUrl(e.url)) requestListen(); });
    return () => sub.remove();
  }, []);
}

/** Handles the buttons on reminder notifications: Done, Snooze 15 min, Reschedule. */
function ReminderActions() {
  const st = useStore();
  const handled = useRef(new Set<string>());
  useEffect(() => {
    const handle = (r: Notifications.NotificationResponse | null) => {
      if (!r) return;
      const key = `${r.notification.request.identifier}:${r.actionIdentifier}:${r.notification.date}`;
      if (handled.current.has(key)) return;
      handled.current.add(key);
      const itemId = String((r.notification.request.content.data as any)?.itemId ?? '');
      if (!itemId) return;
      if (r.actionIdentifier === ACTIONS.done) void st.update(itemId, { status: 'done' }, 'Marked done');
      else if (r.actionIdentifier === ACTIONS.snooze) {
        const at = new Date(Date.now() + 15 * 60_000);
        at.setSeconds(0, 0);
        void st.update(itemId, { remindAt: at.toISOString(), remindTz: st.settings.timeZone }, 'Snoozed 15 minutes');
      } else router.push({ pathname: '/', params: { focus: itemId } });
    };
    void Notifications.getLastNotificationResponseAsync().then(handle).catch(() => {});
    const sub = Notifications.addNotificationResponseReceivedListener(handle);
    return () => sub.remove();
  }, [st]);
  return null;
}

function Center({ title, body, children }: { title?: string; body?: string; children?: React.ReactNode }) {
  const c = useTheme();
  return (
    <SafeAreaView style={[s.center, { backgroundColor: c.bg }]}>
      {!!title && <Text style={[s.title, { color: c.ink }]}>{title}</Text>}
      {!!body && <Text style={[s.body, { color: c.mute }]}>{body}</Text>}
      {children}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 },
  title: { fontSize: 28, fontWeight: '700' },
  body: { fontSize: 16, textAlign: 'center', lineHeight: 23 },
});
