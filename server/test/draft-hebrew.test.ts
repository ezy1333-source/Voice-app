import { describe, expect, it } from 'vitest';
import { buildRawMessage } from '../src/mail/google.js';

describe('Hebrew drafts', () => {
  it('keeps Hebrew subject and body exactly, in UTF-8', () => {
    const subject = 'שבת שלום';
    const body = 'שלום דוד,\nנתראה בשיעור מחר.\nשלמה';
    const raw = Buffer.from(buildRawMessage({ toName: 'דוד', toEmail: 'david@example.com', subject, body }), 'base64url').toString('utf8');
    expect(raw).toContain('Content-Type: text/plain; charset=UTF-8');
    const subj = raw.match(/^Subject: =\?UTF-8\?B\?([^?]+)\?=/m)![1];
    expect(Buffer.from(subj, 'base64').toString('utf8')).toBe(subject);
    const b64 = raw.split('\r\n\r\n')[1].replace(/\r\n/g, '');
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe(body);
  });
});
