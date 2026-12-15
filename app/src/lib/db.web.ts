// WEB PREVIEW ONLY. The real app is Android-only and uses db.ts (encrypted).
// This in-memory stand-in lets the screens be checked in a browser with sample data.
import type { Item, OutboxEntry } from './types';

export class EncryptionUnavailableError extends Error {}
const now = new Date();
const ymd = (d: number) => new Date(now.getTime() + d * 864e5).toISOString().slice(0, 10);
const base = { status: 'open', workspace: 'personal', source: 'voice', createdAt: now.toISOString(), updatedAt: now.toISOString(), version: 1, seq: 1 } as const;
const items = new Map<string, Item>(([
  { ...base, id: 'a1', kind: 'task', text: 'Call the insurance agent', due: ymd(0), remindAt: new Date(now.getTime() + 3 * 3600e3).toISOString(), who: 'agent' },
  { ...base, id: 'a2', kind: 'task', text: 'Review the bill due tomorrow', due: ymd(-1) },
  { ...base, id: 'a3', kind: 'task', text: 'Confirm Thursday appointment', due: ymd(0), workspace: 'family' },
  { ...base, id: 'a4', kind: 'task', text: 'Pay the contractor', review: { reason: "I wasn't sure about the date.", fields: ['due'] } },
  { ...base, id: 'a5', kind: 'task', text: 'Renew the car registration', due: ymd(5) },
  { ...base, id: 'n1', kind: 'note', text: 'Idea: move the savings account to a higher rate', project: 'Money' },
  { ...base, id: 'd1', kind: 'draft', text: 'Lunch Friday', draft: { toName: 'Mike', subject: 'Lunch Friday', body: 'Mike,\n\nAre you free for lunch Friday?\n\nSolomon', candidates: [{ name: 'Mike Brown', email: 'mike.b@example.com' }, { name: 'Mike Green', email: 'mike.g@example.com' }] }, review: { reason: 'Which Mike did you mean?', fields: ['recipient'] } },
] as Item[]).map(i => [i.id, i]));
const outbox = new Map<string, OutboxEntry>();
const meta = new Map<string, string>();

export const getDb = async () => ({}) as any;
export const loadItems = async () => [...items.values()];
export const saveItems = async (list: Item[]) => { for (const i of list) items.set(i.id, i); };
export const getItem = async (id: string) => items.get(id) ?? null;
export const addOutbox = async (e: OutboxEntry) => { outbox.set(e.id, e); };
export const listOutbox = async () => [...outbox.values()];
export const updateOutbox = async (e: OutboxEntry) => { outbox.set(e.id, e); };
export const removeOutbox = async (ids: string[]) => { for (const i of ids) outbox.delete(i); };
export const getMeta = async (k: string) => meta.get(k) ?? null;
export const setMeta = async (k: string, v: string) => { meta.set(k, v); };
export const wipeLocal = async () => { items.clear(); };
export const storageCipher = () => ''; // web preview only: no encryption
