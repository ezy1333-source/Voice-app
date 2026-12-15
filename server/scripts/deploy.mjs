#!/usr/bin/env node
// Deploys Voice Inbox to YOUR Azure subscription using the Azure CLI (az).
// Works on Windows, Mac and Linux. Run from the server folder:
//
//   npm run deploy              infrastructure + code (safe to run again)
//   npm run deploy -- --code    code only (after a change to server/src)
//   npm run deploy -- --infra   infrastructure only
//
// Needs: Node 22+, Azure CLI signed in (az login), and ../deploy.config.json
// (copy deploy.config.example.json and fill it in).
//
// Secrets: this script never prints or overwrites a secret. Missing ones are
// created as "unset" (or random, for the two the server generates itself).
// Put real values in with:  npm run set-secret -- anthropic-api-key

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

const server = fileURLToPath(new URL('..', import.meta.url));
const root = join(server, '..');
const args = new Set(process.argv.slice(2));
const doInfra = !args.has('--code');
const doCode = !args.has('--infra');

const SECRETS = {
  'anthropic-api-key': 'unset',
  'google-client-secret': 'unset',
  'google-refresh-token': 'unset',
  'device-token-pepper': 'random',
  'internal-call-key': 'random',
};

function step(msg) {
  console.log(`\n== ${msg}`);
}

