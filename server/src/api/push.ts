import type { Store } from '../shared/store.js';

// Alerts to the owner's phones through Expo's push service. The words are
// always generic: no names, amounts or email text ever leave in a notification.

const MESSAGES = {
  spending_paused: 'AI sorting is paused for this month. Open Voice Inbox for details.',
  google_expired: 'Voice Inbox needs you to sign in to Gmail again.',
} as const;

export type PushEvent = keyof typeof MESSAGES;

export async function notifyOwner(store: Store, event: PushEvent) {
  const devices = (await store.listDevices()).filter(d => !d.revoked && d.pushToken);
  if (!devices.length) return;
  await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(devices.map(d => ({ to: d.pushToken, title: 'Voice Inbox', body: MESSAGES[event], priority: 'default' }))),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {});
}
