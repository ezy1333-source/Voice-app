import { DateTime } from 'luxon';
import { z } from 'zod';
import { log } from '../shared/log.js';
import type { Store } from '../shared/store.js';
import type { Item, PendingChangeSet, Review, Workspace } from '../shared/types.js';
import { addSeconds, AppError, newId, nowIso } from '../shared/util.js';
import type { SpendGuard } from './ai/guard.js';
import { buildUserPrompt, parseSortResult, systemPrompt, type Action, type AiRepeat, type OpenTask } from './ai/sorting.js';
import { completeRepeat, firstOnOrAfter, isValidRepeat, type Repeat } from '../shared/recurrence.js';
import { recordChangeSet, writeItem } from './items.js';
import type { MailClient } from './mailClient.js';

// One recording in, sorted items out. The AI only proposes; this code checks
// every proposal, applies the safe ones, sends unclear ones to review, and
// holds changes to 3 or more existing tasks until the owner confirms.

export const BULK_CONFIRM_AT = 3;

export type CaptureDeps = { store: Store; ai: SpendGuard; mail: MailClient; fastModel: string; ownerName: string; defaultTz: string };

export const CaptureBody = z.object({
  captureId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  text: z.string().trim().min(1).max(4000),
  timeZone: z.string().max(64).optional(),
  /** Dictation language the phone used, e.g. en-US or he-IL (Android may say iw-IL). */
  lang: z.string().regex(/^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/).max(20).optional(),
});

export type CaptureResult = {
  captureId: string;
  created: Item[];
  updated: Item[];
  pending?: { id: string; label: string; count: number };
  message: string;
};

function zoneOrDefault(tz: string | undefined, fallback: string) {
  return tz && DateTime.local().setZone(tz).isValid ? tz : fallback;
}

/** "2026-12-16T14:00" in the owner's zone → UTC instant. Daylight saving is handled by the zone rules. */
export function localToUtc(local: string, tz: string): string | null {
  const dt = DateTime.fromISO(local, { zone: tz });
  return dt.isValid ? dt.toUTC().toISO() : null;
}

/**
 * Turns the AI's repeat into a stored rule and makes sure the task's first date
 * (and its reminder, at the same clock time) falls on a day that fits the rule.
 */
export function applyRepeat(it: Item, r: AiRepeat, tz: string, todayLocal: string) {
  const seriesId = it.repeat?.seriesId ?? it.id;
  const rule: Repeat = completeRepeat({ every: r.every, days: r.days, monthDay: r.month_day, month: r.month, tz, seriesId }, it.due ?? todayLocal);
  if (!isValidRepeat(rule)) return;
  it.repeat = rule;
  const first = firstOnOrAfter(rule, it.due ?? todayLocal);
  if (first !== it.due) {
    if (it.remindAt) {
      const local = DateTime.fromISO(it.remindAt).setZone(it.remindTz ?? tz);
      const moved = DateTime.fromISO(`${first}T${local.toFormat('HH:mm')}`, { zone: tz });
      it.remindAt = moved.toUTC().toISO()!;
      it.remindTz = tz;
    }
    it.due = first;
  }
}

const reviewFrom = (unclear: string[] | undefined): Review | undefined => {
  if (!unclear?.length) return undefined;
  const words: Record<string, string> = { due: 'the date', remind_at: 'the time', who: 'who it involves', text: 'which task you meant' };
  return { reason: `I wasn't sure about ${unclear.map(u => words[u] ?? u).join(' and ')}.`, fields: unclear };
};

export async function capture(d: CaptureDeps, deviceId: string, raw: unknown): Promise<CaptureResult> {
  const body = CaptureBody.parse(raw);
  const tz = zoneOrDefault(body.timeZone, d.defaultTz);

  // Idempotent: the same captureId never creates things twice.
  const fresh = await d.store.createCapture({ id: body.captureId, createdItemIds: [], updatedItemIds: [], message: 'processing', at: nowIso() });
  if (!fresh) {
    const c = (await d.store.getCapture(body.captureId))!;
    const stale = c.message === 'processing' && Date.parse(c.at) < Date.now() - 120_000;
    if (c.message === 'processing' && !stale) throw new AppError('in_progress', 409);
    if (c.message !== 'failed' && !stale) return replay(d.store, c);
    // An earlier attempt failed (AI down, limit reached...): process this retry.
  }
  const lock = `capture-${body.captureId}`;
  if (!(await d.store.tryLock(lock, 120))) throw new AppError('in_progress', 409);
  try {
    await d.store.putCapture({ id: body.captureId, createdItemIds: [], updatedItemIds: [], message: 'processing', at: nowIso() });
    return await process(d, deviceId, body.captureId, body.text, tz, body.lang);
  } catch (e) {
    // Mark it failed so the phone's retry of the same capture is processed again.
    await d.store.putCapture({ id: body.captureId, createdItemIds: [], updatedItemIds: [], message: 'failed', at: nowIso() });
    throw e;
  } finally {
    await d.store.releaseLock(lock);
  }
}

