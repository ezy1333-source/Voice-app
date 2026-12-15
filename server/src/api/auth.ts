import type { Store } from '../shared/store.js';
import type { Device } from '../shared/types.js';
import { addSeconds, AppError, hashToken, newId, newToken, nowIso, sha256 } from '../shared/util.js';

// Each phone gets its own pass: an access token (1 hour) and a refresh token
// (30 days, replaced every time it's used). Only keyed hashes are stored.
// Revoking a device makes both stop working at once.

export const ACCESS_SECONDS = 3600;
export const REFRESH_SECONDS = 30 * 24 * 3600;

export type Tokens = { deviceId: string; accessToken: string; refreshToken: string; accessExpires: string };

function issue(device: Device, pepper: string): { device: Device; tokens: Tokens } {
  const accessToken = newToken();
  const refreshToken = newToken();
  const d: Device = {
    ...device,
    accessHash: hashToken(accessToken, pepper),
    accessExpires: addSeconds(ACCESS_SECONDS),
    refreshHash: hashToken(refreshToken, pepper),
    refreshExpires: addSeconds(REFRESH_SECONDS),
    lastSeen: nowIso(),
  };
  return { device: d, tokens: { deviceId: d.id, accessToken, refreshToken, accessExpires: d.accessExpires } };
}

const MAX_TRIES = 5;

/**
 * Saves a change to a device without overwriting anything written at the same moment.
 * If the device changed since it was read, it is read again and `change` runs again,
 * so its checks (for example "is this phone revoked?") always see the latest state.
 * `change` returns the updated device, or throws to refuse.
 */
export async function updateDevice(store: Store, first: Device, change: (d: Device) => Device): Promise<Device> {
  let d: Device | null = first;
  for (let i = 0; i < MAX_TRIES; i++) {
    if (!d) throw new AppError('unauthorized', 401);
    const next = change(d);
    if (await store.replaceDevice(next)) return next;
    d = await store.getDevice(first.id);
  }
  throw new AppError('busy', 503, 'Please try again in a moment.');
}

/** Trades the one-time link code from the Google sign-in for a new device pass. */
export async function linkDevice(store: Store, pepper: string, code: string, deviceName: string, appNonce: string): Promise<Tokens> {
  if (!code) throw new AppError('bad_request');
  const rec = await store.getLink(sha256(code));
  if (!rec || rec.kind !== 'code' || rec.used || rec.expiresAt < nowIso()) throw new AppError('link_expired', 401, 'That sign-in expired. Please try again.');
  // The code must come back to the same app session that started the sign-in.
  if (rec.appNonce !== appNonce) throw new AppError('link_expired', 401, 'That sign-in expired. Please try again.');
  await store.putLink({ ...rec, used: true });
  const base: Device = {
    id: newId(),
    name: deviceName.replace(/[^\p{L}\p{N} '._-]/gu, '').slice(0, 60) || 'Phone',
    accessHash: '',
    accessExpires: '',
    refreshHash: '',
    refreshExpires: '',
    createdAt: nowIso(),
    lastSeen: nowIso(),
    revoked: false,
  };
  const { device, tokens } = issue(base, pepper);
  await store.createDevice(device);
  return tokens;
}

export async function refresh(store: Store, pepper: string, refreshToken: string): Promise<Tokens> {
  const hash = hashToken(refreshToken || '-', pepper);
  const found = await store.findDeviceByRefreshHash(hash);
  if (!found) throw new AppError('unauthorized', 401);
  let tokens: Tokens | undefined;
  await updateDevice(store, found, d => {
    if (d.revoked) throw new AppError('device_revoked', 401);
    if (d.refreshHash !== hash) throw new AppError('unauthorized', 401); // already used by another renewal
    if (d.refreshExpires < nowIso()) throw new AppError('signin_expired', 401, 'Please sign in again.');
    const issued = issue(d, pepper);
    tokens = issued.tokens;
    return issued.device;
  });
  return tokens!;
}

export async function authenticate(store: Store, pepper: string, authHeader: string | null): Promise<Device> {
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) throw new AppError('unauthorized', 401);
  const d = await store.findDeviceByAccessHash(hashToken(token, pepper));
  if (!d) throw new AppError('unauthorized', 401);
  if (d.revoked) throw new AppError('device_revoked', 401);
  if (d.accessExpires < nowIso()) throw new AppError('token_expired', 401);
  // Note when the phone last checked in, at most once a minute.
  if (Date.parse(d.lastSeen) < Date.now() - 60_000) {
    const hash = d.accessHash;
    return updateDevice(store, d, cur => {
      if (cur.revoked) throw new AppError('device_revoked', 401);
      if (cur.accessHash !== hash) throw new AppError('unauthorized', 401);
      return { ...cur, lastSeen: nowIso() };
    });
  }
  return d;
}

export async function revokeDevice(store: Store, id: string) {
  const d = await store.getDevice(id);
  if (!d) throw new AppError('not_found', 404);
  // The token hashes are kept so the phone is told "revoked" (and erases its copy), not just "unauthorized".
  // updateDevice retries on a conflict, so a renewal running at the same moment can never undo this.
  await updateDevice(store, d, cur => ({ ...cur, revoked: true, pushToken: undefined }));
  await store.addAudit({ id: newId(), type: 'device_revoked', detail: { deviceId: id }, at: nowIso() });
}

export async function setPushToken(store: Store, device: Device, token: string) {
  await updateDevice(store, device, cur => {
    if (cur.revoked) throw new AppError('device_revoked', 401);
    return { ...cur, pushToken: token };
  });
}
