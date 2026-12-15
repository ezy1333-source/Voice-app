import { app, type HttpRequest } from '@azure/functions';
import { API_SECRETS, config, inFunctionsHost, SECRET } from '../shared/config.js';
import { KeyVaultSecrets } from '../shared/secrets.js';
import { CosmosStore } from '../shared/store-cosmos.js';
import { AppError } from '../shared/util.js';
import { log } from '../shared/log.js';
import { SpendGuard } from './ai/guard.js';
import { BlobExportCopies, weeklyExport } from './backup.js';
import { AnthropicProvider } from './ai/provider.js';
import { handleApi, type ApiDeps } from './handlers.js';
import { HttpMailClient } from './mailClient.js';
import { notifyOwner } from './push.js';

// The main api Function app. It can read only its own secrets (AI key, token
// pepper, internal key). It has no access to the Google sign-in.

let deps: ApiDeps | null = null;
function getDeps(): ApiDeps {
  if (deps) return deps;
  const store = new CosmosStore(config.cosmosEndpoint(), config.cosmosDatabase(), config.cosmosContainer());
  const secrets = new KeyVaultSecrets(config.keyVaultUrl(), API_SECRETS);
  if (config.aiProvider() !== 'anthropic') throw new Error('unsupported_ai_provider');
  const provider = new AnthropicProvider(() => secrets.get(SECRET.anthropicKey));
  const prices = config.aiPrices();
  if (process.env.AI_PRICES && !prices.fromSettings) log.error({ event: 'ai_prices_invalid_using_defaults' });
  const ai = new SpendGuard(store, provider, config.monthlyCapUsd(), config.dailyCaptureLimit(), e => notifyOwner(store, e), prices.prices);
  deps = {
    store,
    ai,
    mail: new HttpMailClient(config.mailBaseUrl(), () => secrets.get(SECRET.internalKey)),
    pepper: async () => {
      const p = await secrets.get(SECRET.tokenPepper);
      if (!p) throw new AppError('server_not_configured', 500);
      return p;
    },
    fastModel: config.aiFastModel(),
    ownerName: config.ownerName(),
    defaultTz: config.defaultTimeZone(),
    exports: exportCopies(),
  };
  return deps;
}

function exportCopies() {
  const url = process.env.EXPORT_STORAGE_URL;
  // Without a storage account there are no export copies to delete.
  return url ? new BlobExportCopies(url) : { deleteAll: async () => 0 };
}

async function handler(req: HttpRequest) {
  const route = (req.params.route ?? '').replace(/^\/+|\/+$/g, '');
  const r = await handleApi(req.method, route, req, getDeps());
  return { status: r.status, jsonBody: r.body, headers: { 'cache-control': 'no-store' } };
}

if (inFunctionsHost()) {
  app.http('api', { route: 'v1/{*route}', methods: ['GET', 'POST'], authLevel: 'anonymous', handler });
  // Sundays at 08:00 UTC (3 or 4 am Eastern).
  app.timer('weeklyExport', {
    schedule: '0 0 8 * * 0',
    handler: async () => {
      const url = process.env.EXPORT_STORAGE_URL;
      if (!url) return;
      const r = await weeklyExport(getDeps().store, url);
      log.info({ event: 'weekly_export', count: r.items });
    },
  });
}
