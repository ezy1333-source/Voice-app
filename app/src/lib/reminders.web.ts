// WEB PREVIEW ONLY: reminders exist only on the phone.
export const ACTIONS = { done: 'done', snooze: 'snooze', reschedule: 'reschedule' } as const;
export const setupReminders = async () => {};
export const permissionState = async () => 'on' as const;
export const askPermission = async () => true;
export const rescheduleReminders = async (..._a: unknown[]) => {};
export const cancelAllReminders = async () => {};
