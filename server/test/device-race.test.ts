import { describe, expect, it } from 'vitest';
import { authenticate, refresh, revokeDevice, setPushToken } from '../src/api/auth.js';
import { MemoryStore } from '../src/shared/store.js';
import type { Device } from '../src/shared/types.js';
import { PEPPER, signedInDevice } from './helpers.js';

// "Cut off" must always win, even when the phone renews its pass at the same moment.
// These tests force the worst timing: one side reads the device, the other side
// finishes its whole write, and only then does the first side try to save.

class RacingStore extends MemoryStore {
  /** Runs once, right after the next device read, before the reader can save. */
  afterNextRead?: () => Promise<void>;
  private async hook(d: Device | null) {
    const h = this.afterNextRead;
    this.afterNextRead = undefined;
    if (h) await h();
    return d;
  }
  override async getDevice(id: string) { return this.hook(await super.getDevice(id)); }
  override async findDeviceByRefreshHash(h: string) { return this.hook(await super.findDeviceByRefreshHash(h)); }
  override async findDeviceByAccessHash(h: string) { return this.hook(await super.findDeviceByAccessHash(h)); }
}

describe('lost phone race', () => {
  it('revoke lands between a renewal reading and saving: renewal is refused, device stays revoked', async () => {
    const store = new RacingStore();
    const t = await signedInDevice(store);
    store.afterNextRead = () => revokeDevice(store, t.deviceId);
    await expect(refresh(store, PEPPER, t.refreshToken)).rejects.toMatchObject({ code: 'device_revoked' });
    expect((await store.getDevice(t.deviceId))!.revoked).toBe(true);
  });

  it('renewal lands between a revoke reading and saving: revoke still wins, new tokens are dead', async () => {
    const store = new RacingStore();
    const t = await signedInDevice(store);
    let renewed: Awaited<ReturnType<typeof refresh>> | undefined;
    store.afterNextRead = async () => { renewed = await refresh(store, PEPPER, t.refreshToken); };
    await revokeDevice(store, t.deviceId);
    expect(renewed).toBeDefined();
    expect((await store.getDevice(t.deviceId))!.revoked).toBe(true);
    await expect(refresh(store, PEPPER, renewed!.refreshToken)).rejects.toMatchObject({ code: 'device_revoked' });
    await expect(authenticate(store, PEPPER, `Bearer ${renewed!.accessToken}`)).rejects.toMatchObject({ code: 'device_revoked' });
  });

  it('a "last seen" update cannot undo a revoke', async () => {
    const store = new RacingStore();
    const t = await signedInDevice(store);
    // Make the last check-in old, so authenticate wants to write lastSeen.
    const e = store.devices.get(t.deviceId)!;
    e.d.lastSeen = new Date(Date.now() - 3600_000).toISOString();
    store.afterNextRead = () => revokeDevice(store, t.deviceId);
    await expect(authenticate(store, PEPPER, `Bearer ${t.accessToken}`)).rejects.toMatchObject({ code: 'device_revoked' });
    expect((await store.getDevice(t.deviceId))!.revoked).toBe(true);
  });

  it('saving a push token cannot undo a revoke', async () => {
    const store = new RacingStore();
    const t = await signedInDevice(store);
    const device = (await store.getDevice(t.deviceId))!;
    await revokeDevice(store, t.deviceId); // happens after the handler read the device
    await expect(setPushToken(store, device, 'ExponentPushToken[abc]')).rejects.toMatchObject({ code: 'device_revoked' });
    const after = (await store.getDevice(t.deviceId))!;
    expect(after.revoked).toBe(true);
    expect(after.pushToken).toBeUndefined();
  });

  it('two renewals with the same refresh token: only one gets new tokens', async () => {
    const store = new RacingStore();
    const t = await signedInDevice(store);
    let first: Awaited<ReturnType<typeof refresh>> | undefined;
    store.afterNextRead = async () => { first = await refresh(store, PEPPER, t.refreshToken); };
    await expect(refresh(store, PEPPER, t.refreshToken)).rejects.toMatchObject({ code: 'unauthorized' });
    expect(first).toBeDefined();
  });

  it('many renewals and a revoke all at once: device always ends revoked', async () => {
    for (let round = 0; round < 20; round++) {
      const store = new MemoryStore();
      const t = await signedInDevice(store);
      const jobs = [
        ...Array.from({ length: 5 }, () => refresh(store, PEPPER, t.refreshToken).catch(() => null)),
        revokeDevice(store, t.deviceId),
      ];
      const results = await Promise.all(jobs);
      expect((await store.getDevice(t.deviceId))!.revoked).toBe(true);
      for (const r of results) {
        if (r && typeof r === 'object' && 'refreshToken' in r) {
          await expect(refresh(store, PEPPER, r.refreshToken)).rejects.toMatchObject({ code: 'device_revoked' });
        }
      }
    }
  });

  it('the stored device never contains the version stamp', async () => {
    const store = new MemoryStore();
    const t = await signedInDevice(store);
    expect('etag' in store.devices.get(t.deviceId)!.d).toBe(false);
  });
});
