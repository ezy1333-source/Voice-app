#!/usr/bin/env node
// Puts one secret into your Key Vault without it ever showing on screen,
// in your shell history, or in any chat. Run it in your own terminal:
//
//   npm run set-secret -- anthropic-api-key
//   npm run set-secret -- google-client-secret
//   npm run set-secret -- internal-call-key --generate     (new random value)
//   npm run set-secret -- device-token-pepper --generate   (signs out every phone)
//
// google-refresh-token is not on this list: it is saved by the server when
// you sign in with Google, and nobody needs to handle it by hand.

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const TYPED = ['anthropic-api-key', 'google-client-secret'];
const GENERATED = ['internal-call-key', 'device-token-pepper'];

const [name, flag] = process.argv.slice(2);
if (![...TYPED, ...GENERATED].includes(name)) {
  console.error(`Usage: npm run set-secret -- <${[...TYPED, ...GENERATED].join(' | ')}> [--generate]`);
  process.exit(1);
}
const statePath = join(root, 'deploy.outputs.json');
if (!existsSync(statePath)) {
  console.error('Run npm run deploy first, so the Key Vault exists.');
  process.exit(1);
}
const { vaultName } = JSON.parse(readFileSync(statePath, 'utf8'));

function askHidden(question) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      let data = '';
      process.stdin.on('data', (d) => (data += d));
      process.stdin.on('end', () => resolve(data.trim()));
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(question);
    rl._writeToOutput = () => {}; // hide what is typed or pasted
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

let value;
if (GENERATED.includes(name)) {
  if (flag !== '--generate') {
    console.error(`${name} is generated, not typed. Add --generate to replace it with a new random value.`);
    process.exit(1);
  }
  if (name === 'device-token-pepper') console.log('Note: this signs out every phone. Each one will need to sign in again.');
  value = randomBytes(48).toString('base64url');
} else {
  value = await askHidden(`Paste the value for ${name} (it will not show), then press Enter: `);
  if (!value || value.length < 8) {
    console.error('Nothing saved: the value looks empty or too short.');
    process.exit(1);
  }
  if (name === 'anthropic-api-key' && !value.startsWith('sk-ant-')) {
    console.error('Nothing saved: an Anthropic API key starts with sk-ant-');
    process.exit(1);
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'vi-'));
const file = join(tmp, 'v');
try {
  writeFileSync(file, value, { mode: 0o600 });
  execFileSync('az', ['keyvault', 'secret', 'set', '--vault-name', vaultName, '-n', name, '--file', file, '--encoding', 'utf-8', '-o', 'none', '--only-show-errors'], {
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: process.platform === 'win32',
  });
  console.log(`Saved ${name}. The server picks it up within 5 minutes.`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
