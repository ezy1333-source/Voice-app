import { describe, expect, it } from 'vitest';
import { handleApi } from '../src/api/handlers.js';
import { handleCallback, startUrl, type OAuthDeps } from '../src/mail/oauth.js';
import { clean } from '../src/shared/log.js';
import { MemorySecrets } from '../src/shared/secrets.js';
import { MemoryStore } from '../src/shared/store.js';
import { makeDeps, req, signedInDevice } from './helpers.js';

const op = (o: Record<string, unknown>) => ({ opId: `op-${Math.random().toString(36).slice(2, 12)}`, ...o });

describe('device sign-in and revocation', () => {
  it('rejects calls without a pass', async () => {
    const { deps } = makeDeps();
    const r = await handleApi('GET', 'sync', req('GET'), deps);
    expect(r.status).toBe(401);
  });

  it('a revoked phone is cut off immediately', async () => {
    const { deps, store } = makeDeps();
    const a = await signedInDevice(store, 'Phone A');
    const b = await signedInDevice(store, 'Phone B');
    expect((await handleApi('POST', `devices/${b.deviceId}/revoke`, req('POST', {}, { token: a.accessToken }), deps)).status).toBe(200);
    const r = await handleApi('GET', 'sync', req('GET', undefined, { token: b.accessToken }), deps);
    expect(r).toMatchObject({ status: 401, body: { error: 'device_revoked' } });
    const r2 = await handleApi('POST', 'token/refresh', req('POST', { refreshToken: b.refreshToken }), deps);
    expect(r2.status).toBe(401);
  });

  it('refresh tokens work once and are replaced', async () => {
    const { deps, store } = makeDeps();
    const a = await signedInDevice(store);
    const r1 = await handleApi('POST', 'token/refresh', req('POST', { refreshToken: a.refreshToken }), deps);
    expect(r1.status).toBe(200);
    const r2 = await handleApi('POST', 'token/refresh', req('POST', { refreshToken: a.refreshToken }), deps);
    expect(r2.status).toBe(401);
  });

  it('a link code can be used only once', async () => {
    const { deps } = makeDeps();
    const r = await handleApi('POST', 'link/exchange', req('POST', { code: 'never-issued-code-123', nonce: 'nonce-for-tests-0001', deviceName: 'x' }), deps);
    expect(r.status).toBe(401);
  });
});

describe('writes from the phone', () => {
  it('ignores a repeated request, so nothing is created twice', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    const o = op({ type: 'create', itemId: 'item-00000001', fields: { kind: 'task', text: 'Call Dana' } });
    await handleApi('POST', 'items/batch', req('POST', { ops: [o] }, { token: dev.accessToken }), deps);
    await handleApi('POST', 'items/batch', req('POST', { ops: [o] }, { token: dev.accessToken }), deps);
    expect(await store.listItems()).toHaveLength(1);
    expect((await store.getItem('item-00000001'))?.version).toBe(1);
  });

  it('sync returns only what changed since the last cursor', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'item-00000002', fields: { kind: 'note', text: 'n1' } })] }, { token: dev.accessToken }), deps);
    const s1: any = (await handleApi('GET', 'sync', req('GET', undefined, { token: dev.accessToken, query: { since: '0' } }), deps)).body;
    expect(s1.items).toHaveLength(1);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'update', itemId: 'item-00000002', fields: { text: 'n2' } })] }, { token: dev.accessToken }), deps);
    const s2: any = (await handleApi('GET', 'sync', req('GET', undefined, { token: dev.accessToken, query: { since: String(s1.cursor) } }), deps)).body;
    expect(s2.items).toHaveLength(1);
    expect(s2.items[0].text).toBe('n2');
  });

  it('the phone cannot set server-owned fields such as the Gmail draft id', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    const r = await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'item-00000003', fields: { kind: 'draft', text: 'x', draft: { gmailDraftId: 'fake' } } })] }, { token: dev.accessToken }), deps);
    expect(r.status).toBe(200);
    expect((await store.getItem('item-00000003'))?.draft?.gmailDraftId).toBeUndefined();
  });
});

