import { app, type HttpRequest, type HttpResponseInit } from '@azure/functions';
import { config, inFunctionsHost, MAIL_SECRETS, SECRET } from '../shared/config.js';
import { log } from '../shared/log.js';
import { KeyVaultSecrets, type Secrets } from '../shared/secrets.js';
import type { Store } from '../shared/store.js';
import { CosmosStore } from '../shared/store-cosmos.js';
import { AppError, newId, nowIso, safeEqual } from '../shared/util.js';
import { GoogleMail, TURNED_OFF } from './google.js';
import { makeGuardedFetch } from './guard.js';
import { handleCallback, startUrl, type OAuthDeps } from './oauth.js';

// The restricted mail service: its own Function app, its own identity, and the
// only code with access to the Google sign-in. It offers exactly what Phase 1
// needs: sign in, create a draft, find a draft it created (by Message-ID),
// look up a contact, check health, turn Gmail off, forget.

export type MailDeps = { store: Store; secrets: Secrets; google: GoogleMail; oauth: OAuthDeps };

let deps: MailDeps | null = null;
function getDeps(): MailDeps {
  if (deps) return deps;
  const store = new CosmosStore(config.cosmosEndpoint(), config.cosmosDatabase(), config.cosmosContainer());
  const secrets = new KeyVaultSecrets(config.keyVaultUrl(), MAIL_SECRETS);
  const gfetch = makeGuardedFetch(fetch);
  deps = {
    store,
    secrets,
    google: new GoogleMail(gfetch, secrets, store, config.googleClientId()),
    oauth: {
      fetch: gfetch,
      secrets,
      store,
      clientId: config.googleClientId(),
      redirectUri: `${config.mailBaseUrl()}/api/oauth/callback`,
      ownerEmail: config.ownerEmail(),
      appRedirect: config.appRedirect(),
    },
  };
  return deps;
}

const json = (status: number, body: unknown): HttpResponseInit => ({ status, jsonBody: body, headers: { 'cache-control': 'no-store' } });

function asError(e: unknown): HttpResponseInit {
  if (e instanceof AppError) return json(e.status, { error: e.code, message: e.userMessage });
  log.error({ event: 'mail_unhandled', code: (e as any)?.message?.slice?.(0, 60) });
  return json(500, { error: 'server_error' });
}

async function requireInternal(req: HttpRequest, d: MailDeps) {
  const expected = await d.secrets.get(SECRET.internalKey);
  const got = req.headers.get('x-internal-key') ?? '';
  if (!expected || !safeEqual(got, expected)) throw new AppError('forbidden', 403);
}

export async function handleMail(route: string, req: HttpRequest, d: MailDeps): Promise<HttpResponseInit> {
  try {
    switch (route) {
      case 'oauth/start': {
        const url = await startUrl(d.oauth, req.query.get('nonce') ?? '');
        return { status: 302, headers: { location: url, 'cache-control': 'no-store' } };
      }
      case 'oauth/callback': {
        const url = await handleCallback(d.oauth, {
          code: req.query.get('code') ?? undefined,
          state: req.query.get('state') ?? undefined,
          error: req.query.get('error') ?? undefined,
        });
        return { status: 302, headers: { location: url, 'cache-control': 'no-store' } };
      }
      case 'internal/drafts': {
        await requireInternal(req, d);
        const b: any = await req.json();
        if (typeof b?.subject !== 'string' || typeof b?.body !== 'string') throw new AppError('bad_request');
        const r = await d.google.createDraft({
          toName: typeof b.toName === 'string' ? b.toName.slice(0, 200) : undefined,
          toEmail: typeof b.toEmail === 'string' ? b.toEmail.slice(0, 320) : undefined,
          subject: b.subject.slice(0, 500),
          body: b.body.slice(0, 50_000),
          messageId: typeof b.messageId === 'string' ? b.messageId : undefined,
        });
        return json(200, r);
      }
      case 'internal/drafts/find': {
        await requireInternal(req, d);
        const b: any = await req.json();
        if (typeof b?.messageId !== 'string') throw new AppError('bad_request');
        return json(200, { draft: await d.google.findDraft(b.messageId) });
      }
      case 'internal/contacts': {
        await requireInternal(req, d);
        const b: any = await req.json();
        return json(200, { matches: await d.google.searchContacts(String(b?.query ?? '')) });
      }
      case 'internal/health': {
        await requireInternal(req, d);
        return json(200, { google: await d.google.health() });
      }
      case 'internal/forget': {
        // Account deletion: cancel at Google too. Fails loudly if Google didn't confirm,
        // so the api app can tell the owner to remove access by hand.
        await requireInternal(req, d);
        const r = await d.google.disconnect('unset');
        if (!r.revokedAtGoogle) throw new AppError('google_revoke_failed', 503);
        return json(200, { ok: true });
      }
      case 'internal/gmail-off': {
        await requireInternal(req, d);
        const r = await d.google.disconnect(TURNED_OFF);
        await d.store.addAudit({ id: newId(), type: 'gmail_turned_off', detail: { revokedAtGoogle: r.revokedAtGoogle }, at: nowIso() });
        return json(200, { ok: true, revokedAtGoogle: r.revokedAtGoogle });
      }
      default:
        return json(404, { error: 'not_found' });
    }
  } catch (e) {
    return asError(e);
  }
}

const reg = (route: string, method: 'GET' | 'POST', authLevel: 'anonymous') =>
  app.http(route.replace(/\W/g, '_'), { route, methods: [method], authLevel, handler: (req: HttpRequest) => handleMail(route, req, getDeps()) });

// Only the routes below exist. Internal routes also require the internal key.
if (inFunctionsHost()) {
  reg('oauth/start', 'GET', 'anonymous');
  reg('oauth/callback', 'GET', 'anonymous');
  reg('internal/drafts', 'POST', 'anonymous');
  reg('internal/drafts/find', 'POST', 'anonymous');
  reg('internal/contacts', 'POST', 'anonymous');
  reg('internal/health', 'GET', 'anonymous');
  reg('internal/forget', 'POST', 'anonymous');
  reg('internal/gmail-off', 'POST', 'anonymous');
}
