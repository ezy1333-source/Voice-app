import { nextOccurrence } from './recurrence';
import type { EditableFields, Item } from './types';

// Pure functions (no phone APIs) so they can be tested on their own.

/** Applies an edit to an item on the phone, the same way the server does. */
export function applyFields(base: Item, f: EditableFields, nowIso: string): Item {
  const out: Item = { ...base };
  if (f.kind !== undefined) out.kind = f.kind;
  if (f.text !== undefined) out.text = f.text;
  if (f.workspace !== undefined) out.workspace = f.workspace;
  if (f.status !== undefined) {
    if (f.status === 'done' && base.status !== 'done') out.doneAt = nowIso;
    if (f.status === 'open') delete out.doneAt;
    out.status = f.status;
  }
  for (const k of ['who', 'project', 'due', 'remindAt', 'remindTz'] as const) {
    if (f[k] === null) delete out[k];
    else if (f[k] !== undefined) out[k] = f[k] as string;
  }
  if (f.review === null) delete out.review;
  if (f.repeat === null) delete out.repeat;
  else if (f.repeat !== undefined) out.repeat = f.repeat;
  if (f.draft) {
    const d = { ...(out.draft ?? { toName: '', subject: '', body: '' }) };
    if (f.draft.toName !== undefined) d.toName = f.draft.toName;
    if (f.draft.subject !== undefined) d.subject = f.draft.subject;
    if (f.draft.body !== undefined) d.body = f.draft.body;
    if (f.draft.toEmail === null) delete d.toEmail;
    else if (f.draft.toEmail !== undefined) {
      d.toEmail = f.draft.toEmail;
      delete d.candidates;
    }
    out.draft = d;
  }
  out.updatedAt = nowIso;
  return out;
}

/**
 * Decides which server copies to keep. An item with an edit still waiting to
 * be sent keeps the phone's version, so a sync never wipes out a change you
 * just made. Otherwise the newer server version wins.
 */
export function mergeFromServer(local: Map<string, Item>, incoming: Item[], waiting: Set<string>): Item[] {
  const keep: Item[] = [];
  for (const s of incoming) {
    if (waiting.has(s.id)) continue;
    const l = local.get(s.id);
    if (!l || l.pending || s.version >= l.version) keep.push({ ...s, pending: false });
  }
  return keep;
}

export type Counts = { dueToday: number; overdue: number; review: number; open: number };

export function counts(items: Item[], today: string): Counts {
  const open = items.filter(i => i.status === 'open');
  const tasks = open.filter(i => i.kind === 'task');
  return {
    dueToday: tasks.filter(i => i.due === today).length,
    overdue: tasks.filter(i => i.due && i.due < today).length,
    review: open.filter(i => i.review).length,
    open: tasks.length,
  };
}

/** Today's priorities: overdue first, then due today, then reminders today. */
export function priorities(items: Item[], today: string, limit = 5): Item[] {
  return items
    .filter(i => i.kind === 'task' && i.status === 'open' && i.due && i.due <= today)
    .sort((a, b) => (a.due! < b.due! ? -1 : a.due! > b.due! ? 1 : (a.remindAt ?? '').localeCompare(b.remindAt ?? '')))
    .slice(0, limit);
}

/** Which reminders to schedule: open tasks with a reminder still ahead, soonest first. */
export function upcomingReminders(items: Item[], nowMs: number, limit = 60): Item[] {
  return items
    .filter(i => i.kind === 'task' && i.status === 'open' && i.remindAt && Date.parse(i.remindAt) > nowMs)
    .sort((a, b) => Date.parse(a.remindAt!) - Date.parse(b.remindAt!))
    .slice(0, limit);
}

/**
 * A repeating task was just marked done: the next task in the series, made the
 * same way the server makes it (same id), so it is never created twice.
 * Returns null when there is nothing to make (no repeat, or it already exists).
 */
export function nextRepeat(done: Item, existing: Item | null | undefined, now: Date): { item: Item; fields: EditableFields } | null {
  if (done.kind !== 'task' || !done.repeat || done.status !== 'done') return null;
  const n = nextOccurrence(done, now);
  if (!n || (existing && existing.status !== 'deleted')) return null;
  const fields: EditableFields = { kind: 'task', text: done.text, workspace: done.workspace, due: n.due, repeat: done.repeat };
  if (done.who) fields.who = done.who;
  if (done.project) fields.project = done.project;
  if (n.remindAt) { fields.remindAt = n.remindAt; fields.remindTz = n.remindTz; }
  const iso = now.toISOString();
  const item: Item = {
    id: n.id, kind: 'task', text: done.text, status: 'open', workspace: done.workspace, source: done.source,
    due: n.due, repeat: done.repeat, createdAt: existing?.createdAt ?? iso, updatedAt: iso,
    version: existing?.version ?? 0, seq: existing?.seq ?? 0, pending: true,
  };
  if (done.who) item.who = done.who;
  if (done.project) item.project = done.project;
  if (n.remindAt) { item.remindAt = n.remindAt; item.remindTz = n.remindTz; }
  return { item, fields };
}