describe('Gmail drafts', () => {
  async function draftSetup() {
    const env = makeDeps();
    const dev = await signedInDevice(env.store);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'draft-0000001', fields: { kind: 'draft', text: 'Lunch', draft: { toName: 'Dana', toEmail: 'dana@example.com', subject: 'Lunch', body: 'Friday?' } } })] }, { token: dev.accessToken }), env.deps);
    return { ...env, dev };
  }

  it('saves one draft even when the button is tapped twice at the same moment', async () => {
    const { deps, mail, dev } = await draftSetup();
    mail.delayMs = 50;
    const [a, b] = await Promise.all([
      handleApi('POST', 'drafts/draft-0000001/save', req('POST', {}, { token: dev.accessToken }), deps),
      handleApi('POST', 'drafts/draft-0000001/save', req('POST', {}, { token: dev.accessToken }), deps),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const c = await handleApi('POST', 'drafts/draft-0000001/save', req('POST', {}, { token: dev.accessToken }), deps);
    expect((c.body as any).alreadySaved).toBe(true);
    expect(mail.drafts).toHaveLength(1);
  });

  const save = (deps: any, token: string) => handleApi('POST', 'drafts/draft-0000001/save', req('POST', {}, { token }), deps);

  it('a lost reply from Gmail does not make a second draft on retry', async () => {
    const { deps, mail, dev, store } = await draftSetup();
    mail.loseNextReply = true;
    const first = await save(deps, dev.accessToken);
    expect(first.status).toBe(500); // the phone sees a failure and retries later
    expect(mail.drafts).toHaveLength(1); // ...but Gmail did make the draft
    const marker = (await store.getItem('draft-0000001'))!.draft!.creatingMessageId!;
    expect(marker).toMatch(/^<[0-9a-f]{32}@voice-inbox\.invalid>$/);
    expect(mail.drafts[0].messageId).toBe(marker);

    const retry = await save(deps, dev.accessToken);
    expect(retry.status).toBe(200);
    expect(mail.drafts).toHaveLength(1); // found, not created again
    expect(mail.findCalls).toEqual([marker]);
    const item = (await store.getItem('draft-0000001'))!;
    expect(item.draft).toMatchObject({ gmailDraftId: 'd1', gmailMessageId: 'm1' });
    expect(item.draft!.creatingMessageId).toBeUndefined();
    expect((await store.listAudit(5))[0]).toMatchObject({ type: 'draft_created', detail: { recovered: true } });
  });

  it('if the first try never reached Gmail, the retry creates the draft with the same Message-ID', async () => {
    const { deps, mail, dev, store } = await draftSetup();
    const real = mail.createDraft.bind(mail);
    mail.createDraft = async () => { throw new Error('never arrived'); };
    expect((await save(deps, dev.accessToken)).status).toBe(500);
    expect(mail.drafts).toHaveLength(0);
    const marker = (await store.getItem('draft-0000001'))!.draft!.creatingMessageId!;
    mail.createDraft = real;
    expect((await save(deps, dev.accessToken)).status).toBe(200);
    expect(mail.drafts).toHaveLength(1);
    expect(mail.drafts[0].messageId).toBe(marker);
  });

  it('a normal save does not look anything up in Gmail', async () => {
    const { deps, mail, dev } = await draftSetup();
    expect((await save(deps, dev.accessToken)).status).toBe(200);
    expect(mail.findCalls).toHaveLength(0);
    expect(mail.drafts).toHaveLength(1);
  });

  it('refuses to save a draft with no recipient chosen', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'draft-0000002', fields: { kind: 'draft', text: 'x', draft: { toName: 'Mike', subject: 'x', body: 'y' } } })] }, { token: dev.accessToken }), deps);
    const r = await handleApi('POST', 'drafts/draft-0000002/save', req('POST', {}, { token: dev.accessToken }), deps);
    expect(r).toMatchObject({ status: 400, body: { error: 'needs_recipient' } });
  });
});

describe('export and delete', () => {
  it('exports everything and deletes everything on request', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'item-00000009', fields: { kind: 'task', text: 't' } })] }, { token: dev.accessToken }), deps);
    const ex: any = (await handleApi('GET', 'export', req('GET', undefined, { token: dev.accessToken }), deps)).body;
    expect(ex.items).toHaveLength(1);
    expect(JSON.stringify(ex)).not.toMatch(/accessHash|refreshHash/);
    const del = await handleApi('POST', 'account/delete', req('POST', { confirm: 'DELETE MY DATA' }, { token: dev.accessToken }), deps);
    expect(del.status).toBe(200);
    expect(await store.listItems()).toHaveLength(0);
  });

  const deleteAll = (deps: any, token: string) => handleApi('POST', 'account/delete', req('POST', { confirm: 'DELETE MY DATA' }, { token }), deps);

  it('also deletes the weekly export copies and disconnects Gmail', async () => {
    const { deps, store, exports, mail } = makeDeps();
    let forgot = 0;
    mail.forget = async () => { forgot++; };
    const dev = await signedInDevice(store);
    const r = await deleteAll(deps, dev.accessToken);
    expect(r).toMatchObject({ status: 200, body: { ok: true, gmailDisconnected: true } });
    expect((r.body as any).message).toBeUndefined();
    expect(exports.blobs).toHaveLength(0);
    expect(forgot).toBe(1);
    expect(await store.listDevices()).toHaveLength(0);
    const audit = await store.listAudit(10);
    expect(audit[0]).toMatchObject({ type: 'account_deleted', detail: { exportsDeleted: 2, gmailDisconnected: true } });
  });

  it('if Gmail cannot be disconnected, the data is still deleted and the app is told', async () => {
    const { deps, store, mail } = makeDeps();
    mail.forget = async () => { throw new Error('mail app down'); };
    const dev = await signedInDevice(store);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'item-00000010', fields: { kind: 'task', text: 't' } })] }, { token: dev.accessToken }), deps);
    const r = await deleteAll(deps, dev.accessToken);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, gmailDisconnected: false });
    expect((r.body as any).message).toBe(
      'Your data was deleted, but Gmail could not be disconnected. Remove Voice Inbox at myaccount.google.com > Security > Third-party connections.',
    );
    expect(await store.listItems()).toHaveLength(0);
    expect((await store.listAudit(10))[0]).toMatchObject({ type: 'account_deleted', detail: { gmailDisconnected: false } });
  });

  it('if the export copies cannot be deleted, nothing is deleted and the phone can try again', async () => {
    const { deps, store, exports } = makeDeps();
    exports.fail = true;
    const dev = await signedInDevice(store);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'item-00000011', fields: { kind: 'task', text: 't' } })] }, { token: dev.accessToken }), deps);
    const r = await deleteAll(deps, dev.accessToken);
    expect(r).toMatchObject({ status: 503, body: { error: 'delete_failed' } });
    expect(await store.listItems()).toHaveLength(1);
    exports.fail = false;
    expect((await deleteAll(deps, dev.accessToken)).status).toBe(200);
    expect(await store.listItems()).toHaveLength(0);
    expect(exports.blobs).toHaveLength(0);
  });
});

