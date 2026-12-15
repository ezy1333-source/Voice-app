import { Container, CosmosClient, type PatchOperation } from '@azure/cosmos';
import { DefaultAzureCredential } from '@azure/identity';
import type { Store } from './store.js';
import type { AuditEvent, Capture, Change, ChangeSet, Device, Item, LinkRecord, PendingChangeSet, Usage } from './types.js';

// All records live in one Cosmos DB container, partitioned by record type.
// Each document is { id: "<type>:<key>", pk: "<type>", data: {...}, ...index fields }.
// One person's data is small, so this keeps the setup (and the bill) minimal.

type Doc<T> = { id: string; pk: string; data: T; seq?: number; at?: string; csId?: string; accessHash?: string; refreshHash?: string; ttl?: number };

export class CosmosStore implements Store {
  private c: Container;

  constructor(endpoint: string, database: string, container: string) {
    const client = new CosmosClient({ endpoint, aadCredentials: new DefaultAzureCredential() });
    this.c = client.database(database).container(container);
  }

  private async read<T>(pk: string, key: string): Promise<T | null> {
    try {
      const { resource } = await this.c.item(`${pk}:${key}`, pk).read<Doc<T>>();
      return resource ? resource.data : null;
    } catch (e: any) {
      if (e?.code === 404) return null;
      throw e;
    }
  }
  private async write<T>(pk: string, key: string, data: T, extra: Partial<Doc<T>> = {}) {
    await this.c.items.upsert<Doc<T>>({ id: `${pk}:${key}`, pk, data, ...extra });
  }
  private async query<T>(pk: string, where = '', params: { name: string; value: any }[] = [], order = '', top?: number): Promise<T[]> {
    const q = `SELECT ${top ? `TOP ${top}` : ''} * FROM c WHERE c.pk = @pk ${where ? 'AND ' + where : ''} ${order}`;
    const { resources } = await this.c.items
      .query<Doc<T>>({ query: q, parameters: [{ name: '@pk', value: pk }, ...params] }, { partitionKey: pk })
      .fetchAll();
    return resources.map(r => r.data);
  }

