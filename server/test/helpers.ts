import { SpendGuard } from '../src/api/ai/guard.js';
import type { AIProvider } from '../src/api/ai/provider.js';
import { linkDevice } from '../src/api/auth.js';
import type { ApiDeps, Req } from '../src/api/handlers.js';
import type { MailClient } from '../src/api/mailClient.js';
import { MemoryStore } from '../src/shared/store.js';
import { addSeconds, sha256 } from '../src/shared/util.js';

export const PEPPER = 'test-pepper-0123456789';

export class FakeAI implements AIProvider {
  readonly name = 'fake';
  calls: { system: string; user: string }[] = [];
  constructor(public answer: (user: string) => string = () => '{"actions":[]}') {}
  async complete(req: { model: string; system: string; user: string; maxTokens: number }) {
    this.calls.push({ system: req.system, user: req.user });
    return { text: this.answer(req.user), inputTokens: 1000, outputTokens: 200, model: req.model };
  }
}

export class FakeMail implements MailClient {
  drafts: any[] = [];
  contacts: { name: string; email: string }[] = [{ name: 'Dana Smith', email: 'dana@example.com' }, { name: 'Mike Brown', email: 'mike.b@example.com' }, { name: 'Mike Green', email: 'mike.g@example.com' }];
  delayMs = 0;
  /** Simulates Gmail creating the draft but the reply never arriving. */
  loseNextReply = false;
  findCalls: string[] = [];
  async createDraft(d: any) {
    if (this.delayMs) await new Promise(r => setTimeout(r, this.delayMs));
    this.drafts.push(d);
    const ref = { draftId: `d${this.drafts.length}`, messageId: `m${this.drafts.length}` };
    if (this.loseNextReply) {
      this.loseNextReply = false;
      throw new Error('connection dropped');
    }
    return ref;
  }
  async findDraft(messageId: string) {
    this.findCalls.push(messageId);
    const i = this.drafts.findIndex(x => x.messageId === messageId);
    return i < 0 ? null : { draftId: `d${i + 1}`, messageId: `m${i + 1}` };
  }
  async searchContacts(q: string) {
    const lc = q.toLowerCase();
    return this.contacts.filter(c => c.name.toLowerCase().includes(lc));
  }
  google: 'connected' | 'turned_off' = 'connected';
  async health() { return this.google; }
  async turnOffGmail() { this.google = 'turned_off'; return { revokedAtGoogle: true }; }
  async forget() {}
}

export class FakeExports {
  blobs = ['voice-inbox-2026-12-06.json', 'voice-inbox-2026-12-13.json'];
  fail = false;
  async deleteAll() {
    if (this.fail) throw new Error('storage down');
    const n = this.blobs.length;
    this.blobs = [];
    return n;
  }
}

export function makeDeps(opts: { ai?: FakeAI; cap?: number } = {}) {
  const store = new MemoryStore();
  const ai = opts.ai ?? new FakeAI();
  const notified: string[] = [];
  const mail = new FakeMail();
  const exports = new FakeExports();
  const deps: ApiDeps = {
    store,
    ai: new SpendGuard(store, ai, opts.cap ?? 50, 300, async e => { notified.push(e); }),
    mail,
    pepper: async () => PEPPER,
    fastModel: 'claude-haiku-5-5',
    ownerName: 'Solomon',
    defaultTz: 'America/New_York',
    exports,
  };
  return { store, ai, mail, deps, notified, exports };
}

/** Creates a signed-in device the way the Google sign-in would. */
export async function signedInDevice(store: MemoryStore, name = 'Test phone') {
  const code = 'link-code-' + Math.random().toString(36).slice(2);
  await store.putLink({ id: sha256(code), kind: 'code', appNonce: 'nonce-for-tests-0001', expiresAt: addSeconds(300), used: false });
  return linkDevice(store, PEPPER, code, name, 'nonce-for-tests-0001');
}

export function req(method: string, body?: unknown, opts: { token?: string; query?: Record<string, string> } = {}): Req {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return {
    method,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    query: { get: (n: string) => opts.query?.[n] ?? null },
    json: async () => body,
  };
}
