// The words and outcomes for Settings > Delete everything, kept here so they can be tested.

export const DELETE_CONFIRM_TITLE = 'Delete everything?';

export const DELETE_CONFIRM_TEXT = [
  'This permanently deletes all your tasks, notes and drafts from the server and this phone, deletes the weekly backup copies, and disconnects Gmail.',
  '',
  'What remains:',
  '- Drafts already saved in Gmail stay in Gmail.',
  "- Azure's automatic database backups expire within 2 days.",
  '- Deleted weekly backup copies can be recovered in Azure for 14 days, then they are gone.',
  '- The audit log of events (no content) is kept.',
  '',
  'Export first if you want a copy.',
].join('\n');

export const DELETED_OK = 'Everything was deleted.';

export const GMAIL_NOT_DISCONNECTED =
  'Your data was deleted, but Gmail could not be disconnected. Remove Voice Inbox at myaccount.google.com > Security > Third-party connections.';

/** What to tell Solomon after the server answered a delete. */
export function afterDeleteMessage(body: { gmailDisconnected?: boolean; message?: string } | null | undefined): string {
  if (body?.gmailDisconnected === false) return body.message || GMAIL_NOT_DISCONNECTED;
  return DELETED_OK;
}