function az(argv, { quiet = false, allowFail = false } = {}) {
  try {
    const out = execFileSync('az', [...argv, '--only-show-errors'], {
      encoding: 'utf8',
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', quiet ? 'pipe' : 'inherit'],
      maxBuffer: 64 * 1024 * 1024,
    });
    return out.trim();
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`az ${argv.slice(0, 3).join(' ')} failed`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function loadConfig() {
  const p = join(root, 'deploy.config.json');
  if (!existsSync(p)) {
    console.error('Missing deploy.config.json. Copy deploy.config.example.json to deploy.config.json and fill it in.');
    process.exit(1);
  }
  const c = JSON.parse(readFileSync(p, 'utf8'));
  for (const k of ['resourceGroup', 'location', 'ownerEmail', 'alertEmail']) {
    if (!c[k] || String(c[k]).includes('example')) {
      console.error(`deploy.config.json: please fill in "${k}".`);
      process.exit(1);
    }
  }
  return c;
}

async function ensureSecrets(vault) {
  step('Making sure every secret exists (existing values are never changed)');
  const tmp = mkdtempSync(join(tmpdir(), 'vi-'));
  try {
    for (const [name, kind] of Object.entries(SECRETS)) {
      // The role assignment for you on the vault can take a minute to apply.
      let existing = null;
      for (let i = 0; i < 12; i++) {
        existing = az(['keyvault', 'secret', 'list', '--vault-name', vault, '--query', `[?name=='${name}'].name`, '-o', 'tsv'], { quiet: true, allowFail: true });
        if (existing !== null) break;
        console.log('  waiting for Key Vault access to apply...');
        await sleep(15000);
      }
      if (existing === null) throw new Error('Could not reach Key Vault. Wait a few minutes and run again.');
      if (existing === name) {
        console.log(`  ${name}: already set`);
        continue;
      }
      const value = kind === 'random' ? randomBytes(48).toString('base64url') : 'unset';
      const file = join(tmp, 'v');
      writeFileSync(file, value, { mode: 0o600 });
      az(['keyvault', 'secret', 'set', '--vault-name', vault, '-n', name, '--file', file, '--encoding', 'utf-8', '-o', 'none'], { quiet: true });
      rmSync(file);
      console.log(`  ${name}: created (${kind === 'random' ? 'random value' : 'placeholder, set it later'})`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function zipDir(dir, out) {
  const z = new AdmZip();
  z.addLocalFolder(dir);
  z.writeZip(out);
}

function updateAppJson(outputs) {
  const p = join(root, 'app', 'app.json');
  const j = JSON.parse(readFileSync(p, 'utf8'));
  j.expo.extra = { ...j.expo.extra, apiBaseUrl: outputs.apiBaseUrl, mailBaseUrl: outputs.mailBaseUrl };
  writeFileSync(p, JSON.stringify(j, null, 2) + '\n');
  console.log('  app/app.json now points at your server.');
}

async function main() {
  const c = loadConfig();
  step('Checking Azure sign-in');
  if (az(['account', 'show', '-o', 'none'], { quiet: true, allowFail: true }) === null) {
    console.error('Not signed in. Run: az login');
    process.exit(1);
  }
  if (c.subscriptionId) az(['account', 'set', '--subscription', c.subscriptionId]);
  console.log('  subscription:', az(['account', 'show', '--query', 'name', '-o', 'tsv']));

  const statePath = join(root, 'deploy.outputs.json');
  let outputs = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : null;

  if (doInfra) {
    step('Resource group');
    az(['group', 'create', '-n', c.resourceGroup, '-l', c.location, '-o', 'none']);

    const me = az(['ad', 'signed-in-user', 'show', '--query', 'id', '-o', 'tsv']);
    const params = {
      $schema: 'https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#',
      contentVersion: '1.0.0.0',
      parameters: Object.fromEntries(
        Object.entries({
          prefix: c.prefix || 'vi',
          location: c.location,
          ownerEmail: c.ownerEmail,
          ownerName: c.ownerName || 'Solomon',
          googleClientId: c.googleClientId || '',
          deployerObjectId: me,
          alertEmail: c.alertEmail,
          monthlyBudgetUsd: c.monthlyBudgetUsd ?? 25,
          aiMonthlyCapUsd: c.aiMonthlyCapUsd ?? 10,
          ...(c.aiFastModel ? { aiFastModel: c.aiFastModel } : {}),
          ...(c.aiSmartModel ? { aiSmartModel: c.aiSmartModel } : {}),
          ...(c.aiPrices ? { aiPrices: c.aiPrices } : {}),
          dailyCaptureLimit: c.dailyCaptureLimit ?? 300,
          defaultTimeZone: c.defaultTimeZone || 'America/New_York',
        }).map(([k, v]) => [k, { value: v }]),
      ),
    };
    const tmp = mkdtempSync(join(tmpdir(), 'vi-'));
    const paramFile = join(tmp, 'params.json');
    writeFileSync(paramFile, JSON.stringify(params));

    step('Creating or updating Azure resources (first run takes about 5 to 10 minutes)');
    const raw = az(['deployment', 'group', 'create', '-g', c.resourceGroup, '-n', 'voice-inbox-main', '-f', join(root, 'infra', 'main.bicep'), '-p', `@${paramFile}`, '--query', 'properties.outputs', '-o', 'json']);
    rmSync(tmp, { recursive: true, force: true });
    const o = JSON.parse(raw);
    outputs = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.value]));
    writeFileSync(statePath, JSON.stringify({ resourceGroup: c.resourceGroup, ...outputs }, null, 2) + '\n');

    await ensureSecrets(outputs.vaultName);

    step('Giving each app access to only its own secrets');
    az(['deployment', 'group', 'create', '-g', c.resourceGroup, '-n', 'voice-inbox-access', '-f', join(root, 'infra', 'access.bicep'),
      '-p', `vaultName=${outputs.vaultName}`, `apiPrincipalId=${outputs.apiPrincipalId}`, `mailPrincipalId=${outputs.mailPrincipalId}`, '-o', 'none']);
  }

  if (!outputs) {
    console.error('No deploy.outputs.json yet. Run the full deploy first (npm run deploy).');
    process.exit(1);
  }

  if (doCode) {
    step('Checking the code (type check, no-send scan, tests)');
    execFileSync('npm', ['run', 'check'], { cwd: server, stdio: 'inherit', shell: process.platform === 'win32' });
    step('Building');
    execFileSync('node', [join(server, 'scripts', 'build.mjs')], { cwd: server, stdio: 'inherit' });

    const tmp = mkdtempSync(join(tmpdir(), 'vi-'));
    for (const [name, appName] of [['mail', outputs.mailAppName], ['api', outputs.apiAppName]]) {
      step(`Uploading the ${name} app (${appName})`);
      const zip = join(tmp, `${name}.zip`);
      zipDir(join(server, 'dist', name), zip);
      az(['functionapp', 'deployment', 'source', 'config-zip', '-g', outputs.resourceGroup || c.resourceGroup, '-n', appName, '--src', zip, '-o', 'none']);
    }
    rmSync(tmp, { recursive: true, force: true });
  }

  step('Pointing the phone app at the server');
  updateAppJson(outputs);

  console.log(`
Done.

  Phone app talks to : ${outputs.apiBaseUrl}
  Mail service       : ${outputs.mailBaseUrl}
  Google redirect URI: ${outputs.googleRedirectUri}
      (paste this into your Google Cloud OAuth client, under Authorized redirect URIs)

Secrets still to fill in, if you have not yet (run in your own terminal):
  npm run set-secret -- anthropic-api-key
  npm run set-secret -- google-client-secret
`);
}

main().catch((e) => {
  console.error('\nDeploy stopped:', e.message);
  process.exit(1);
});
