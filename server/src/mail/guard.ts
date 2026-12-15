import { log } from '../shared/log.js';

// THE NO-SEND RULE, ENFORCED IN CODE.
// Every request the mail service makes to Google passes through guardedFetch.
// Only the exact addresses below are allowed. Sending, deleting, trashing and
// label changes have no rule, so they are refused before leaving the server,
// even though Google's draft permission would technically allow sending.
//
// Phase 2 will add two read-only rules (list messages, get one message).
// Any change to this list must be reviewed by the owner.
//
// oauth_revoke (approved by the owner, WORKPLAN.md Stage 1 fix 6): cancels
// the Google sign-in at Google ("Turn off Gmail now"). The token goes in the
// request body, never the address, so the address must have no query at all.
//
// find_draft (approved by the owner, WORKPLAN.md Stage 1 fix 3): a read-only
// drafts lookup by one exact Message-ID, used only to avoid a duplicate draft
// after a lost reply. Its query is checked too: only q=rfc822msgid:<id> and an
// optional small maxResults are allowed.

type Rule = { name: string; method: 'GET' | 'POST'; origin: string; path: string; query?: (p: URLSearchParams) => boolean };

/** Message-IDs this server generates: letters, digits, dots, dashes and underscores, one @. */
export const MESSAGE_ID_CORE = /^[A-Za-z0-9._-]{1,100}@[A-Za-z0-9.-]{1,100}$/;

function findDraftQuery(p: URLSearchParams) {
  const keys = [...p.keys()];
  if (!keys.includes('q') || keys.some(k => k !== 'q' && k !== 'maxResults') || new Set(keys).size !== keys.length) return false;
  const q = p.get('q') ?? '';
  if (!q.startsWith('rfc822msgid:') || !MESSAGE_ID_CORE.test(q.slice('rfc822msgid:'.length))) return false;
  const max = p.get('maxResults');
  return max === null || /^[1-9]$/.test(max);
}

export const RULES: readonly Rule[] = Object.freeze([
  { name: 'oauth_token', method: 'POST', origin: 'https://oauth2.googleapis.com', path: '/token' },
  { name: 'oauth_revoke', method: 'POST', origin: 'https://oauth2.googleapis.com', path: '/revoke', query: p => [...p.keys()].length === 0 },
  { name: 'create_draft', method: 'POST', origin: 'https://gmail.googleapis.com', path: '/gmail/v1/users/me/drafts' },
  { name: 'find_draft', method: 'GET', origin: 'https://gmail.googleapis.com', path: '/gmail/v1/users/me/drafts', query: findDraftQuery },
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
  // A rule with a query check also needs its query to pass; the others ignore the query.
  return (
    RULES.find(
      r => r.method === method.toUpperCase() && r.origin === u.origin && r.path === u.pathname && !u.username && !u.password && !u.hash && (!r.query || r.query(u.searchParams)),
    ) ?? null
  );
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
