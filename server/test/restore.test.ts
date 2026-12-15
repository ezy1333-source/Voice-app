import { describe, expect, it } from 'vitest';
import { handleApi } from '../src/api/handlers.js';
import { restoreExport } from '../src/shared/restore.js';
import { MemoryStore } from '../src/shared/store.js';
import { makeDeps, req, signedInDevice } from './helpers.js';

const op = (o: Record<string, unknown>) => ({ opId: `op-${Math.random().toString(36).slice(2, 12)}`, ...o });

describe('backup restore (acceptance test 22)', () => {
  it('an export restores into a fresh database with nothing missing', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    const auth = { token: dev.accessToken };
    const ops = [
      op({ type: 'create', itemId: 'item-0000000a1', fields: { kind: 'task', text: 'Call the agent', workspace: 'personal', due: '2026-12-18' } }),
      op({ type: 'create', itemId: 'item-0000000a2', fields: { kind: 'note', text: 'Gate code is 4412', workspace: 'family' } }),
      op({ type: 'create', itemId: 'item-0000000a3', fields: { kind: 'task', text: 'Renew registration', workspace: 'personal' } }),
    ];
    expect((await handleApi('POST', 'items/batch', req('POST', { ops }, auth), deps)).status).toBe(200);
    expect(await store.listItems()).toHaveLength(3);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'update', itemId: 'item-0000000a3', fields: { status: 'done' } })] }, auth), deps);

    const exp = await handleApi('GET', 'export', req('GET', undefined, auth), deps);
    const file = JSON.parse(JSON.stringify(exp.body)); // as written to disk

    const fresh = new MemoryStore();
    const r = await restoreExport(fresh, file);
    expect(r.items).toBe(3);

    const before = (await store.listItems()).map(({ seq, ...rest }) => rest).sort((a, b) => a.id.localeCompare(b.id));
    const after = (await fresh.listItems()).map(({ seq, ...rest }) => rest).sort((a, b) => a.id.localeCompare(b.id));
    expect(after).toEqual(before);
    expect((await fresh.listAllChanges()).length).toBe((await store.listAllChanges()).length);
    // Restored items carry new sync numbers so phones pull them.
    expect((await fresh.listItemsSince(0, 100)).length).toBe(3);
  });

  it('refuses to restore over existing data', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'item-0000000x1', fields: { kind: 'task', text: 't' } })] }, { token: dev.accessToken }), deps);
    const exp = await handleApi('GET', 'export', req('GET', undefined, { token: dev.accessToken }), deps);
    await expect(restoreExport(store, exp.body)).rejects.toThrow(/target_not_empty/);
  });

  it('rejects a file that is not a Voice Inbox export', async () => {
    await expect(restoreExport(new MemoryStore(), { hello: 1 })).rejects.toThrow();
  });
});
