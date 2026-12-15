import * as Crypto from 'expo-crypto';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { api, ApiError, OfflineError, RevokedError, SignedOutError } from './api';
import { DEFAULT_TZ, isValidZone } from './dates';
import { getItem, getMeta, listOutbox, loadItems, saveItems, setMeta, updateOutbox } from './db';
import { isLangKey, type LangKey } from './languages';
import { applyFields, nextRepeat } from './merge';
import { nextOccurrence } from './recurrence';
import { rescheduleReminders } from './reminders';
import { queueCapture, queueOp, syncAll, type CaptureOutcome } from './sync';
import type { EditableFields, Item, OutboxEntry } from './types';

export type Notice = { text: string; kind?: 'ok' | 'warn' } | null;
type Pending = { id: string; label: string; count: number } | null;
type UndoInfo = { changeSetId: string; label: string } | null;
export type Settings = { timeZone: string; showReminderText: boolean; speechLang: LangKey };

type Store = {
  items: Item[];
  outbox: OutboxEntry[];
  settings: Settings;
  notice: Notice;
  pendingBulk: Pending;
  undoInfo: UndoInfo;
  offline: boolean;
  syncing: boolean;
  lastSync: string | null;
  setNotice: (n: Notice) => void;
  capture: (text: string, lang?: string) => Promise<void>;
  update: (id: string, fields: EditableFields, label: string) => Promise<void>;
  updateMany: (ids: string[], fields: EditableFields, label: string) => Promise<void>;
  create: (kind: Item['kind'], text: string) => Promise<void>;
  undo: () => Promise<void>;
  saveDraft: (id: string) => Promise<void>;
  confirmPending: () => Promise<void>;
  cancelPending: () => Promise<void>;
  syncNow: () => Promise<void>;
  retryFailed: () => Promise<void>;
  saveSettings: (s: Partial<Settings>) => Promise<void>;
};

const Ctx = createContext<Store | null>(null);
const uuid = () => Crypto.randomUUID().replace(/-/g, '');

