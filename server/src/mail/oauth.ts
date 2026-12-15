import { SECRET } from '../shared/config.js';
import type { Secrets } from '../shared/secrets.js';
import type { Store } from '../shared/store.js';
import { addSeconds, AppError, newId, newToken, nowIso, sha256 } from '../shared/util.js';
import type { FetchLike } from './guard.js';
import { SCOPES } from './google.js';

// Google sign-in, done on the server so the long-lived Google pass never
// reaches the phone:
// 1. The phone opens /oauth/start in a browser with a one-time nonce.
// 2. Google sends the owner back to /oauth/callback with a code.
// 3. This service swaps the code for Google's tokens, keeps the refresh token
//    in Key Vault, and hands the phone a one-time link code (5 minutes).
// 4. The phone trades the link code for its own device pass at the api app.

export type OAuthDeps = {
  fetch: FetchLike;
  secrets: Secrets;
  store: Store;
  clientId: string;
  redirectUri: string; // https://<mail app>/api/oauth/callback
  ownerEmail: string;
  appRedirect: string; // voiceinbox://linked
};

export async function startUrl(d: OAuthDeps, appNonce: string) {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(appNonce)) throw new AppError('bad_nonce');
  const state = newToken();
  await d.store.putLink({ id: sha256(state), kind: 'state', appNonce, expiresAt: addSeconds(600), used: false });
  const p = new URLSearchParams({
    client_id: d.clientId,
    redirect_uri: d.redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    login_hint: d.ownerEmail,
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p.toString()}`;
}

function decodeJwtPayload(jwt: string): any {
  const part = jwt.split('.')[1];
  if (!part) throw new AppError('bad_id_token', 502);
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

export async function handleCallback(d: OAuthDeps, q: { code?: string; state?: string; error?: string }) {
  const fail = (why: string) => `${d.appRedirect}?error=${encodeURIComponent(why)}`;
  if (q.error) return fail('google_declined');
  if (!q.code || !q.state) return fail('missing_code');

  const st = await d.store.getLink(sha256(q.state));
  if (!st || st.kind !== 'state' || st.used || st.expiresAt < nowIso()) return fail('expired');
  await d.store.putLink({ ...st, used: true });

  const secret = await d.secrets.get(SECRET.googleClientSecret);
  if (!secret) throw new AppError('server_not_configured', 500);
  const res = await d.fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: d.clientId, client_secret: secret, code: q.code, grant_type: 'authorization_code', redirect_uri: d.redirectUri }).toString(),
  });
  const tok: any = await res.json().catch(() => ({}));
  if (!res.ok || !tok.id_token) return fail('google_exchange_failed');

  // The id_token came straight from Google's token endpoint over TLS, so its claims can be read directly.
  const claims = decodeJwtPayload(tok.id_token);
  if (claims.aud !== d.clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) return fail('bad_token');
  if (String(claims.email ?? '').toLowerCase() !== d.ownerEmail || claims.email_verified !== true) return fail('wrong_account');

  const granted = String(tok.scope ?? '').split(' ');
  if (!granted.includes('https://www.googleapis.com/auth/gmail.compose')) return fail('drafts_permission_missing');
  if (!tok.refresh_token) return fail('no_refresh_token');

  await d.secrets.set(SECRET.googleRefreshToken, tok.refresh_token);
  const code = newToken();
  await d.store.putLink({ id: sha256(code), kind: 'code', appNonce: st.appNonce, expiresAt: addSeconds(300), used: false });
  await d.store.addAudit({ id: newId(), type: 'signin', detail: { method: 'google' }, at: nowIso() });
  return `${d.appRedirect}?code=${encodeURIComponent(code)}`;
}
