import { z } from 'zod';
import { log } from '../shared/log.js';
import type { Store } from '../shared/store.js';
import type { Device, Item } from '../shared/types.js';
import { AppError, newId, nowIso } from '../shared/util.js';
import type { SpendGuard } from './ai/guard.js';
import type { ExportCopies } from './backup.js';
import { authenticate, linkDevice, refresh, revokeDevice, setPushToken } from './auth.js';
import { applyPending, capture, type CaptureDeps } from './capture.js';
import { applyClientOps, recordChangeSet, undo, writeItem } from './items.js';
import type { MailClient } from './mailClient.js';

export type ApiDeps = CaptureDeps & { pepper: () => Promise<string>; ai: SpendGuard; mail: MailClient; store: Store; exports: ExportCopies };

export const GMAIL_OFF_NOT_CONFIRMED =
  'Gmail is turned off in Voice Inbox, but Google could not confirm it. To be sure, remove Voice Inbox at myaccount.google.com > Security > Third-party connections.';

export const GMAIL_NOT_DISCONNECTED =
  'Your data was deleted, but Gmail could not be disconnected. Remove Voice Inbox at myaccount.google.com > Security > Third-party connections.';

export type Req = {
  method: string;
  headers: { get(name: string): string | null };
  query: { get(name: string): string | null };
  json(): Promise<unknown>;
};
export type Res = { status: number; body: unknown };

const ok = (body: unknown, status = 200): Res => ({ status, body });

/** Routes every api call. Everything except sign-in needs a valid device pass. */
export async function handleApi(method: string, route: string, req: Req, d: ApiDeps): Promise<Res> {
  try {
    const pepper = await d.pepper();

    // ---- no device pass needed ----
    if (method === 'POST' && route === 'link/exchange') {
      const b = z.object({ code: z.string().min(10).max(200), nonce: z.string().min(16).max(128), deviceName: z.string().max(100).default('Phone') }).parse(await req.json());
      return ok(await linkDevice(d.store, pepper, b.code, b.deviceName, b.nonce));
    }
    if (method === 'POST' && route === 'token/refresh') {
      const b = z.object({ refreshToken: z.string().min(10).max(200) }).parse(await req.json());
      return ok(await refresh(d.store, pepper, b.refreshToken));
    }

    const device = await authenticate(d.store, pepper, req.headers.get('authorization'));
    return await routeAuthed(method, route, req, d, device);
  } catch (e) {
    if (e instanceof AppError) return ok({ error: e.code, message: e.userMessage }, e.status);
    if (e instanceof z.ZodError) return ok({ error: 'bad_request' }, 400);
    log.error({ event: 'api_unhandled', route: route.replace(/[^a-z/]/g, '').slice(0, 40) });
    return ok({ error: 'server_error', message: 'Something went wrong on the server. Please try again.' }, 500);
  }
}

