// Words and outcomes for Settings > "Turn off Gmail now", kept here so they can be tested.

export type GmailState = 'connected' | 'expired' | 'not_connected' | 'turned_off' | 'unreachable' | undefined;

export const GMAIL_OFF_CONFIRM_TITLE = 'Turn off Gmail now?';
export const GMAIL_OFF_CONFIRM_TEXT =
  'Voice Inbox will stop saving drafts and looking up contacts. It cancels its Google sign-in at Google and forgets it. Drafts already in Gmail stay there. You can sign in again any time.';

export const GMAIL_OFF_DONE = 'Gmail is turned off.';
export const GMAIL_OFF_NOT_CONFIRMED =
  'Gmail is turned off in Voice Inbox, but Google could not confirm it. To be sure, remove Voice Inbox at myaccount.google.com > Security > Third-party connections.';

export function afterGmailOffMessage(body: { revokedAtGoogle?: boolean; message?: string } | null | undefined): { text: string; kind: 'ok' | 'warn' } {
  if (body?.revokedAtGoogle === false) return { text: body.message || GMAIL_OFF_NOT_CONFIRMED, kind: 'warn' };
  return { text: GMAIL_OFF_DONE, kind: 'ok' };
}

export function gmailStatusText(google: GmailState, offline: boolean): string {
  switch (google) {
    case 'connected': return 'Connected (drafts only)';
    case 'turned_off': return 'Turned off';
    case 'expired': return 'Sign-in expired';
    case 'not_connected': return 'Not connected';
    case 'unreachable': return 'Not reachable';
    default: return offline ? 'Unknown (offline)' : 'Checking…';
  }
}
