import * as SecureStore from 'expo-secure-store';
import { config } from './config';

// This phone's pass to the Voice Inbox server, kept in Android's secure key
// storage. It is separate from the Google sign-in, which only the server holds.

export type Session = { deviceId: string; accessToken: string; refreshToken: string; accessExpires: string };

const SESSION = 'session';
const LAST_CONTACT = 'lastServerContact';
const opts = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

let cached: Session | null | undefined;

export async function getSession(): Promise<Session | null> {
  if (cached !== undefined) return cached;
  const raw = await SecureStore.getItemAsync(SESSION);
  cached = raw ? (JSON.parse(raw) as Session) : null;
  return cached;
}

export async function setSession(s: Session | null) {
  cached = s;
  if (s) await SecureStore.setItemAsync(SESSION, JSON.stringify(s), opts);
  else await SecureStore.deleteItemAsync(SESSION);
}

export async function markServerContact() {
  await SecureStore.setItemAsync(LAST_CONTACT, String(Date.now()), opts);
}

/** True when the offline copy has gone too long without the server confirming this phone is still allowed. */
export async function offlineLimitPassed() {
  const raw = await SecureStore.getItemAsync(LAST_CONTACT);
  if (!raw) return false;
  return Date.now() - Number(raw) > config.offlineLimitHours * 3600_000;
}

export async function clearSession() {
  cached = null;
  await SecureStore.deleteItemAsync(SESSION).catch(() => {});
  await SecureStore.deleteItemAsync(LAST_CONTACT).catch(() => {});
}
