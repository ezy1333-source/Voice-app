import { api, ApiError, OfflineError } from './api';
import { addOutbox, getMeta, listOutbox, loadItems, removeOutbox, saveItems, setMeta, updateOutbox } from './db';
import { mergeFromServer } from './merge';
import type { Item, Op, OutboxEntry } from './types';

// The outbox holds everything said or changed on the phone until the server
// confirms it. Each entry carries an id made on the phone, so sending it twice
// (after a dropped connection, for example) never creates anything twice.

export type CaptureOutcome = { message: string; pending?: { id: string; label: string; count: number } };
export type SyncResult = { offline: boolean; outcomes: CaptureOutcome[]; failed: number };

const MAX_ATTEMPTS = 8;

export async function queueCapture(captureId: string, text: string, timeZone: string, lang?: string) {
  const body = lang ? { captureId, text, timeZone, lang } : { captureId, text, timeZone };
  await addOutbox({ id: captureId, kind: 'capture', body, createdAt: new Date().toISOString(), attempts: 0 });
}
export async function queueOp(op: Op) {
  await addOutbox({ id: op.opId, kind: 'op', body: op, createdAt: new Date().toISOString(), attempts: 0 });
}

async function markFailed(e: OutboxEntry, err: unknown) {
  const msg = err instanceof ApiError ? err.userMessage || err.code : 'error';
  await updateOutbox({ ...e, attempts: e.attempts + 1, lastError: msg });
}

/** Sends waiting changes, then recordings, in the order they were made. */
export async function flushOutbox(): Promise<{ outcomes: CaptureOutcome[]; failed: number }> {
  const entries = await listOutbox();
  const outcomes: CaptureOutcome[] = [];
  let failed = 0;

  const ops = entries.filter((e): e is Extract<OutboxEntry, { kind: 'op' }> => e.kind === 'op' && e.attempts < MAX_ATTEMPTS);
  if (ops.length) {
    try {
      const r = await api<{ items: Item[] }>('items/batch', { method: 'POST', body: { ops: ops.map(o => o.body) } });
      await saveItems(r.items.map(i => ({ ...i, pending: false })));
      await removeOutbox(ops.map(o => o.id));
    } catch (e) {
      if (!(e instanceof ApiError) || e.retryable) throw e;
      // One bad change shouldn't block the rest: send them one by one to find it.
      for (const o of ops) {
        try {
          const r = await api<{ items: Item[] }>('items/batch', { method: 'POST', body: { ops: [o.body] } });
          await saveItems(r.items.map(i => ({ ...i, pending: false })));
          await removeOutbox([o.id]);
        } catch (e2) {
          if (!(e2 instanceof ApiError) || e2.retryable) throw e2;
          failed++;
          await markFailed(o, e2);
        }
      }
    }
  }

  for (const c of entries.filter(e => e.kind === 'capture' && e.attempts < MAX_ATTEMPTS)) {
    if (c.kind !== 'capture') continue;
    try {
      const r = await api<{ created: Item[]; updated: Item[]; message: string; pending?: CaptureOutcome['pending'] }>('capture', { method: 'POST', body: c.body });
      await saveItems([...r.created, ...r.updated]);
      await removeOutbox([c.id]);
      outcomes.push({ message: r.message, pending: r.pending });
    } catch (e) {
      if (e instanceof OfflineError) throw e;
      if (e instanceof ApiError) {
        failed++;
        await markFailed(c, e);
        if (e.code === 'ai_paused' || e.code === 'ai_daily_limit') break; // the rest would fail the same way
        continue;
      }
      throw e;
    }
  }
  return { outcomes, failed };
}

/** Brings down everything that changed on the server since the last sync. */
export async function pull() {
  let cursor = Number((await getMeta('cursor')) ?? 0);
  const local = new Map((await loadItems()).map(i => [i.id, i]));
  const waiting = new Set((await listOutbox()).filter(e => e.kind === 'op').map(e => (e as any).body.itemId as string));
  for (let page = 0; page < 20; page++) {
    const r = await api<{ items: Item[]; cursor: number; more: boolean }>(`sync?since=${cursor}`);
    await saveItems(mergeFromServer(local, r.items, waiting));
    cursor = r.cursor;
    await setMeta('cursor', String(cursor));
    if (!r.more) break;
  }
  await setMeta('lastSync', new Date().toISOString());
}

export async function syncAll(): Promise<SyncResult> {
  try {
    const { outcomes, failed } = await flushOutbox();
    await pull();
    return { offline: false, outcomes, failed };
  } catch (e) {
    if (e instanceof OfflineError) return { offline: true, outcomes: [], failed: 0 };
    if (e instanceof ApiError && e.retryable) return { offline: false, outcomes: [], failed: 1 };
    throw e; // revoked or signed out: handled by the caller
  }
}
