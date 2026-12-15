import type { AuditEvent, Capture, Change, ChangeSet, Device, Item, LinkRecord, PendingChangeSet, Usage } from './types.js';

// Everything the server keeps goes through this interface. Production uses
// Cosmos DB (store-cosmos.ts); tests use the in-memory version below.
export interface Store {
  nextSeq(): Promise<number>;

  getItem(id: string): Promise<Item | null>;
  putItem(item: Item): Promise<void>;
  listItems(): Promise<Item[]>;
  listItemsSince(seq: number, limit: number): Promise<Item[]>;

  getChange(id: string): Promise<Change | null>;
  putChange(change: Change): Promise<void>;
  listChanges(changeSetId: string): Promise<Change[]>;
  listAllChanges(): Promise<Change[]>;

  getChangeSet(id: string): Promise<ChangeSet | null>;
  putChangeSet(cs: ChangeSet): Promise<void>;
  latestChangeSets(n: number): Promise<ChangeSet[]>;

  getPending(id: string): Promise<PendingChangeSet | null>;
  putPending(p: PendingChangeSet): Promise<void>;
  deletePending(id: string): Promise<void>;

  getDevice(id: string): Promise<Device | null>;
  findDeviceByAccessHash(hash: string): Promise<Device | null>;
  findDeviceByRefreshHash(hash: string): Promise<Device | null>;
  /** Saves a new device. Fails if one with that id already exists. */
  createDevice(d: Device): Promise<void>;
  /**
   * Saves a device only if nobody changed it since it was read (d.etag must match).
   * Returns false on a conflict; the caller re-reads and decides again.
   */
  replaceDevice(d: Device): Promise<boolean>;
  listDevices(): Promise<Device[]>;

  /** Creates the capture only if no capture with that id exists. Returns false if it already existed. */
  createCapture(c: Capture): Promise<boolean>;
  getCapture(id: string): Promise<Capture | null>;
  putCapture(c: Capture): Promise<void>;

  getUsage(month: string): Promise<Usage | null>;
  /** Adds to the running totals in one atomic step and returns the new totals. Amounts may be negative. */
  addUsage(month: string, inputTokens: number, outputTokens: number, costUsd: number, calls?: number): Promise<Usage>;
  putUsage(u: Usage): Promise<void>;
  /** Marks the month's "AI paused" notice as sent. Returns true only for the one caller that set it. */
  markPausedNotified(month: string): Promise<boolean>;

  addAudit(e: AuditEvent): Promise<void>;
  listAudit(limit: number): Promise<AuditEvent[]>;

  getLink(id: string): Promise<LinkRecord | null>;
  putLink(l: LinkRecord): Promise<void>;

  /** Creates a lock record only if none exists. Returns true if this caller got the lock. */
  tryLock(id: string, ttlSeconds: number): Promise<boolean>;
  releaseLock(id: string): Promise<void>;

  /** Removes every record (account deletion). */
  deleteEverything(): Promise<void>;
}

const clone = <T>(v: T): T => (v == null ? v : structuredClone(v));

export class MemoryStore implements Store {
  seq = 0;
  items = new Map<string, Item>();
  changes = new Map<string, Change>();
  changeSets = new Map<string, ChangeSet>();
  pending = new Map<string, PendingChangeSet>();
  devices = new Map<string, { d: Device; v: number }>();
  private deviceVersion = 0;
  captures = new Map<string, Capture>();
  usage = new Map<string, Usage>();
  audit: AuditEvent[] = [];
  links = new Map<string, LinkRecord>();
  locks = new Map<string, number>();

  async nextSeq() { return ++this.seq; }

  async getItem(id: string) { return clone(this.items.get(id) ?? null); }
  async putItem(item: Item) { this.items.set(item.id, clone(item)); }
  async listItems() { return [...this.items.values()].map(clone); }
  async listItemsSince(seq: number, limit: number) {
    return [...this.items.values()].filter(i => i.seq > seq).sort((a, b) => a.seq - b.seq).slice(0, limit).map(clone);
  }