describe('Turn off Gmail now', () => {
  it('turns Gmail off and the status then says so', async () => {
    const { deps, store, mail } = makeDeps();
    const dev = await signedInDevice(store);
    const r = await handleApi('POST', 'gmail/off', req('POST', {}, { token: dev.accessToken }), deps);
    expect(r).toMatchObject({ status: 200, body: { ok: true, revokedAtGoogle: true } });
    expect(mail.google).toBe('turned_off');
    const st = await handleApi('GET', 'status', req('GET', undefined, { token: dev.accessToken }), deps);
    expect((st.body as any).google).toBe('turned_off');
  });

  it('tells the owner what to do if Google could not confirm', async () => {
    const { deps, store, mail } = makeDeps();
    mail.turnOffGmail = async () => ({ revokedAtGoogle: false });
    const dev = await signedInDevice(store);
    const r = await handleApi('POST', 'gmail/off', req('POST', {}, { token: dev.accessToken }), deps);
    expect(r.body).toMatchObject({ ok: true, revokedAtGoogle: false });
    expect((r.body as any).message).toContain('myaccount.google.com > Security > Third-party connections');
  });

  it('needs a signed-in phone', async () => {
    const { deps } = makeDeps();
    expect((await handleApi('POST', 'gmail/off', req('POST', {}), deps)).status).toBe(401);
  });
});

describe('Google sign-in on the server', () => {
  function oauthDeps(idToken: Record<string, unknown>, scope = 'openid email https://www.googleapis.com/auth/gmail.compose') {
    const store = new MemoryStore();
    const secrets = new MemorySecrets({ 'google-client-secret': 'shh' });
    const d: OAuthDeps = {
      store,
      secrets,
      clientId: 'client-1',
      redirectUri: 'https://mail.example/api/oauth/callback',
      ownerEmail: 'owner@gmail.com',
      appRedirect: 'voiceinbox://linked',
      fetch: async () =>
        new Response(JSON.stringify({ refresh_token: 'rt-1', scope, id_token: `x.${Buffer.from(JSON.stringify(idToken)).toString('base64url')}.y` }), { status: 200 }),
    };
    return { d, store, secrets };
  }
  const goodClaims = { aud: 'client-1', iss: 'https://accounts.google.com', email: 'owner@gmail.com', email_verified: true };

  it('accepts only the owner account, and only once per sign-in', async () => {
    const { d, secrets } = oauthDeps(goodClaims);
    const url = new URL(await startUrl(d, 'nonce-abcdefghijklmnop'));
    expect(url.searchParams.get('scope')).not.toMatch(/gmail\.send|gmail\.modify|mail\.google\.com/);
    const state = url.searchParams.get('state')!;
    const back = await handleCallback(d, { code: 'c', state });
    expect(back).toMatch(/^voiceinbox:\/\/linked\?code=/);
    expect(secrets.values['google-refresh-token']).toBe('rt-1');
    expect(await handleCallback(d, { code: 'c', state })).toContain('error=expired');
  });

  it('refuses a different Google account', async () => {
    const { d, secrets } = oauthDeps({ ...goodClaims, email: 'someone.else@gmail.com' });
    const state = new URL(await startUrl(d, 'nonce-abcdefghijklmnop')).searchParams.get('state')!;
    expect(await handleCallback(d, { code: 'c', state })).toContain('error=wrong_account');
    expect(secrets.values['google-refresh-token']).toBeUndefined();
  });

  it('refuses when the draft permission was not granted', async () => {
    const { d } = oauthDeps(goodClaims, 'openid email');
    const state = new URL(await startUrl(d, 'nonce-abcdefghijklmnop')).searchParams.get('state')!;
    expect(await handleCallback(d, { code: 'c', state })).toContain('error=drafts_permission_missing');
  });
});

describe('logs', () => {
  it('drop any field that could carry content', () => {
    const out = clean({ event: 'x', text: 'Call Dana about the $40,000 invoice', email: 'dana@example.com', itemId: 'abc123', code: 'Dana Smith <dana@x>' });
    expect(out).toEqual({ event: 'x', itemId: 'abc123', code: '[redacted]' });
  });
});
