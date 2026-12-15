import { SECRET } from '../shared/config.js';
import { log } from '../shared/log.js';
import type { Secrets } from '../shared/secrets.js';
import type { Store } from '../shared/store.js';
import { AppError, newId, nowIso } from '../shared/util.js';
import { type FetchLike, MESSAGE_ID_CORE } from './guard.js';

// Phase 1 permissions. gmail.readonly and calendar.readonly arrive in Phase 2.
export const SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/contacts.other.readonly',
];

export type Contact = { name: string; email: string };

/** Stored in place of the Google refresh token after "Turn off Gmail now". */
export const TURNED_OFF = 'turned-off';
const NO_TOKEN = new Set(['', 'unset', TURNED_OFF]);

/** Removes anything that could start a new header line, so names and subjects can't inject headers. */
export const oneLine = (s: string) => s.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();

function encodeHeader(s: string) {
  const v = oneLine(s);
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`;
}

export type DraftRequest = { toName?: string; toEmail?: string; subject: string; body: string; messageId?: string };

/** Accepts "<core>" or "core" and returns the core, or throws if it isn't one of ours. */
export function messageIdCore(id: string) {
  const core = id.replace(/^<|>$/g, '');
  if (!MESSAGE_ID_CORE.test(core)) throw new AppError('bad_request');
  return core;
}

export function buildRawMessage(d: DraftRequest) {
  const lines: string[] = [];
  if (d.messageId) lines.push(`Message-ID: <${messageIdCore(d.messageId)}>`);
  if (d.toEmail) {
    const email = oneLine(d.toEmail);
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) throw new AppError('bad_recipient', 400, "That email address doesn't look right.");
    const name = d.toName ? oneLine(d.toName).replace(/["\\]/g, '') : '';
    lines.push(`To: ${name ? `"${encodeHeader(name)}" ` : ''}<${email}>`);
  }
  lines.push(`Subject: ${encodeHeader(d.subject)}`);
  lines.push('MIME-Version: 1.0');
  lines.push('Content-Type: text/plain; charset=UTF-8');
  lines.push('Content-Transfer-Encoding: base64');
  lines.push('');
  lines.push(Buffer.from(d.body, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'));
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

export class GoogleMail {
  private accessToken: { value: string; until: number } | null = null;
  private warmed = false;

  constructor(private fetch: FetchLike, private secrets: Secrets, private store: Store, private clientId: string) {}

  private async token(): Promise<string> {
    if (this.accessToken && this.accessToken.until > Date.now()) return this.accessToken.value;
    const refresh = await this.secrets.get(SECRET.googleRefreshToken);
    if (refresh === TURNED_OFF) throw new AppError('google_turned_off', 409, 'Gmail is turned off. Sign in again in Settings to turn it back on.');
    if (!refresh || NO_TOKEN.has(refresh)) throw new AppError('google_not_connected', 409, 'Connect your Gmail in Settings first.');
    const secret = await this.secrets.get(SECRET.googleClientSecret);
    if (!secret) throw new AppError('server_not_configured', 500);
    const res = await this.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }).toString(),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data?.error === 'invalid_grant') {
        await this.store.addAudit({ id: newId(), type: 'google_expired', detail: {}, at: nowIso() });
        throw new AppError('google_signin_expired', 409, 'Your Gmail sign-in expired. Sign in again in Settings.');
      }
      log.error({ event: 'google_token_failed', status: String(res.status) });
      throw new AppError('google_unavailable', 503, "Gmail didn't answer. Try again in a minute.");
    }
    this.accessToken = { value: data.access_token, until: Date.now() + (Number(data.expires_in ?? 3600) - 60) * 1000 };
    return this.accessToken.value;
  }

  private async call(url: string, init: RequestInit = {}) {
    const t = await this.token();
    const res = await this.fetch(url, { ...init, headers: { ...(init.headers as any), authorization: `Bearer ${t}` } });
    if (res.status === 401) {
      this.accessToken = null;
      throw new AppError('google_signin_expired', 409, 'Your Gmail sign-in expired. Sign in again in Settings.');
    }
    if (!res.ok) {
      log.error({ event: 'google_call_failed', status: String(res.status) });
      throw new AppError('google_unavailable', 503, "Gmail didn't answer. Try again in a minute.");
    }
    return res.json() as Promise<any>;
  }

  async health(): Promise<'connected' | 'expired' | 'not_connected' | 'turned_off'> {
    try {
      await this.token();
      return 'connected';
    } catch (e: any) {
      if (e?.code === 'google_turned_off') return 'turned_off';
      if (e?.code === 'google_not_connected') return 'not_connected';
      if (e?.code === 'google_signin_expired') return 'expired';
      throw e;
    }
  }

  async createDraft(d: DraftRequest) {
    const raw = buildRawMessage(d);
    const r = await this.call('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: { raw } }),
    });
    return { draftId: String(r.id), messageId: String(r.message?.id ?? '') };
  }

  /** Read-only: finds a draft by the Message-ID this server gave it. Returns null if there is none. */
  async findDraft(messageId: string): Promise<{ draftId: string; messageId: string } | null> {
    const q = new URLSearchParams({ q: `rfc822msgid:${messageIdCore(messageId)}`, maxResults: '1' });
    const r = await this.call(`https://gmail.googleapis.com/gmail/v1/users/me/drafts?${q}`, { method: 'GET' });
    const d = r?.drafts?.[0];
    return d?.id ? { draftId: String(d.id), messageId: String(d.message?.id ?? '') } : null;
  }

  /**
   * Cancels the Google sign-in at Google, then removes the stored refresh token.
   * The token is removed even if Google can't be reached, so this app stops using
   * Gmail either way; revokedAtGoogle says whether Google confirmed it.
   * mark: what to leave in its place ('turned-off' for the off switch, 'unset' on account deletion).
   */
  async disconnect(mark: typeof TURNED_OFF | 'unset'): Promise<{ revokedAtGoogle: boolean }> {
    const refresh = await this.secrets.get(SECRET.googleRefreshToken);
    let revokedAtGoogle = true;
    if (refresh && !NO_TOKEN.has(refresh)) {
      try {
        const res = await this.fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: refresh }).toString(),
        });
        // 400 invalid_token means Google already treats it as cancelled (expired or revoked before).
        const data: any = res.ok ? {} : await res.json().catch(() => ({}));
        revokedAtGoogle = res.ok || data?.error === 'invalid_token';
        if (!revokedAtGoogle) log.error({ event: 'google_revoke_failed', status: String(res.status) });
      } catch {
        revokedAtGoogle = false;
        log.error({ event: 'google_revoke_failed', code: 'network' });
      }
    }
    await this.secrets.set(SECRET.googleRefreshToken, mark);
    this.accessToken = null;
    return { revokedAtGoogle };
  }

  async searchContacts(query: string): Promise<Contact[]> {
    const q = oneLine(query).slice(0, 100);
    if (!q) return [];
    const mask = 'names,emailAddresses';
    if (!this.warmed) {
      // Google asks for an empty "warm-up" search before the first real one.
      await this.call(`https://people.googleapis.com/v1/people:searchContacts?query=&readMask=${mask}`, { method: 'GET' }).catch(() => {});
      this.warmed = true;
    }
    const [a, b] = await Promise.all([
      this.call(`https://people.googleapis.com/v1/people:searchContacts?query=${encodeURIComponent(q)}&readMask=${mask}&pageSize=10`, { method: 'GET' }),
      this.call(`https://people.googleapis.com/v1/otherContacts:search?query=${encodeURIComponent(q)}&readMask=${mask}&pageSize=10`, { method: 'GET' }),
    ]);
    const out = new Map<string, Contact>();
    for (const r of [...(a.results ?? []), ...(b.results ?? [])]) {
      const p = r.person ?? {};
      const name = p.names?.[0]?.displayName ?? '';
      for (const e of p.emailAddresses ?? []) {
        const email = String(e.value ?? '').toLowerCase();
        if (email && !out.has(email)) out.set(email, { name: name || email, email });
      }
    }
    return [...out.values()].slice(0, 10);
  }
}