  async getChange(id: string) { return clone(this.changes.get(id) ?? null); }
  async putChange(c: Change) { this.changes.set(c.id, clone(c)); }
  async listChanges(csId: string) { return [...this.changes.values()].filter(c => c.changeSetId === csId).map(clone); }
  async listAllChanges() { return [...this.changes.values()].map(clone); }

  async getChangeSet(id: string) { return clone(this.changeSets.get(id) ?? null); }
  async putChangeSet(cs: ChangeSet) { this.changeSets.set(cs.id, clone(cs)); }
  async latestChangeSets(n: number) { return [...this.changeSets.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, n).map(clone); }

  async getPending(id: string) { return clone(this.pending.get(id) ?? null); }
  async putPending(p: PendingChangeSet) { this.pending.set(p.id, clone(p)); }
  async deletePending(id: string) { this.pending.delete(id); }

  private readDevice(e: { d: Device; v: number } | undefined): Device | null {
    return e ? { ...clone(e.d), etag: String(e.v) } : null;
  }
  async getDevice(id: string) { return this.readDevice(this.devices.get(id)); }
  async findDeviceByAccessHash(h: string) { return this.readDevice([...this.devices.values()].find(e => e.d.accessHash === h)); }
  async findDeviceByRefreshHash(h: string) { return this.readDevice([...this.devices.values()].find(e => e.d.refreshHash === h)); }
  async createDevice(d: Device) {
    if (this.devices.has(d.id)) throw Object.assign(new Error('conflict'), { code: 409 });
    const { etag: _e, ...data } = d;
    this.devices.set(d.id, { d: clone(data), v: ++this.deviceVersion });
  }
  async replaceDevice(d: Device) {
    const cur = this.devices.get(d.id);
    if (!cur || d.etag === undefined || String(cur.v) !== d.etag) return false;
    const { etag: _e, ...data } = d;
    this.devices.set(d.id, { d: clone(data), v: ++this.deviceVersion });
    return true;
  }
  async listDevices() { return [...this.devices.values()].map(e => this.readDevice(e)!); }

  async createCapture(c: Capture) {
    if (this.captures.has(c.id)) return false;
    this.captures.set(c.id, clone(c));
    return true;
  }
  async getCapture(id: string) { return clone(this.captures.get(id) ?? null); }
  async putCapture(c: Capture) { this.captures.set(c.id, clone(c)); }

  async getUsage(month: string) { return clone(this.usage.get(month) ?? null); }
  async addUsage(month: string, i: number, o: number, cost: number, calls = 1) {
    const u = this.usage.get(month) ?? { id: month, inputTokens: 0, outputTokens: 0, costUsd: 0, calls: 0 };
    u.inputTokens += i; u.outputTokens += o; u.costUsd += cost; u.calls += calls;
    this.usage.set(month, u);
    return clone(u);
  }
  async putUsage(u: Usage) { this.usage.set(u.id, clone(u)); }
  async markPausedNotified(month: string) {
    const u = this.usage.get(month);
    if (!u || u.pausedNotified) return false;
    u.pausedNotified = true;
    return true;
  }

  async addAudit(e: AuditEvent) { this.audit.push(clone(e)); }
  async listAudit(limit: number) { return this.audit.slice(-limit).reverse().map(clone); }

  async getLink(id: string) { return clone(this.links.get(id) ?? null); }
  async putLink(l: LinkRecord) { this.links.set(l.id, clone(l)); }

  async tryLock(id: string, ttl: number) {
    const now = Date.now();
    const until = this.locks.get(id);
    if (until && until > now) return false;
    this.locks.set(id, now + ttl * 1000);
    return true;
  }
  async releaseLock(id: string) { this.locks.delete(id); }

  async deleteEverything() {
    this.items.clear(); this.changes.clear(); this.changeSets.clear(); this.pending.clear();
    this.devices.clear(); this.captures.clear(); this.usage.clear(); this.audit = []; this.links.clear(); this.locks.clear();
  }
}
