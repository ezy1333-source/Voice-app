import { DEFAULT_PRICES, parsePrices, type Prices } from './prices.js';
// Settings come from the Function app's environment (set by infra/main.bicep).
// Secrets are never in settings: they are read from Key Vault at runtime.

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing_setting:${name}`);
  return v;
}
const opt = (name: string, fallback: string) => process.env[name] || fallback;

/** AI_PRICES (JSON, dollars per million tokens) or, if it is missing or wrong, the built-in defaults. */
function aiPrices(): { prices: Prices; fromSettings: boolean } {
  const parsed = parsePrices(process.env.AI_PRICES);
  return parsed ? { prices: parsed, fromSettings: true } : { prices: DEFAULT_PRICES, fromSettings: false };
}

export const config = {
  cosmosEndpoint: () => need('COSMOS_ENDPOINT'),
  cosmosDatabase: () => opt('COSMOS_DATABASE', 'voiceinbox'),
  cosmosContainer: () => opt('COSMOS_CONTAINER', 'records'),
  keyVaultUrl: () => need('KEY_VAULT_URL'),
  /** The one Google account allowed to use this deployment. */
  ownerEmail: () => need('OWNER_EMAIL').toLowerCase(),
  ownerName: () => opt('OWNER_NAME', 'me'),
  /** Public URL of the mail Function app, e.g. https://vi-mail-abc.azurewebsites.net */
  mailBaseUrl: () => need('MAIL_BASE_URL').replace(/\/$/, ''),
  googleClientId: () => need('GOOGLE_CLIENT_ID'),
  appRedirect: () => opt('APP_REDIRECT', 'voiceinbox://linked'),
  aiProvider: () => opt('AI_PROVIDER', 'anthropic'),
  aiFastModel: () => opt('AI_FAST_MODEL', 'claude-haiku-5-5'),
  aiSmartModel: () => opt('AI_SMART_MODEL', 'claude-sonnet-5-5'),
  aiPrices,
  monthlyCapUsd: () => Number(opt('AI_MONTHLY_CAP_USD', '10')),
  dailyCaptureLimit: () => Number(opt('DAILY_CAPTURE_LIMIT', '300')),
  defaultTimeZone: () => opt('DEFAULT_TIME_ZONE', 'America/New_York'),
};

// Names of the Key Vault secrets. Access is granted per secret (see infra):
// the api app can read only API_SECRETS, the mail app only MAIL_SECRETS.
export const SECRET = {
  anthropicKey: 'anthropic-api-key',
  tokenPepper: 'device-token-pepper',
  internalKey: 'internal-call-key',
  googleClientSecret: 'google-client-secret',
  googleRefreshToken: 'google-refresh-token',
} as const;

export const API_SECRETS = [SECRET.anthropicKey, SECRET.tokenPepper, SECRET.internalKey] as const;
export const MAIL_SECRETS = [SECRET.googleClientSecret, SECRET.googleRefreshToken, SECRET.internalKey] as const;

/** True inside the Azure Functions host (cloud or local), false in unit tests.
 *  Flex Consumption does not expose FUNCTIONS_WORKER_RUNTIME, so check several. */
export const inFunctionsHost = () =>
  !process.env.VITEST &&
  !!(process.env.FUNCTIONS_WORKER_RUNTIME || process.env.WEBSITE_SITE_NAME || process.env.AZURE_FUNCTIONS_ENVIRONMENT);
