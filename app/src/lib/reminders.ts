import * as Notifications from 'expo-notifications';
import { upcomingReminders } from './merge';
import type { Item } from './types';

// Reminders are scheduled on the phone, so they fire even with the app closed.
// By default the notification says only "Reminder" and "Tap to see it", so
// nothing private shows on the lock screen. The channel is also marked private.

const CHANNEL = 'reminders';
const CATEGORY = 'task-reminder';
export const ACTIONS = { done: 'done', snooze: 'snooze', reschedule: 'reschedule' } as const;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

export async function setupReminders() {
  await Notifications.setNotificationChannelAsync(CHANNEL, {
    name: 'Reminders',
    importance: Notifications.AndroidImportance.HIGH,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    sound: 'default',
  });
  await Notifications.setNotificationCategoryAsync(CATEGORY, [
    { identifier: ACTIONS.done, buttonTitle: 'Done', options: { opensAppToForeground: true } },
    { identifier: ACTIONS.snooze, buttonTitle: 'Snooze 15 min', options: { opensAppToForeground: true } },
    { identifier: ACTIONS.reschedule, buttonTitle: 'Reschedule', options: { opensAppToForeground: true } },
  ]);
}

export async function permissionState() {
  const p = await Notifications.getPermissionsAsync();
  return p.granted ? 'on' : p.canAskAgain ? 'ask' : 'off';
}

export async function askPermission() {
  const p = await Notifications.requestPermissionsAsync();
  return p.granted;
}

/** Re-creates the phone's reminder schedule from the current list. */
export async function rescheduleReminders(items: Item[], showText: boolean) {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const wanted = upcomingReminders(items, Date.now());
  const wantedIds = new Set(wanted.map(i => `rem-${i.id}-${i.remindAt}`));
  for (const s of scheduled) if (s.identifier.startsWith('rem-') && !wantedIds.has(s.identifier)) await Notifications.cancelScheduledNotificationAsync(s.identifier);
  const have = new Set(scheduled.map(s => s.identifier));
  for (const it of wanted) {
    const id = `rem-${it.id}-${it.remindAt}`;
    if (have.has(id)) continue;
    await Notifications.scheduleNotificationAsync({
      identifier: id,
      content: {
        title: 'Reminder',
        body: showText ? it.text.slice(0, 140) : 'Tap to see it.',
        categoryIdentifier: CATEGORY,
        data: { itemId: it.id },
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(it.remindAt!), channelId: CHANNEL },
    });
  }
}

export async function cancelAllReminders() {
  await Notifications.cancelAllScheduledNotificationsAsync();
}
