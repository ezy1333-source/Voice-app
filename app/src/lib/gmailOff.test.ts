import { describe, expect, it } from 'vitest';
import { afterGmailOffMessage, gmailStatusText, GMAIL_OFF_DONE, GMAIL_OFF_NOT_CONFIRMED } from './gmailOff';

describe('Gmail off switch', () => {
  it('shows "Turned off" as the Gmail status', () => {
    expect(gmailStatusText('turned_off', false)).toBe('Turned off');
    expect(gmailStatusText('connected', false)).toBe('Connected (drafts only)');
    expect(gmailStatusText(undefined, true)).toBe('Unknown (offline)');
  });
  it('confirms when Google cancelled the sign-in', () => {
    expect(afterGmailOffMessage({ revokedAtGoogle: true })).toEqual({ text: GMAIL_OFF_DONE, kind: 'ok' });
  });
  it('warns, with what to do, when Google could not confirm', () => {
    const m = afterGmailOffMessage({ revokedAtGoogle: false });
    expect(m.kind).toBe('warn');
    expect(m.text).toBe(GMAIL_OFF_NOT_CONFIRMED);
    expect(m.text).toContain('myaccount.google.com > Security > Third-party connections');
  });
});
