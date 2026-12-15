import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import * as WebBrowser from 'expo-web-browser';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, linkPhone, OfflineError, RevokedError } from './api';
import { config, isConfigured } from './config';
import { EncryptionUnavailableError, getDb, wipeLocal } from './db';
import { cancelAllReminders, setupReminders } from './reminders';
import { clearSession, getSession, offlineLimitPassed } from './session';

// Decides what the app can show: setup missing, sign-in, offline block, or the
// app itself. Also handles the Google sign-in and erasing this phone's copy.

export type Phase = 'loading' | 'not-configured' | 'no-encryption' | 'signed-out' | 'offline-blocked' | 'ready';

type Account = {
  phase: Phase;
  message: string;
  busy: boolean;
  signIn: () => Promise<void>;
  wipeAndSignOut: (message: string) => Promise<void>;
  signedOut: () => void;
  retry: () => void;
};

const Ctx = createContext<Account | null>(null);
const nonceNow = () => Array.from(Crypto.getRandomBytes(24), b => b.toString(16).padStart(2, '0')).join('');

async function registerPush() {
  try {
    const projectId = (Constants.expoConfig?.extra as any)?.eas?.projectId;
    if (!projectId) return;
    const perm = await Notifications.getPermissionsAsync();
    if (!perm.granted) return;
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    await api('devices/push-token', { method: 'POST', body: { token: data } });
  } catch {}
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const wipeAndSignOut = useCallback(async (msg: string) => {
    await cancelAllReminders().catch(() => {});
    await wipeLocal();
    await clearSession();
    setMessage(msg);
    setPhase('signed-out');
  }, []);

  useEffect(() => {
    (async () => {
      if (!isConfigured()) return setPhase('not-configured');
      try {
        await getDb();
      } catch (e) {
        if (e instanceof EncryptionUnavailableError) return setPhase('no-encryption');
        throw e;
      }
      await setupReminders().catch(() => {});
      if (!(await getSession())) return setPhase('signed-out');
      if (await offlineLimitPassed()) {
        try {
          await api('status');
        } catch (e) {
          if (e instanceof RevokedError) return wipeAndSignOut('This phone was cut off, so its copy was erased.');
          if (e instanceof OfflineError) return setPhase('offline-blocked');
        }
      }
      setPhase('ready');
    })();
  }, [attempt, wipeAndSignOut]);

  const signIn = useCallback(async () => {
    setBusy(true);
    setMessage('');
    try {
      const nonce = nonceNow();
      const previous = await getSession();
      const r = await WebBrowser.openAuthSessionAsync(`${config.mailBaseUrl}/api/oauth/start?nonce=${nonce}`, 'voiceinbox://linked');
      if (r.type !== 'success') return;
      const q = Linking.parse(r.url).queryParams ?? {};
      if (q.error) {
        const why: Record<string, string> = {
          wrong_account: 'That Google account is not the one this app is set up for.',
          drafts_permission_missing: 'Google sign-in needs the "manage drafts" permission. Please try again and allow it.',
          google_declined: 'Sign-in was cancelled.',
        };
        setMessage(why[String(q.error)] ?? 'Sign-in did not finish. Please try again.');
        return;
      }
      await linkPhone(String(q.code ?? ''), nonce, Device.deviceName ?? 'Android phone');
      // Signing in again (to reconnect Gmail) replaces this phone's old pass.
      if (previous) await api(`devices/${previous.deviceId}/revoke`, { method: 'POST', body: {} }).catch(() => {});
      void registerPush();
      setPhase('ready');
    } catch {
      setMessage("Couldn't finish signing in. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }, []);

  const value: Account = {
    phase,
    message,
    busy,
    signIn,
    wipeAndSignOut,
    signedOut: () => { void clearSession(); setMessage('Please sign in again.'); setPhase('signed-out'); },
    retry: () => setAttempt(a => a + 1),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAccount() {
  const a = useContext(Ctx);
  if (!a) throw new Error('useAccount outside AccountProvider');
  return a;
}