  async nextSeq() {
    const ops: PatchOperation[] = [{ op: 'incr', path: '/seq', value: 1 }];
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const { resource } = await this.c.item('meta:counter', 'meta').patch<{ seq: number }>(ops);
        return resource!.seq;
      } catch (e: any) {
        if (e?.code !== 404) throw e;
        try {
          await this.c.items.create({ id: 'meta:counter', pk: 'meta', seq: 1 });
          return 1;
        } catch (e2: any) {
          if (e2?.code !== 409) throw e2; // someone else created it; loop and increment
        }
      }
    }
    throw new Error('seq_unavailable');
  }

  getItem(id: string) { return this.read<Item>('item', id); }
  putItem(item: Item) { return this.write('item', item.id, item, { seq: item.seq }); }
  listItems() { return this.query<Item>('item'); }
  listItemsSince(seq: number, limit: number) {
    return this.query<Item>('item', 'c.seq > @s', [{ name: '@s', value: seq }], 'ORDER BY c.seq ASC', limit);
  }

  getChange(id: string) { return this.read<Change>('change', id); }
  putChange(ch: Change) { return this.write('change', ch.id, ch, { csId: ch.changeSetId, at: ch.at }); }
  listChanges(csId: string) { return this.query<Change>('change', 'c.csId = @cs', [{ name: '@cs', value: csId }], 'ORDER BY c.at ASC'); }
  listAllChanges() { return this.query<Change>('change'); }

  getChangeSet(id: string) { return this.read<ChangeSet>('changeset', id); }
  putChangeSet(cs: ChangeSet) { return this.write('changeset', cs.id, cs, { at: cs.at }); }
  latestChangeSets(n: number) { return this.query<ChangeSet>('changeset', '', [], 'ORDER BY c.at DESC', n); }

  getPending(id: string) { return this.read<PendingChangeSet>('pending', id); }
  putPending(p: PendingChangeSet) { return this.write('pending', p.id, p, { ttl: 3600 }); }
  async deletePending(id: string) {
    try { await this.c.item(`pending:${id}`, 'pending').delete(); } catch (e: any) { if (e?.code !== 404) throw e; }
  }

  // Devices carry Cosmos's _etag so that writes can be conditional (If-Match).
  // This stops a token renewal from overwriting a "revoked" made at the same moment.
  private deviceFromDoc(r: Doc<Device> & { _etag?: string }): Device { return { ...r.data, etag: r._etag }; }
  private deviceDoc(d: Device): Doc<Device> {
    const { etag: _e, ...data } = d;
    return { id: `device:${d.id}`, pk: 'device', data, accessHash: d.accessHash, refreshHash: d.refreshHash };
  }
  private async queryDevices(where = '', params: { name: string; value: any }[] = []): Promise<Device[]> {
    const q = `SELECT * FROM c WHERE c.pk = 'device' ${where ? 'AND ' + where : ''}`;
    const { resources } = await this.c.items
      .query<Doc<Device> & { _etag?: string }>({ query: q, parameters: params }, { partitionKey: 'device' })
      .fetchAll();
    return resources.map(r => this.deviceFromDoc(r));
  }
  async getDevice(id: string) {
    try {
      const { resource } = await this.c.item(`device:${id}`, 'device').read<Doc<Device> & { _etag?: string }>();
      return resource ? this.deviceFromDoc(resource) : null;
    } catch (e: any) {
      if (e?.code === 404) return null;
      throw e;
    }
  }
  async findDeviceByAccessHash(h: string) { return (await this.queryDevices('c.accessHash = @h', [{ name: '@h', value: h }]))[0] ?? null; }
  async findDeviceByRefreshHash(h: string) { return (await this.queryDevices('c.refreshHash = @h', [{ name: '@h', value: h }]))[0] ?? null; }
  async createDevice(d: Device) { await this.c.items.create<Doc<Device>>(this.deviceDoc(d)); }
  async replaceDevice(d: Device) {
    if (!d.etag) return false;
    try {
      await this.c.item(`device:${d.id}`, 'device').replace(this.deviceDoc(d), { accessCondition: { type: 'IfMatch', condition: d.etag } });
      return true;
    } catch (e: any) {
      if (e?.code === 412 || e?.code === 404) return false; // changed (or removed) since it was read
      throw e;
    }
  }
  listDevices() { return this.queryDevices(); }

  async createCapture(cap: Capture) {
    try {
      await this.c.items.create<Doc<Capture>>({ id: `capture:${cap.id}`, pk: 'capture', data: cap });
      return true;
    } catch (e: any) {
      if (e?.code === 409) return false;
      throw e;
    }
  }
  getCapture(id: string) { return this.read<Capture>('capture', id); }
  putCapture(cap: Capture) { return this.write('capture', cap.id, cap); }

  getUsage(month: string) { return this.read<Usage>('usage', month); }
  async addUsage(month: string, i: number, o: number, cost: number, calls = 1) {
    // Patch "incr" is atomic in Cosmos DB, so calls at the same moment never lose each other's amounts.
    const ops: PatchOperation[] = [
      { op: 'incr', path: '/data/inputTokens', value: i },
      { op: 'incr', path: '/data/outputTokens', value: o },
      { op: 'incr', path: '/data/costUsd', value: cost },
      { op: 'incr', path: '/data/calls', value: calls },
    ];
    try {
      const { resource } = await this.c.item(`usage:${month}`, 'usage').patch<Doc<Usage>>(ops);
      return resource!.data;
    } catch (e: any) {
      if (e?.code !== 404) throw e;
      const u: Usage = { id: month, inputTokens: i, outputTokens: o, costUsd: cost, calls };
      try {
        await this.c.items.create<Doc<Usage>>({ id: `usage:${month}`, pk: 'usage', data: u });
        return u;
      } catch (e2: any) {
        if (e2?.code !== 409) throw e2;
        const { resource } = await this.c.item(`usage:${month}`, 'usage').patch<Doc<Usage>>(ops);
        return resource!.data;
      }
    }
  }
  putUsage(u: Usage) { return this.write('usage', u.id, u); }
  async markPausedNotified(month: string) {
    // A conditional patch: only changes the flag (never the totals), and only if it isn't set yet.
    try {
      await this.c.item(`usage:${month}`, 'usage').patch({
        condition: 'FROM c WHERE NOT IS_DEFINED(c.data.pausedNotified) OR c.data.pausedNotified = false',
        operations: [{ op: 'set', path: '/data/pausedNotified', value: true }],
      });
      return true;
    } catch (e: any) {
      if (e?.code === 412 || e?.code === 404) return false;
      throw e;
    }
  }

  addAudit(e: AuditEvent) { return this.write('audit', e.id, e, { at: e.at, ttl: 366 * 24 * 3600 }); }
  listAudit(limit: number) { return this.query<AuditEvent>('audit', '', [], 'ORDER BY c.at DESC', limit); }

  getLink(id: string) { return this.read<LinkRecord>('link', id); }
  putLink(l: LinkRecord) { return this.write('link', l.id, l, { ttl: 900 }); }

  async tryLock(id: string, ttlSeconds: number) {
    try {
      await this.c.items.create({ id: `lock:${id}`, pk: 'lock', data: { id }, ttl: ttlSeconds });
      return true;
    } catch (e: any) {
      if (e?.code === 409) return false;
      throw e;
    }
  }
  async releaseLock(id: string) {
    try { await this.c.item(`lock:${id}`, 'lock').delete(); } catch (e: any) { if (e?.code !== 404) throw e; }
  }

  async deleteEverything() {
    for (const pk of ['item', 'change', 'changeset', 'pending', 'device', 'capture', 'usage', 'link', 'lock', 'meta']) {
      const { resources } = await this.c.items
        .query<{ id: string }>({ query: 'SELECT c.id FROM c WHERE c.pk = @pk', parameters: [{ name: '@pk', value: pk }] }, { partitionKey: pk })
        .fetchAll();
      for (const r of resources) await this.c.item(r.id, pk).delete();
    }
    // The audit trail is kept, so the deletion itself stays on record.
  }
}
