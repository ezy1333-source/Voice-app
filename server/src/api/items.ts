import { z } from 'zod';
import type { Store } from '../shared/store.js';
import type { Change, Item } from '../shared/types.js';
import { isValidRepeat, nextOccurrence } from '../shared/recurrence.js';
import { AppError, newId, nowIso } from '../shared/util.js';

// Every change to an item goes through writeItem, which stamps a version and a
// sync number and records the before/after copy. That record is the audit
// trail and is what makes Undo possible.

type Ctx = { changeSetId: string; actor: Change['actor']; deviceId?: string; opId?: string; action: Change['action'] };

export async function writeItem(store: Store, next: Item, prev: Item | null, ctx: Ctx): Promise<Item> {
  const item: Item = { ...next, version: (prev?.version ?? 0) + 1, seq: await store.nextSeq(), updatedAt: nowIso() };
  if (item.repeat && item.kind !== 'task') delete item.repeat;
  await store.putItem(item);
  await store.putChange({
    id: ctx.opId ?? newId(),
    changeSetId: ctx.changeSetId,
    itemId: item.id,
    action: ctx.action,
    before: prev,
    after: item,
    actor: ctx.actor,
    deviceId: ctx.deviceId,
    at: nowIso(),
  });
  if (item.repeat && item.status === 'done' && prev?.status !== 'done') await createNextRepeat(store, item, ctx);
  return item;
}

/**
 * A repeating task was just finished: make the next one. The phone makes the same
 * task (same id) when it can, so an existing one is left alone.
 */
async function createNextRepeat(store: Store, done: Item, ctx: Ctx) {
  const n = nextOccurrence(done);
  if (!n) return;
  // Already there (the phone made it). If it was removed by an undo, bring it back.
  const existing = await store.getItem(n.id);
  if (existing && existing.status !== 'deleted') return;
  const now = nowIso();
  const { doneAt: _d, review: _r, captureId: _c, remindAt: _ra, remindTz: _rt, ...rest } = done;
  const next: Item = { ...rest, id: n.id, status: 'open', due: n.due, createdAt: existing?.createdAt ?? now, updatedAt: now, version: existing?.version ?? 0, seq: existing?.seq ?? 0 };
  if (n.remindAt) { next.remindAt = n.remindAt; next.remindTz = n.remindTz; }
  await writeItem(store, next, existing, { changeSetId: ctx.changeSetId, actor: 'server', deviceId: ctx.deviceId, action: existing ? 'update' : 'create' });
}

export async function recordChangeSet(store: Store, id: string, label: string, itemIds: string[]) {
  if (!itemIds.length) return;
  const existing = await store.getChangeSet(id);
  const ids = [...new Set([...(existing?.itemIds ?? []), ...itemIds])];
  await store.putChangeSet({ id, label: existing?.label ?? label, itemIds: ids, at: existing?.at ?? nowIso() });
}

/* ---------- writes from the phone ---------- */

const id = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const iso = z.string().datetime({ offset: true });

// Fields the phone may set. Server-owned fields (version, seq, Gmail ids) are not here.
const Editable = z.object({
  kind: z.enum(['task', 'note', 'draft']).optional(),
  text: z.string().max(2000).optional(),
  status: z.enum(['open', 'done', 'deleted']).optional(),
  workspace: z.enum(['personal', 'family', 'work']).optional(),
  who: z.string().max(80).nullable().optional(),
  project: z.string().max(40).nullable().optional(),
  due: ymd.nullable().optional(),
  remindAt: iso.nullable().optional(),
  remindTz: z.string().max(64).nullable().optional(),
  review: z.null().optional(), // the phone can only clear a review, never set one
  repeat: z.custom<NonNullable<Item['repeat']>>(isValidRepeat, 'bad_repeat').nullable().optional(),
  draft: z
    .object({ toName: z.string().max(120).optional(), toEmail: z.string().email().max(320).nullable().optional(), subject: z.string().max(200).optional(), body: z.string().max(50_000).optional() })
    .optional(),
});

export const ClientOp = z.object({
  opId: id,
  changeSetId: id.optional(),
  type: z.enum(['create', 'update', 'delete']),
  itemId: id,
  fields: Editable.optional(),
});
export type ClientOp = z.infer<typeof ClientOp>;