async function replay(store: Store, c: { id: string; createdItemIds: string[]; updatedItemIds: string[]; pendingChangeSetId?: string; message: string }): Promise<CaptureResult> {
  const captureId = c.id;
  const load = async (ids: string[]) => (await Promise.all(ids.map(i => store.getItem(i)))).filter(Boolean) as Item[];
  const pending = c.pendingChangeSetId ? await store.getPending(c.pendingChangeSetId) : null;
  return {
    captureId,
    created: await load(c.createdItemIds),
    updated: await load(c.updatedItemIds),
    pending: pending ? { id: pending.id, label: pending.label, count: pending.ops.length } : undefined,
    message: c.message,
  };
}

async function process(d: CaptureDeps, deviceId: string, captureId: string, text: string, tz: string, lang?: string): Promise<CaptureResult> {
  const now = DateTime.now().setZone(tz);
  const all = await d.store.listItems();
  const open = all.filter(i => i.kind === 'task' && i.status === 'open').sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9')).slice(0, 150);
  const openTasks: OpenTask[] = open.map(i => ({
    id: i.id,
    text: i.text.slice(0, 160),
    ...(i.due ? { due: i.due } : {}),
    ...(i.remindAt ? { remind: DateTime.fromISO(i.remindAt).setZone(tz).toFormat("yyyy-MM-dd'T'HH:mm") } : {}),
    ...(i.who ? { who: i.who } : {}),
  }));

  const out = await d.ai.complete({
    model: d.fastModel,
    system: systemPrompt(d.ownerName),
    user: buildUserPrompt({ todayLocal: now.toISODate()!, weekday: now.toFormat('cccc'), timeZone: tz, text, openTasks, lang }),
    maxTokens: 3000,
  });
  const parsed = parseSortResult(out.text);
  const actions: Action[] = parsed?.actions ?? [];
  if (!parsed) log.warn({ event: 'ai_answer_rejected', captureId });

  const openIds = new Set(open.map(o => o.id));
  const created: Item[] = [];
  const updated: Item[] = [];
  const edits: { itemId: string; changes: Partial<Item>; label: string }[] = [];
  const questions: string[] = [];
  const now_ = nowIso();
  const base = (kind: Item['kind'], t: string, ws?: Workspace): Item => ({
    id: newId(), kind, text: t, status: 'open', workspace: ws ?? 'personal', source: 'voice', captureId, createdAt: now_, updatedAt: now_, version: 0, seq: 0,
  });

  for (const a of actions) {
    switch (a.type) {
      case 'create_task': {
        const it = base('task', a.text, a.workspace);
        if (a.due) it.due = a.due;
        if (a.remind_at) {
          const utc = localToUtc(a.remind_at, tz);
          if (utc) { it.remindAt = utc; it.remindTz = tz; it.due ??= a.remind_at.slice(0, 10); }
        }
        if (a.who) it.who = a.who;
        if (a.project) it.project = a.project;
        if (a.repeat) applyRepeat(it, a.repeat, tz, now.toISODate()!);
        const r = reviewFrom(a.unclear);
        if (r) it.review = r;
        created.push(it);
        break;
      }
      case 'create_note': {
        const it = base('note', a.text, a.workspace);
        if (a.project) it.project = a.project;
        created.push(it);
        break;
      }
      case 'create_draft': {
        const it = base('draft', a.subject, a.workspace);
        it.draft = { toName: a.to_name, subject: a.subject, body: a.body };
        await resolveRecipient(d.mail, it);
        created.push(it);
        break;
      }
      case 'update_task': {
        if (!openIds.has(a.id)) break; // the AI named a task that isn't open: ignore it
        const ch: Partial<Item> = {};
        if (a.text) ch.text = a.text;
        if (a.due !== undefined) ch.due = a.due ?? undefined;
        if (a.remind_at !== undefined) {
          const utc = a.remind_at ? localToUtc(a.remind_at, tz) : null;
          ch.remindAt = utc ?? undefined;
          ch.remindTz = utc ? tz : undefined;
        }
        if (a.repeat === null) ch.repeat = undefined;
        else if (a.repeat) {
          const cur = open.find(o => o.id === a.id)!;
          const tmp: Item = { ...cur, ...ch } as Item;
          for (const [k, v] of Object.entries(ch)) if (v === undefined) delete (tmp as any)[k];
          applyRepeat(tmp, a.repeat, tz, now.toISODate()!);
          Object.assign(ch, { repeat: tmp.repeat, due: tmp.due, remindAt: tmp.remindAt, remindTz: tmp.remindTz });
        }
        edits.push({ itemId: a.id, changes: ch, label: 'changed' });
        break;
      }
      case 'complete_task':
        if (openIds.has(a.id)) edits.push({ itemId: a.id, changes: { status: 'done', doneAt: now_ }, label: 'completed' });
        break;
      case 'reopen_task':
        edits.push({ itemId: a.id, changes: { status: 'open', doneAt: undefined }, label: 'reopened' });
        break;
      case 'delete_task':
        if (openIds.has(a.id)) edits.push({ itemId: a.id, changes: { status: 'deleted' }, label: 'deleted' });
        break;
      case 'question':
        questions.push(a.text);
        break;
    }
  }

  // Nothing usable came back: keep the words as a note to review, never lose them.
  if (!created.length && !edits.length && !questions.length) {
    const it = base('note', text.slice(0, 2000));
    it.review = { reason: "I couldn't sort this, so I kept your words as a note.", fields: ['text'] };
    created.push(it);
  }

  const csId = `cap-${captureId}`;
  const saved: Item[] = [];
  for (const it of created) saved.push(await writeItem(d.store, it, null, { changeSetId: csId, actor: 'ai', deviceId, action: 'create' }));

  let pending: PendingChangeSet | undefined;
  if (edits.length >= BULK_CONFIRM_AT) {
    pending = {
      id: newId(),
      label: `Change ${edits.length} tasks`,
      ops: edits.map(e => ({ itemId: e.itemId, changes: e.changes })),
      createdAt: now_,
      expiresAt: addSeconds(3600),
    };
    await d.store.putPending(pending);
  } else {
    for (const e of edits) updated.push(await applyChange(d.store, e.itemId, e.changes, csId, deviceId));
  }
  await recordChangeSet(d.store, csId, describe(saved, updated), [...saved, ...updated].map(i => i.id));

  const parts: string[] = [];
  const count = (k: Item['kind']) => saved.filter(s => s.kind === k).length;
  if (count('task')) parts.push(`${count('task')} task${count('task') > 1 ? 's' : ''}`);
  if (count('note')) parts.push(`${count('note')} note${count('note') > 1 ? 's' : ''}`);
  if (count('draft')) parts.push(`${count('draft')} draft${count('draft') > 1 ? 's' : ''}`);
  let message = parts.length ? `Added ${parts.join(', ')}.` : '';
  if (updated.length) message += ` Changed ${updated.length} task${updated.length > 1 ? 's' : ''}.`;
  if (pending) message += ` ${pending.label}? Please confirm.`;
  if (questions.length) message += ' Answering questions comes in the next update.';
  const toReview = saved.filter(s => s.review).length;
  if (toReview) message += ` ${toReview} need${toReview > 1 ? '' : 's'} a quick look.`;
  message = message.trim() || 'Done.';

  await d.store.putCapture({ id: captureId, createdItemIds: saved.map(s => s.id), updatedItemIds: updated.map(u => u.id), pendingChangeSetId: pending?.id, message, at: nowIso() });
  return { captureId, created: saved, updated, pending: pending ? { id: pending.id, label: pending.label, count: pending.ops.length } : undefined, message };
}

