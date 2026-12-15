import { describe, expect, it } from 'vitest';
import { buildRawMessage, GoogleMail } from '../src/mail/google.js';
import { MemorySecrets } from '../src/shared/secrets.js';
import { MemoryStore } from '../src/shared/store.js';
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

  it('allows cancelling the Google sign-in only at the exact revoke address, with nothing in the address', () => {
    expect(isAllowed('POST', 'https://oauth2.googleapis.com/revoke')?.name).toBe('oauth_revoke');
    expect(isAllowed('POST', 'https://oauth2.googleapis.com/revoke?token=abc')).toBeNull(); // token must not be in the address
    expect(isAllowed('GET', 'https://oauth2.googleapis.com/revoke')).toBeNull();
    expect(isAllowed('POST', 'https://oauth2.googleapis.com/revoke/')).toBeNull();
    expect(isAllowed('POST', 'https://oauth2.googleapis.com/revoke/x')).toBeNull();
    expect(isAllowed('POST', 'https://accounts.google.com/o/oauth2/revoke')).toBeNull();
    expect(isAllowed('POST', 'https://oauth2.googleapis.com.evil.example/revoke')).toBeNull();
  });

  it('turning Gmail off sends exactly the allowed revoke request, then forgets the sign-in', async () => {
    const seen: { url: string; method?: string; body?: string }[] = [];
    const f = makeGuardedFetch(async (url, init) => {
      seen.push({ url, method: init?.method, body: String(init?.body ?? '') });
      return new Response('{}', { status: 200 });
    });
    const secrets = new MemorySecrets({ 'google-refresh-token': 'rt-secret', 'google-client-secret': 's' });
    const g = new GoogleMail(f, secrets, new MemoryStore(), 'cid');
    expect(await g.disconnect('turned-off')).toEqual({ revokedAtGoogle: true });
    expect(seen).toHaveLength(1);
    expect(isAllowed('POST', seen[0].url)?.name).toBe('oauth_revoke');
    expect(seen[0].url).not.toContain('rt-secret');
    expect(seen[0].body).toBe('token=rt-secret');
    expect(secrets.values['google-refresh-token']).toBe('turned-off');
    expect(await g.health()).toBe('turned_off');
    await expect(g.createDraft({ toEmail: 'a@b.co', subject: 's', body: 'b' })).rejects.toMatchObject({ code: 'google_turned_off' });
  });

  it('if Google cannot be reached, the sign-in is still forgotten and the result says so', async () => {
    const f = makeGuardedFetch(async () => { throw new Error('network down'); });
    const secrets = new MemorySecrets({ 'google-refresh-token': 'rt-secret' });
    const g = new GoogleMail(f, secrets, new MemoryStore(), 'cid');
    expect(await g.disconnect('turned-off')).toEqual({ revokedAtGoogle: false });
    expect(secrets.values['google-refresh-token']).toBe('turned-off');
  });

  it('a token Google already treats as cancelled counts as revoked', async () => {
    const f = makeGuardedFetch(async () => new Response(JSON.stringify({ error: 'invalid_token' }), { status: 400 }));
    const g = new GoogleMail(f, new MemorySecrets({ 'google-refresh-token': 'old' }), new MemoryStore(), 'cid');
    expect(await g.disconnect('turned-off')).toEqual({ revokedAtGoogle: true });
  });

  it('allows the read-only drafts lookup only by one exact Message-ID', () => {
    expect(isAllowed('GET', `${G}/drafts?q=rfc822msgid%3Aabc123%40voice-inbox.invalid&maxResults=1`)?.name).toBe('find_draft');
    expect(isAllowed('GET', `${G}/drafts?q=rfc822msgid:abc123@voice-inbox.invalid`)?.name).toBe('find_draft');
  });

  const refusedLookups: string[] = [
    `${G}/drafts`, // listing all drafts
    `${G}/drafts?maxResults=1`,
    `${G}/drafts?q=`,
    `${G}/drafts?q=from%3Adana%40example.com`, // any other search
    `${G}/drafts?q=rfc822msgid%3Aabc%40x.invalid%20OR%20from%3Adana`, // search smuggled after the id
    `${G}/drafts?q=rfc822msgid%3Aabc%40x.invalid&q=in%3Aanywhere`, // a second q
    `${G}/drafts?q=rfc822msgid%3Aabc%40x.invalid&maxResults=500`,
    `${G}/drafts?q=rfc822msgid%3Aabc%40x.invalid&includeSpamTrash=true`,
    `${G}/drafts?q=rfc822msgid%3Aabc%40x.invalid&fields=drafts(message(payload))`,
    `${G}/drafts?q=rfc822msgid%3Aabc%40x.invalid#frag`,
    `${G}/drafts/abc?q=rfc822msgid%3Aabc%40x.invalid`, // reading one draft
    `${G}/messages?q=rfc822msgid%3Aabc%40x.invalid`, // searching mail
  ];
  it.each(refusedLookups)('refuses GET %s', url => {
    expect(isAllowed('GET', url)).toBeNull();
  });
  it('refuses the lookup address with any other method', () => {
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) expect(isAllowed(m, `${G}/drafts?q=rfc822msgid%3Aabc%40x.invalid`)?.name ?? null).not.toBe('find_draft');
  });

  it('the drafts lookup sends exactly the allowed request', async () => {
    const seen: { url: string; method?: string }[] = [];
    const f = makeGuardedFetch(async (url, init) => {
      seen.push({ url, method: init?.method });
      if (url.includes('/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }));
      return new Response(JSON.stringify({ drafts: [{ id: 'r1', message: { id: 'm1' } }] }));
    });
    const g = new GoogleMail(f, new MemorySecrets({ 'google-refresh-token': 'rt', 'google-client-secret': 's' }), new MemoryStore(), 'cid');
    expect(await g.findDraft('<abc123@voice-inbox.invalid>')).toEqual({ draftId: 'r1', messageId: 'm1' });
    expect(isAllowed('GET', seen[1].url)?.name).toBe('find_draft');
    await expect(g.findDraft('abc@x.invalid OR from:dana')).rejects.toThrow();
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
  it('adds the server Message-ID header and refuses anything odd in it', () => {
    const text = Buffer.from(buildRawMessage({ toEmail: 'a@b.co', subject: 's', body: 'b', messageId: '<abc123@voice-inbox.invalid>' }), 'base64url').toString('utf8');
    expect(text.split('\r\n')[0]).toBe('Message-ID: <abc123@voice-inbox.invalid>');
    expect(() => buildRawMessage({ toEmail: 'a@b.co', subject: 's', body: 'b', messageId: '<x@y>\r\nBcc: spy@evil.example' })).toThrow();
  });
  it('encodes non-English subjects safely', () => {
    const text = Buffer.from(buildRawMessage({ toEmail: 'a@b.co', subject: 'שלום', body: 'x' }), 'base64url').toString('utf8');
    expect(text).toContain('Subject: =?UTF-8?B?');
  });
});
