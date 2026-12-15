import { log } from '../shared/log.js';

// THE NO-SEND RULE, ENFORCED IN CODE.
// Every request the mail service makes to Google passes through guardedFetch.
// Only the exact addresses below are allowed. Sending, deleting, trashing and
// label changes have no rule, so they are refused before leaving the server,
// even though Google's draft permission would technically allow sending.
//
// Phase 2 will add two read-only rules (list messages, get one message).
// Any change to this list must be reviewed by the owner.

type Rule = { name: string; method: 'GET' | 'POST'; origin: string; path: string };

export const RULES: readonly Rule[] = Object.freeze([
  { name: 'oauth_token', method: 'POST', origin: 'https://oauth2.googleapis.com', path: '/token' },
  { name: 'create_draft', method: 'POST', origin: 'https://gmail.googleapis.com', path: '/gmail/v1/users/me/drafts' },
  { name: 'search_contacts', method: 'GET', origin: 'https://people.googleapis.com', path: '/v1/people:searchContacts' },
  { name: 'search_other_contacts', method: 'GET', origin: 'https://people.googleapis.com', path: '/v1/otherContacts:search' },
]);

export class BlockedRequestError extends Error {
  constructor() {
    super('blocked_google_request');
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function isAllowed(method: string, rawUrl: string): Rule | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  // Exact match on origin and path, so a longer path (like the draft-sending one) never matches.
  return RULES.find(r => r.method === method.toUpperCase() && r.origin === u.origin && r.path === u.pathname && !u.username && !u.password) ?? null;
}

export function makeGuardedFetch(fetchImpl: FetchLike): FetchLike {
  return async (url, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const rule = isAllowed(method, url);
    if (!rule) {
      log.error({ event: 'google_request_blocked', code: method });
      throw new BlockedRequestError();
    }
    return fetchImpl(url, { ...init, method, redirect: 'error' });
  };
}
