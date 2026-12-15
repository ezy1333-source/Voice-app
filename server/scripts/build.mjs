// Builds the two Function apps into dist/api and dist/mail, each a single
// bundled file plus host.json, ready to zip and deploy.
import { build } from 'esbuild';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));
const host = {
  version: '2.0',
  logging: { logLevel: { default: 'Warning', Function: 'Information' }, applicationInsights: { samplingSettings: { isEnabled: true } } },
  extensions: { http: { routePrefix: 'api' } },
};

rmSync(`${here}dist`, { recursive: true, force: true });
for (const name of ['api', 'mail']) {
  const out = `${here}dist/${name}`;
  mkdirSync(out, { recursive: true });
  await build({
    entryPoints: [`${here}src/${name}/index.ts`],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outfile: `${out}/index.js`,
    sourcemap: false,
    legalComments: 'none',
    external: ['@azure/functions-core'], // provided by the Functions host
  });
  writeFileSync(`${out}/host.json`, JSON.stringify(host, null, 2));
  writeFileSync(`${out}/package.json`, JSON.stringify({ name: `voice-inbox-${name}`, version: '1.0.0', main: 'index.js' }, null, 2));
  console.log(`built dist/${name}`);
}

// Owner tools that run on your own computer (not deployed).
await build({
  entryPoints: [`${here}src/tools/restore-cli.ts`],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: `${here}dist/tools/restore.js`,
  legalComments: 'none',
});
console.log('built dist/tools');