export function StoreProvider({ children, onRevoked, onSignedOut }: { children: ReactNode; onRevoked: () => void; onSignedOut: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [outbox, setOutbox] = useState<OutboxEntry[]>([]);
  const [settings, setSettings] = useState<Settings>({ timeZone: DEFAULT_TZ, showReminderText: false, speechLang: 'en' });
  const [notice, setNotice] = useState<Notice>(null);
  const [pendingBulk, setPendingBulk] = useState<Pending>(null);
  const [undoInfo, setUndoInfo] = useState<UndoInfo>(null);
  const [offline, setOffline] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const settingsRef = useRef(settings);
  const busy = useRef(false);

  const reload = useCallback(async () => {
    const [it, ob, ls] = await Promise.all([loadItems(), listOutbox(), getMeta('lastSync')]);
    setItems(it);
    setOutbox(ob);
    setLastSync(ls);
    await rescheduleReminders(it, settingsRef.current.showReminderText).catch(() => {});
  }, []);

  const handleFatal = useCallback((e: unknown) => {
    if (e instanceof RevokedError) onRevoked();
    else if (e instanceof SignedOutError) onSignedOut();
    else setNotice({ text: 'Something went wrong. Your changes are saved on this phone.', kind: 'warn' });
  }, [onRevoked, onSignedOut]);

  const syncNow = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setSyncing(true);
    try {
      const r = await syncAll();
      setOffline(r.offline);
      const last: CaptureOutcome | undefined = r.outcomes.at(-1);
      if (last) setNotice({ text: last.message, kind: 'ok' });
      if (last?.pending) setPendingBulk(last.pending);
      if (r.failed) setNotice({ text: 'Some items could not be processed yet. See the waiting list.', kind: 'warn' });
    } catch (e) {
      handleFatal(e);
    } finally {
      busy.current = false;
      setSyncing(false);
      await reload();
    }
  }, [handleFatal, reload]);

  // Load settings and the offline copy, then sync now, every minute while open, and on return to the app.
  useEffect(() => {
    (async () => {
      const tz = await getMeta('timeZone');
      const lang = await getMeta('speechLang');
      const st: Settings = { timeZone: tz && isValidZone(tz) ? tz : DEFAULT_TZ, showReminderText: (await getMeta('showReminderText')) === '1', speechLang: isLangKey(lang) ? lang : 'en' };
      settingsRef.current = st;
      setSettings(st);
      await reload();
      await syncNow();
    })();
    const t = setInterval(() => { if (AppState.currentState === 'active') void syncNow(); }, 60_000);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') void syncNow(); });
    return () => { clearInterval(t); sub.remove(); };
  }, [reload, syncNow]);

  /** lang: the dictation language code the phone used (e.g. he-IL), if spoken. */
  const capture = useCallback(async (text: string, lang?: string) => {
    await queueCapture(uuid(), text.trim(), settingsRef.current.timeZone, lang);
    setNotice({ text: 'Sorting…' });
    await reload();
    await syncNow();
  }, [reload, syncNow]);

  const writeOps = useCallback(async (ids: string[], fields: EditableFields | ((it: Item) => EditableFields), label: string, type: 'update' | 'delete' = 'update') => {
    const changeSetId = uuid();
    const now = new Date().toISOString();
    const changed: Item[] = [];
    for (const id of ids) {
      const cur = await getItem(id);
      if (!cur) continue;
      const f = typeof fields === 'function' ? fields(cur) : fields;
      await queueOp({ opId: uuid(), changeSetId, type, itemId: id, fields: type === 'delete' ? undefined : f });
      const after: Item = { ...applyFields(cur, type === 'delete' ? { status: 'deleted' } : f, now), pending: true };
      changed.push(after);
      // Finished a repeating task: make the next one now, even offline.
      if (cur.status !== 'done' && after.status === 'done') {
        const at = new Date();
        const id2 = after.repeat ? nextOccurrence(after, at)?.id : undefined;
        const nx = id2 ? nextRepeat(after, await getItem(id2), at) : null;
        if (nx) {
          await queueOp({ opId: uuid(), changeSetId, type: 'create', itemId: nx.item.id, fields: nx.fields });
          changed.push(nx.item);
        }
      }
    }
    await saveItems(changed);
    setUndoInfo({ changeSetId, label });
    await reload();
    void syncNow();
  }, [reload, syncNow]);

  const update = useCallback((id: string, fields: EditableFields, label: string) => writeOps([id], fields, label, fields.status === 'deleted' ? 'delete' : 'update'), [writeOps]);
  const updateMany = useCallback((ids: string[], fields: EditableFields, label: string) => writeOps(ids, fields, label), [writeOps]);

  const create = useCallback(async (kind: Item['kind'], text: string) => {
    const id = uuid();
    const changeSetId = uuid();
    const now = new Date().toISOString();
    await queueOp({ opId: uuid(), changeSetId, type: 'create', itemId: id, fields: { kind, text } });
    await saveItems([{ id, kind, text, status: 'open', workspace: 'personal', source: 'manual', createdAt: now, updatedAt: now, version: 0, seq: 0, pending: true }]);
    setUndoInfo({ changeSetId, label: 'Added' });
    await reload();
    void syncNow();
  }, [reload, syncNow]);

  const undo = useCallback(async () => {
    if (!undoInfo) return;
    try {
      await syncNow(); // the change must reach the server before it can be undone there
      const r = await api<{ restored: Item[]; skipped: string[] }>('undo', { method: 'POST', body: { changeSetId: undoInfo.changeSetId } });
      await saveItems(r.restored);
      setUndoInfo(null);
      setNotice({ text: r.skipped.length ? 'Undone, except items changed again since.' : 'Undone.', kind: 'ok' });
      await reload();
    } catch (e) {
      if (e instanceof OfflineError) setNotice({ text: 'Undo needs a connection. Try again when you are online.', kind: 'warn' });
      else if (e instanceof ApiError) setNotice({ text: e.userMessage ?? "Couldn't undo that.", kind: 'warn' });
      else handleFatal(e);
    }
  }, [undoInfo, syncNow, reload, handleFatal]);

  const saveDraft = useCallback(async (id: string) => {
    try {
      await syncNow();
      const r = await api<{ item: Item; alreadySaved: boolean }>(`drafts/${id}/save`, { method: 'POST', body: {} });
      await saveItems([r.item]);
      setNotice({ text: r.alreadySaved ? 'Already in your Gmail drafts.' : 'Saved in your Gmail drafts. It was not sent.', kind: 'ok' });
      await reload();
    } catch (e) {
      if (e instanceof OfflineError) setNotice({ text: 'Saving to Gmail needs a connection.', kind: 'warn' });
      else if (e instanceof ApiError) setNotice({ text: e.userMessage ?? "Couldn't save the draft.", kind: 'warn' });
      else handleFatal(e);
    }
  }, [syncNow, reload, handleFatal]);

  const confirmPending = useCallback(async () => {
    if (!pendingBulk) return;
    try {
      const r = await api<{ items: Item[]; changeSetId: string }>(`pending/${pendingBulk.id}/apply`, { method: 'POST', body: {} });
      await saveItems(r.items);
      setUndoInfo({ changeSetId: r.changeSetId, label: pendingBulk.label });
      setPendingBulk(null);
      setNotice({ text: `Done: ${pendingBulk.label.toLowerCase()}.`, kind: 'ok' });
      await reload();
    } catch (e) {
      if (e instanceof ApiError) { setPendingBulk(null); setNotice({ text: e.userMessage ?? 'That change expired.', kind: 'warn' }); }
      else if (e instanceof OfflineError) setNotice({ text: 'Confirming needs a connection.', kind: 'warn' });
      else handleFatal(e);
    }
  }, [pendingBulk, reload, handleFatal]);

  const cancelPending = useCallback(async () => {
    if (!pendingBulk) return;
    await api(`pending/${pendingBulk.id}/cancel`, { method: 'POST', body: {} }).catch(() => {});
    setPendingBulk(null);
    setNotice({ text: 'Cancelled. Nothing was changed.' });
  }, [pendingBulk]);

  const retryFailed = useCallback(async () => {
    for (const e of await listOutbox()) await updateOutbox({ ...e, attempts: 0, lastError: undefined });
    await syncNow();
  }, [syncNow]);

  const saveSettings = useCallback(async (s: Partial<Settings>) => {
    const next = { ...settingsRef.current, ...s };
    settingsRef.current = next;
    setSettings(next);
    await setMeta('timeZone', next.timeZone);
    await setMeta('showReminderText', next.showReminderText ? '1' : '0');
    await setMeta('speechLang', next.speechLang);
    await reload();
  }, [reload]);

  const value = useMemo<Store>(() => ({
    items: items.filter(i => i.status !== 'deleted'),
    outbox, settings, notice, pendingBulk, undoInfo, offline, syncing, lastSync,
    setNotice, capture, update, updateMany, create, undo, saveDraft, confirmPending, cancelPending, syncNow, retryFailed, saveSettings,
  }), [items, outbox, settings, notice, pendingBulk, undoInfo, offline, syncing, lastSync, capture, update, updateMany, create, undo, saveDraft, confirmPending, cancelPending, syncNow, retryFailed, saveSettings]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore() {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore outside StoreProvider');
  return s;
}
