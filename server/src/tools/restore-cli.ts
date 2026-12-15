// Restores an export file into a NEW Cosmos DB container. Run from the server
// folder after `npm run build`:
//
//   npm run restore -- path/to/voice-inbox-2027-01-03.json records-restored
//
// It creates the container (with the az CLI), loads the file, and tells you
// the one setting to change so the server uses the restored copy.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { restoreExport } from '../shared/restore.js';
import { CosmosStore } from '../shared/store-cosmos.js';

async function main() {
  const [file, containerName] = process.argv.slice(2);
  if (!file || !containerName || !/^[a-z0-9-]{3,40}$/.test(containerName)) {
    console.error('Usage: npm run restore -- <export.json> <new-container-name, e.g. records-restored>');
    process.exit(1);
  }
  const root = join(__dirname, '..', '..', '..');
  const state = JSON.parse(readFileSync(join(root, 'deploy.outputs.json'), 'utf8'));
  const az = (args: string[]) =>
    execFileSync('az', [...args, '--only-show-errors'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();

  const account = az(['cosmosdb', 'list', '-g', state.resourceGroup, '--query', '[0].name', '-o', 'tsv']);
  const endpoint = az(['cosmosdb', 'show', '-g', state.resourceGroup, '-n', account, '--query', 'documentEndpoint', '-o', 'tsv']);
  console.log(`Creating container ${containerName} in ${account}...`);
  az(['cosmosdb', 'sql', 'container', 'create', '-g', state.resourceGroup, '-a', account, '-d', 'voiceinbox', '-n', containerName,
    '--partition-key-path', '/pk', '--ttl', '-1', '-o', 'none']);

  const data = JSON.parse(readFileSync(file, 'utf8'));
  const r = await restoreExport(new CosmosStore(endpoint, 'voiceinbox', containerName), data);
  console.log(`Restored ${r.items} items, ${r.changes} change records, ${r.audit} audit entries.`);
  console.log(`\nTo switch the server to the restored copy, run:
  az functionapp config appsettings set -g ${state.resourceGroup} -n ${state.apiAppName} --settings COSMOS_CONTAINER=${containerName}
  az functionapp config appsettings set -g ${state.resourceGroup} -n ${state.mailAppName} --settings COSMOS_CONTAINER=${containerName}
Then sign in again on each phone.`);
}

main().catch((e) => {
  console.error('Restore stopped:', e.message);
  process.exit(1);
});
