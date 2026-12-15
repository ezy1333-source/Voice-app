import { config } from './config';
import { getSession, markServerContact, setSession, type Session } from './session';

// Every call to the Voice Inbox server goes through here. It adds the phone's
// pass, renews it when it runs out, and turns failures into a few clear kinds.

export class OfflineError extends Error {
  constructor() { super('offline'); }
}
export class RevokedError extends Error {
  constructor() { super('device_revoked'); }
}
export class SignedOutError extends Error {
  constructor() { super('signed_out'); }
}
export class ApiError extends Error {
  constructor(public code: string, public status: number, public userMessage?: string) { super(code); }
  get retryable() { return this.status >= 500 || this.status === 429 || this.code === 'in_progress' || this.code === 'retry_capture'; }
}

function timeout(ms: number) {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

async function raw(path: string, init: RequestInit & { auth?: boolean } = {}, token?: string) {
  let res: Response;
  try {
    res = await fetch(`${config.apiBaseUrl}/api/v1/${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers as any) },
      signal: timeout(60_000),
    });
  } catch {
    throw new OfflineError();
  }
  const body: any = await res.json().catch(() => ({}));
  return { res, body };
}

let refreshing: Promise<Session> | null = null;

async function renew(s: Session): Promise<Session> {
  refreshing ??= (async () => {
    const { res, body } = await raw('token/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: s.refreshToken }) });
    if (res.ok) {
      await setSession(body);
      return body as Session;
    }
    if (body?.error === 'device_revoked') throw new RevokedError();
    throw new SignedOutError();
  })().finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T = any>(path: string, opts: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<T> {
  let s = await getSession();
  if (!s) throw new SignedOutError();
  if (Date.parse(s.accessExpires) < Date.now() + 30_000) s = await renew(s);
  const init: RequestInit = { method: opts.method ?? 'GET', ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) };
  let { res, body } = await raw(path, init, s.accessToken);
  if (res.status === 401 && body?.error === 'token_expired') {
    s = await renew(s);
    ({ res, body } = await raw(path, init, s.accessToken));
  }
  if (res.status === 401) {
    if (body?.error === 'device_revoked') throw new RevokedError();
    throw new SignedOutError();
  }
  await markServerContact();
  if (!res.ok) throw new ApiError(body?.error ?? 'error', res.status, body?.message);
  return body as T;
}

/** Trades the one-time code from the Google sign-in for this phone's pass. */
export async function linkPhone(code: string, nonce: string, deviceName: string) {
  const { res, body } = await raw('link/exchange', { method: 'POST', body: JSON.stringify({ code, nonce, deviceName }) });
  if (!res.ok) throw new ApiError(body?.error ?? 'error', res.status, body?.message);
  await setSession(body);
  await markServerContact();
  return body as Session;
}
