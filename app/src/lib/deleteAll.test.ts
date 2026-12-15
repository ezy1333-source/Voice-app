import { describe, expect, it } from 'vitest';
import { afterDeleteMessage, DELETE_CONFIRM_TEXT, DELETED_OK, GMAIL_NOT_DISCONNECTED } from './deleteAll';

describe('delete everything', () => {
  it('says plainly when Gmail could not be disconnected', () => {
    expect(afterDeleteMessage({ gmailDisconnected: false })).toBe(GMAIL_NOT_DISCONNECTED);
    expect(afterDeleteMessage({ gmailDisconnected: false, message: 'from server' })).toBe('from server');
    expect(GMAIL_NOT_DISCONNECTED).toContain('myaccount.google.com > Security > Third-party connections');
  });

  it('says everything was deleted when Gmail was disconnected', () => {
    expect(afterDeleteMessage({ gmailDisconnected: true })).toBe(DELETED_OK);
    expect(afterDeleteMessage({})).toBe(DELETED_OK);
  });

  it('the confirmation says exactly what remains', () => {
    expect(DELETE_CONFIRM_TEXT).toContain('Drafts already saved in Gmail stay in Gmail');
    expect(DELETE_CONFIRM_TEXT).toContain('expire within 2 days');
    expect(DELETE_CONFIRM_TEXT).toContain('audit log of events (no content) is kept');
  });
});