function applyFields(base: Item, f: z.infer<typeof Editable>): Item {
  const out: Item = { ...base };
  for (const k of ['kind', 'text', 'status', 'workspace'] as const) if (f[k] !== undefined) (out as any)[k] = f[k];
  for (const k of ['who', 'project', 'due', 'remindAt', 'remindTz'] as const) {
    if (f[k] === null) delete (out as any)[k];
    else if (f[k] !== undefined) (out as any)[k] = f[k];
  }
  if (f.review === null) delete out.review;
  if (f.repeat === null) delete out.repeat;
  else if (f.repeat !== undefined) out.repeat = f.repeat;
  if (f.status === 'done' && base.status !== 'done') out.doneAt = nowIso();
  if (f.status === 'open') delete out.doneAt;
  if (f.draft) {
    const d = out.draft ?? { toName: '', subject: '', body: '' };
    out.draft = {
      ...d,
      ...(f.draft.toName !== undefined ? { toName: f.draft.toName } : {}),
      ...(f.draft.subject !== undefined ? { subject: f.draft.subject } : {}),
      ...(f.draft.body !== undefined ? { body: f.draft.body } : {}),
    };
    if (f.draft.toEmail === null) delete out.draft.toEmail;
    else if (f.draft.toEmail !== undefined) {
      out.draft.toEmail = f.draft.toEmail.toLowerCase();
      delete out.draft.candidates;
    }
  }
  return out;
}

/** Applies a batch of changes from a phone. Safe to repeat: an op id that was already applied is skipped. */
export async function applyClientOps(store: Store, deviceId: string, rawOps: unknown): Promise<{ items: Item[]; changeSetIds: string[] }> {
  const ops = z.array(ClientOp).max(200).parse(rawOps);
  const touched = new Map<string, Item>();
  const sets = new Map<string, string[]>();
  for (const op of ops) {
    const csId = op.changeSetId ?? op.opId;
    if (await store.getChange(op.opId)) {
      const cur = await store.getItem(op.itemId);
      if (cur) touched.set(cur.id, cur);
      continue; // already applied
    }
    const prev = await store.getItem(op.itemId);
    let next: Item;
    if (op.type === 'create') {
      if (prev) {
        touched.set(prev.id, prev);
        continue; // same item id sent twice
      }
      const f = op.fields ?? {};
      if (!f.kind || !f.text) throw new AppError('bad_request', 400);
      next = applyFields(
        { id: op.itemId, kind: f.kind, text: '', status: 'open', workspace: 'personal', source: 'manual', createdAt: nowIso(), updatedAt: nowIso(), version: 0, seq: 0 },
        f,
      );
    } else {
      if (!prev) throw new AppError('not_found', 404);
      next = op.type === 'delete' ? { ...prev, status: 'deleted' } : applyFields(prev, op.fields ?? {});
    }
    const saved = await writeItem(store, next, prev, { changeSetId: csId, actor: 'owner', deviceId, opId: op.opId, action: op.type });
    touched.set(saved.id, saved);
    sets.set(csId, [...(sets.get(csId) ?? []), saved.id]);
  }
  for (const [csId, ids] of sets) await recordChangeSet(store, csId, ids.length === 1 ? 'Change' : `Changed ${ids.length} items`, ids);
  return { items: [...touched.values()], changeSetIds: [...sets.keys()] };
}

/* ---------- undo ---------- */

/** Puts every item in a change set back the way it was. Items changed again since are left alone and reported. */
export async function undo(store: Store, changeSetId: string, deviceId?: string) {
  const cs = await store.getChangeSet(changeSetId);
  if (!cs) throw new AppError('not_found', 404);
  if (cs.undone) return { restored: [] as Item[], skipped: [] as string[] };
  const changes = (await store.listChanges(changeSetId)).filter(c => c.action !== 'undo');
  const undoSet = newId();
  const restored: Item[] = [];
  const skipped: string[] = [];
  // Undo the last change to each item, newest first.
  const lastPerItem = new Map<string, Change>();
  for (const c of changes) lastPerItem.set(c.itemId, c);
  const firstPerItem = new Map<string, Change>();
  for (const c of [...changes].reverse()) firstPerItem.set(c.itemId, c);
  for (const [itemId, last] of lastPerItem) {
    const cur = await store.getItem(itemId);
    if (!cur || cur.version !== last.after?.version) {
      skipped.push(itemId);
      continue;
    }
    const before = firstPerItem.get(itemId)!.before;
    const next: Item = before ? { ...before } : { ...cur, status: 'deleted' };
    restored.push(await writeItem(store, next, cur, { changeSetId: undoSet, actor: 'owner', deviceId, action: 'undo' }));
  }
  await store.putChangeSet({ ...cs, undone: true });
  await recordChangeSet(store, undoSet, `Undid: ${cs.label}`, restored.map(r => r.id));
  return { restored, skipped };
}
