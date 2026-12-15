import { z } from 'zod';
import type { Store } from './store.js';
import type { AuditEvent, Change, Item } from './types.js';

// Loads an export file (from the weekly backup, or Settings > Export on the
// phone) into an empty database. Items get fresh sync numbers so every phone
// picks them up on its next sync. Devices and Google sign-in are not in an
// export on purpose: after a restore, each phone signs in again.

const ExportFile = z.object({
  format: z.literal('voice-inbox-export-1'),
  exportedAt: z.string(),
  items: z.array(z.record(z.string(), z.unknown())),
  changes: z.array(z.record(z.string(), z.unknown())).default([]),
  audit: z.array(z.record(z.string(), z.unknown())).default([]),
});

export type RestoreResult = { items: number; changes: number; audit: number };

export async function restoreExport(store: Store, raw: unknown, opts: { allowNonEmpty?: boolean } = {}): Promise<RestoreResult> {
  const file = ExportFile.parse(raw);
  if (!opts.allowNonEmpty && (await store.listItems()).length > 0) {
    throw new Error('target_not_empty: restore into a new, empty container');
  }
  for (const it of file.items as unknown as Item[]) {
    if (typeof it.id !== 'string' || typeof it.kind !== 'string') throw new Error('bad_item_in_export');
    await store.putItem({ ...it, seq: await store.nextSeq() });
  }
  for (const c of file.changes as unknown as Change[]) await store.putChange(c);
  for (const a of file.audit as unknown as AuditEvent[]) await store.addAudit(a);
  await store.addAudit({
    id: `restore-${Date.now()}`,
    type: 'restored',
    detail: { fromExportAt: file.exportedAt, items: file.items.length },
    at: new Date().toISOString(),
  });
  return { items: file.items.length, changes: file.changes.length, audit: file.audit.length };
}
