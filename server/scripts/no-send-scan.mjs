// No-send proof, check 1 of 3: fails the build if any code could send,
// delete or modify Gmail messages, asks for a sending permission, or reaches
// Google from anywhere other than the restricted mail service.
// Run: npm run scan:no-send   (also runs in CI on every push)

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const scanDirs = ['server/src', 'app/src'];

const FORBIDDEN = [
  { re: /messages\/send|drafts\/send|messages\.send|drafts\.send/i, why: 'Gmail send endpoint' },
  { re: /\/trash\b|untrash|batchDelete|batchModify|messages\/[^'"`\s]*\/modify|threads\/[^'"`\s]*\/modify/i, why: 'Gmail delete or modify endpoint' },
  { re: /auth\/gmail\.send|auth\/gmail\.modify|auth\/gmail\.insert|auth\/gmail\.settings/i, why: 'Gmail permission that can send or change mail' },
  { re: /['"`]https:\/\/mail\.google\.com\/['"`]/, why: 'full Gmail access permission' },
  { re: /Mail\.Send/, why: 'Microsoft send permission' },
];
// Google may only be called from the restricted mail service folder.
const ONLY_IN_MAIL = [/gmail\.googleapis\.com/, /people\.googleapis\.com/, /oauth2\.googleapis\.com/];

const files = [];
const walk = dir => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx|js|mjs|json)$/.test(name)) files.push(p);
  }
};
for (const d of scanDirs) {
  try { walk(join(root, d)); } catch { /* folder may not exist in a partial checkout */ }
}

const problems = [];
for (const f of files) {
  const rel = relative(root, f).split(sep).join('/');
  const text = readFileSync(f, 'utf8');
  for (const { re, why } of FORBIDDEN) if (re.test(text)) problems.push(`${rel}: ${why}`);
  if (!rel.startsWith('server/src/mail/')) for (const re of ONLY_IN_MAIL) if (re.test(text)) problems.push(`${rel}: Google called outside the mail service`);
}

// The allow-list must hold exactly the reviewed rules.
const guard = readFileSync(join(root, 'server/src/mail/guard.ts'), 'utf8');
const names = [...guard.matchAll(/name: '([a-z_]+)'/g)].map(m => m[1]).sort().join(',');
const expected = ['create_draft', 'find_draft', 'oauth_revoke', 'oauth_token', 'search_contacts', 'search_other_contacts'].sort().join(',');
if (names !== expected) problems.push(`server/src/mail/guard.ts: allow-list changed (${names}). Review it, then update this script.`);

if (problems.length) {
  console.error('NO-SEND SCAN FAILED:\n' + problems.map(p => '  - ' + p).join('\n'));
  process.exit(1);
}
console.log(`No-send scan passed (${files.length} files checked).`);
