import { DefaultAzureCredential } from '@azure/identity';
import { BlobServiceClient } from '@azure/storage-blob';
import type { Store } from '../shared/store.js';

// Weekly export of everything to a private storage container in the owner's
// own Azure account. This sits on top of Cosmos DB's own daily backups, so a
// copy survives even if the database itself is deleted by mistake.

export async function weeklyExport(store: Store, storageUrl: string) {
  const [items, changes, audit] = await Promise.all([store.listItems(), store.listAllChanges(), store.listAudit(5000)]);
  const body = JSON.stringify({ exportedAt: new Date().toISOString(), format: 'voice-inbox-export-1', items, changes, audit });
  const blobs = new BlobServiceClient(storageUrl, new DefaultAzureCredential());
  const c = blobs.getContainerClient('exports');
  const name = `voice-inbox-${new Date().toISOString().slice(0, 10)}.json`;
  await c.getBlockBlobClient(name).upload(body, Buffer.byteLength(body), { blobHTTPHeaders: { blobContentType: 'application/json' } });
  return { name, items: items.length };
}
