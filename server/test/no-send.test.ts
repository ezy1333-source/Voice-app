import { describe, expect, it } from 'vitest';
import { buildRawMessage } from '../src/mail/google.js';
import { BlockedRequestError, isAllowed, makeGuardedFetch } from '../src/mail/guard.js';

// No-send proof, check 2 of 3: the mail service refuses every request that
// isn't on the reviewed allow-list, before anything leaves the server.

const G = 'https://gmail.googleapis.com/gmail/v1/users/me';

describe('restricted mail service allow-list', () => {
  it('allows only creating drafts, contact lookup and token refresh', () => {
    expect(isAllowed('POST', `${G}/drafts`)?.name).toBe('create_draft');
    expect(isAllowed('POST', 'https://oauth2.googleapis.com/token')?.name).toBe('oauth_token');
    expect(isAllowed('GET', 'https://people.googleapis.com/v1/people:searchContacts?query=a')?.name).toBe('search_contacts');
    expect(isAllowed('GET', 'https://people.googleapis.com/v1/otherContacts:search?query=a')?.name).toBe('search_other_contacts');
  });

  const refused: [string, string][] = [
    ['POST', `${G}/${'drafts'}/${'send'}`],
    ['POST', `${G}/${'messages'}/${'send'}`],
    ['POST', `${G}/messages/abc/${'trash'}`],
    ['DELETE', `${G}/messages/abc`],
    ['DELETE', `${G}/drafts/abc`],
    ['POST', `${G}/messages/batchDelete`],
    ['POST', `${G}/messages/abc/modify`],
    ['GET', `${G}/messages`], // reading mail is Phase 2, not allowed yet
    ['PUT', `${G}/drafts/abc`],
    ['GET', `${G}/drafts`],
    ['POST', `https://gmail.googleapis.com.evil.example/gmail/v1/users/me/drafts`],
    ['POST', `https://user:pw@gmail.googleapis.com/gmail/v1/users/me/drafts`],
    ['POST', `${G}/drafts/`],
    ['POST', `${G}/drafts/../messages/${'send'}`],
    ['POST', 'not a url'],
  ];
  it.each(refused)('refuses %s %s', (method, url) => {
    expect(isAllowed(method, url)).toBeNull();
  });

  it('never passes a refused request to the network', async () => {
    let calls = 0;
    const f = makeGuardedFetch(async () => { calls++; return new Response('{}'); });
    await expect(f(`${G}/${'drafts'}/${'send'}`, { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(BlockedRequestError);
    await expect(f(`${G}/messages/x`, { method: 'DELETE' })).rejects.toBeInstanceOf(BlockedRequestError);
    expect(calls).toBe(0);
    await f(`${G}/drafts`, { method: 'POST', body: '{}' });
    expect(calls).toBe(1);
  });
});

describe('draft message building', () => {
  it('stops header injection through the name or subject', () => {
    const raw = buildRawMessage({ toName: 'Dana\r\nBcc: spy@evil.example', toEmail: 'dana@example.com', subject: 'Hi\r\nBcc: spy@evil.example', body: 'Body' });
    const text = Buffer.from(raw, 'base64url').toString('utf8');
    const headerBlock = text.split('\r\n\r\n')[0];
    expect(headerBlock.split('\r\n').some(l => l.startsWith('Bcc:'))).toBe(false);
  });
  it('refuses a malformed address', () => {
    expect(() => buildRawMessage({ toEmail: 'not an email', subject: 's', body: 'b' })).toThrow();
  });
  it('encodes non-English subjects safely', () => {
    const text = Buffer.from(buildRawMessage({ toEmail: 'a@b.co', subject: 'שלום', body: 'x' }), 'base64url').toString('utf8');
    expect(text).toContain('Subject: =?UTF-8?B?');
  });
});