function describe(created: Item[], updated: Item[]) {
  const n = created.length + updated.length;
  return n === 1 ? (created[0] ? `Added "${created[0].text.slice(0, 40)}"` : `Changed "${updated[0].text.slice(0, 40)}"`) : `${n} changes from one recording`;
}

async function applyChange(store: Store, itemId: string, changes: Partial<Item>, csId: string, deviceId?: string) {
  const prev = await store.getItem(itemId);
  if (!prev) throw new AppError('not_found', 404);
  const next: Item = { ...prev, ...changes };
  for (const [k, v] of Object.entries(changes)) if (v === undefined) delete (next as any)[k];
  return writeItem(store, next, prev, { changeSetId: csId, actor: 'ai', deviceId, action: changes.status === 'deleted' ? 'delete' : 'update' });
}

/** Applies a held bulk change once the owner confirms it. */
export async function applyPending(store: Store, pendingId: string, deviceId: string) {
  const p = await store.getPending(pendingId);
  if (!p || p.expiresAt < nowIso()) throw new AppError('not_found', 404, 'That change expired. Please say it again.');
  const csId = `pend-${p.id}`;
  const out: Item[] = [];
  for (const op of p.ops) out.push(await applyChange(store, op.itemId, op.changes, csId, deviceId));
  await recordChangeSet(store, csId, p.label, out.map(o => o.id));
  await store.deletePending(p.id);
  return { items: out, changeSetId: csId };
}

/** Finds the email address for a draft. Exactly one match fills it in; anything else asks the owner. */
export async function resolveRecipient(mail: MailClient, it: Item) {
  const d = it.draft!;
  const literal = d.toName.match(/[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+/);
  if (literal) {
    d.toEmail = literal[0].toLowerCase();
    return;
  }
  try {
    const matches = await mail.searchContacts(d.toName);
    const nameLc = d.toName.toLowerCase();
    const exact = matches.filter(m => m.name.toLowerCase() === nameLc);
    const pick = exact.length === 1 ? exact : matches.length === 1 ? matches : [];
    if (pick.length === 1) d.toEmail = pick[0].email;
    else {
      d.candidates = matches.slice(0, 6);
      it.review = { reason: matches.length ? `Which ${d.toName} did you mean?` : `I couldn't find ${d.toName} in your contacts.`, fields: ['recipient'] };
    }
  } catch (e: any) {
    it.review = { reason: e?.code === 'google_not_connected' ? 'Connect Gmail to look up the address.' : "I couldn't look up the address just now.", fields: ['recipient'] };
  }
}