async function routeAuthed(method: string, route: string, req: Req, d: ApiDeps, device: Device): Promise<Res> {
  const parts = route.split('/');

  if (method === 'GET' && route === 'sync') {
    const since = Math.max(0, Number(req.query.get('since') ?? 0) || 0);
    const items = await d.store.listItemsSince(since, 500);
    return ok({ items, cursor: items.at(-1)?.seq ?? since, more: items.length === 500, serverTime: nowIso() });
  }

  if (method === 'POST' && route === 'items/batch') {
    const b: any = await req.json();
    return ok(await applyClientOps(d.store, device.id, b?.ops));
  }

  if (method === 'POST' && route === 'capture') {
    return ok(await capture(d, device.id, await req.json()));
  }

  if (method === 'POST' && parts[0] === 'pending' && parts[2] === 'apply') {
    return ok(await applyPending(d.store, parts[1], device.id));
  }
  if (method === 'POST' && parts[0] === 'pending' && parts[2] === 'cancel') {
    await d.store.deletePending(parts[1]);
    return ok({ ok: true });
  }

  if (method === 'POST' && route === 'undo') {
    const b = z.object({ changeSetId: z.string().min(8).max(80) }).parse(await req.json());
    return ok(await undo(d.store, b.changeSetId, device.id));
  }

  if (method === 'POST' && parts[0] === 'drafts' && parts[2] === 'save') {
    return ok(await saveDraft(d, parts[1], device.id));
  }

  if (method === 'GET' && route === 'status') {
    const [google, usage, devices, sets] = await Promise.all([d.mail.health(), d.ai.status(), d.store.listDevices(), d.store.latestChangeSets(5)]);
    return ok({
      serverTime: nowIso(),
      google,
      ai: usage,
      devices: devices.map(x => ({ id: x.id, name: x.name, lastSeen: x.lastSeen, revoked: x.revoked, current: x.id === device.id })),
      recentChanges: sets.filter(s => !s.undone).map(s => ({ id: s.id, label: s.label, at: s.at })),
    });
  }

  if (method === 'POST' && route === 'devices/push-token') {
    const b = z.object({ token: z.string().regex(/^ExponentPushToken\[[A-Za-z0-9_-]+\]$/) }).parse(await req.json());
    await setPushToken(d.store, device, b.token);
    return ok({ ok: true });
  }
  if (method === 'POST' && parts[0] === 'devices' && parts[2] === 'revoke') {
    await revokeDevice(d.store, parts[1]);
    return ok({ ok: true });
  }

  if (method === 'POST' && route === 'gmail/off') {
    const r = await d.mail.turnOffGmail();
    return ok(r.revokedAtGoogle ? { ok: true, revokedAtGoogle: true } : { ok: true, revokedAtGoogle: false, message: GMAIL_OFF_NOT_CONFIRMED });
  }

  if (method === 'GET' && route === 'export') {
    const [items, changes, audit] = await Promise.all([d.store.listItems(), d.store.listAllChanges(), d.store.listAudit(5000)]);
    await d.store.addAudit({ id: newId(), type: 'export', detail: { deviceId: device.id }, at: nowIso() });
    return ok({ exportedAt: nowIso(), format: 'voice-inbox-export-1', items, changes, audit });
  }

  if (method === 'POST' && route === 'account/delete') {
    const b = z.object({ confirm: z.literal('DELETE MY DATA') }).parse(await req.json());
    void b;
    // 1. The weekly export copies go first. If that fails, stop before anything else
    //    is deleted, so the phone still has its pass and can simply try again.
    let exportsDeleted: number;
    try {
      exportsDeleted = await d.exports.deleteAll();
    } catch {
      log.error({ event: 'delete_exports_failed' });
      throw new AppError('delete_failed', 503, 'Nothing was deleted yet. Please try again in a minute.');
    }
    // 2. Disconnect Gmail. A failure here is reported, never hidden.
    let gmailDisconnected = true;
    try {
      await d.mail.forget();
    } catch {
      gmailDisconnected = false;
      log.error({ event: 'delete_gmail_disconnect_failed' });
    }
    // 3. Everything in the database (the content-free audit log is kept).
    await d.store.deleteEverything();
    await d.store.addAudit({ id: newId(), type: 'account_deleted', detail: { exportsDeleted, gmailDisconnected }, at: nowIso() });
    return ok(gmailDisconnected ? { ok: true, gmailDisconnected } : { ok: true, gmailDisconnected, message: GMAIL_NOT_DISCONNECTED });
  }

  throw new AppError('not_found', 404);
}

/** Saves a draft in Gmail. Safe to tap twice: a second call returns the draft already made. */
export async function saveDraft(d: ApiDeps, itemId: string, deviceId: string) {
  const item = await d.store.getItem(itemId);
  if (!item || item.kind !== 'draft' || !item.draft) throw new AppError('not_found', 404);
  if (item.draft.gmailDraftId) return { item, alreadySaved: true };
  if (!item.draft.toEmail) throw new AppError('needs_recipient', 400, 'Pick who this goes to first.');
  const lock = `draft-${itemId}`;
  if (!(await d.store.tryLock(lock, 90))) throw new AppError('in_progress', 409, 'Already saving this draft.');
  try {
    let again = await d.store.getItem(itemId); // re-read inside the lock
    if (!again?.draft) throw new AppError('not_found', 404);
    if (again.draft.gmailDraftId) return { item: again, alreadySaved: true };
    // An earlier try may have created the draft in Gmail and then lost the reply.
    // Look for it by the Message-ID that try used before creating another one.
    let r = again.draft.creatingMessageId ? await d.mail.findDraft(again.draft.creatingMessageId) : null;
    const recovered = !!r;
    if (!r) {
      let messageId = again.draft.creatingMessageId;
      if (!messageId) {
        // Record the Message-ID before calling Gmail, so a retry knows what to look for.
        messageId = `<${newId()}@voice-inbox.invalid>`;
        await d.store.putItem({ ...again, draft: { ...again.draft, creatingMessageId: messageId } });
        again = (await d.store.getItem(itemId))!;
      }
      const dr = again.draft!;
      r = await d.mail.createDraft({ toName: dr.toName, toEmail: dr.toEmail, subject: dr.subject, body: dr.body, messageId });
    }
    const { creatingMessageId: _c, ...draftRest } = again.draft!;
    const next: Item = { ...again, draft: { ...draftRest, gmailDraftId: r.draftId, gmailMessageId: r.messageId } };
    const csId = `draft-${itemId}`;
    const saved = await writeItem(d.store, next, again, { changeSetId: csId, actor: 'server', deviceId, action: 'update' });
    await recordChangeSet(d.store, csId, 'Saved a Gmail draft', [itemId]);
    await d.store.addAudit({ id: newId(), type: 'draft_created', detail: recovered ? { itemId, recovered } : { itemId }, at: nowIso() });
    return { item: saved, alreadySaved: recovered };
  } finally {
    await d.store.releaseLock(lock);
  }
}
