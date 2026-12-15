import { describe, expect, it } from 'vitest';
import { SpendGuard } from '../src/api/ai/guard.js';
import type { AIProvider } from '../src/api/ai/provider.js';
import { costUsd } from '../src/api/ai/provider.js';
import { MemoryStore } from '../src/shared/store.js';
import { month } from '../src/shared/util.js';

// The AI cap must hold even when many calls start at the same moment.

const REQ = { model: 'claude-haiku-5-5', system: 'Sort this.', user: 'Call the plumber tomorrow', maxTokens: 3000 };
// A prompt can never bill more input tokens than it has bytes (plus framing), so the fake bills that: the most possible.
const inTokens = (r: typeof REQ) => Buffer.byteLength(r.system) + Buffer.byteLength(r.user) + 100;
const IN = inTokens(REQ);

class SlowAI implements AIProvider {
  readonly name = 'slow';
  calls = 0;
  constructor(private outTokens = 3000, private fail = false) {}
  async complete(req: typeof REQ) {
    this.calls++;
    await new Promise(r => setTimeout(r, 5 + Math.random() * 20));
    if (this.fail) throw new Error('ai down');
    return { text: '{}', inputTokens: inTokens(req), outputTokens: this.outTokens, model: req.model };
  }
}

const guard = (store: MemoryStore, ai: AIProvider, cap: number, daily = 10_000, notes: string[] = []) =>
  new SpendGuard(store, ai, cap, daily, async e => { notes.push(e); });

describe('AI spending cap', () => {
  it('many calls at once never pass the cap, even if every call uses its full allowance', async () => {
    const worst = SpendGuard.worstCaseUsd(REQ);
    const cap = worst * 10.5; // room for 10 worst-case calls
    for (let round = 0; round < 10; round++) {
      const store = new MemoryStore();
      // Make the real cost as high as the provider can bill: the full input estimate and the full output allowance.
      const ai = new SlowAI(REQ.maxTokens);
      const g = guard(store, ai, cap);
      const results = await Promise.allSettled(Array.from({ length: 50 }, () => g.complete(REQ)));
      const spent = (await store.getUsage(month()))!.costUsd;
      expect(spent).toBeLessThanOrEqual(cap);
      expect(results.filter(r => r.status === 'fulfilled').length).toBe(ai.calls);
      expect(ai.calls).toBeGreaterThan(0);
      expect(ai.calls).toBeLessThanOrEqual(10);
    }
  });

  it('Hebrew prompts are reserved by bytes, so the cap still holds', async () => {
    const heb = { ...REQ, user: 'להתקשר לשרברב מחר בבוקר' };
    expect(SpendGuard.worstCaseUsd(heb)).toBeGreaterThanOrEqual(costUsd(heb.model, inTokens(heb), heb.maxTokens));
    const store = new MemoryStore();
    const cap = SpendGuard.worstCaseUsd(heb) * 3.5;
    const ai = new SlowAI(heb.maxTokens);
    await Promise.allSettled(Array.from({ length: 20 }, () => guard(store, ai, cap).complete(heb)));
    expect((await store.getUsage(month()))!.costUsd).toBeLessThanOrEqual(cap);
    expect(ai.calls).toBe(3);
  });

  it('the reservation is replaced by the real cost', async () => {
    const store = new MemoryStore();
    const ai = new SlowAI(100);
    await guard(store, ai, 10).complete(REQ);
    const u = (await store.getUsage(month()))!;
    expect(u.costUsd).toBeCloseTo(costUsd(REQ.model, IN, 100), 12);
    expect(u.calls).toBe(1);
    expect(u.inputTokens).toBe(IN);
  });

  it('a failed call gives its reservation back', async () => {
    const store = new MemoryStore();
    const g = guard(store, new SlowAI(100, true), 10);
    await expect(g.complete(REQ)).rejects.toThrow('ai down');
    const u = (await store.getUsage(month()))!;
    expect(u.costUsd).toBeCloseTo(0, 12);
    expect(u.calls).toBe(0);
    expect((await store.getUsage(`day-${new Date().toISOString().slice(0, 10)}`))!.calls).toBe(0);
  });

  it('refuses before calling the AI when the worst case would pass the cap, and tells the owner once', async () => {
    const store = new MemoryStore();
    const ai = new SlowAI();
    const notes: string[] = [];
    const g = guard(store, ai, SpendGuard.worstCaseUsd(REQ) / 2, 10_000, notes);
    await expect(g.complete(REQ)).rejects.toMatchObject({ code: 'ai_paused' });
    await expect(g.complete(REQ)).rejects.toMatchObject({ code: 'ai_paused' });
    expect(ai.calls).toBe(0);
    expect(notes).toEqual(['spending_paused']);
  });

  it('the daily call limit holds with calls at the same moment', async () => {
    const store = new MemoryStore();
    const ai = new SlowAI(10);
    const g = guard(store, ai, 1000, 5);
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => g.complete(REQ)));
    expect(ai.calls).toBe(5);
    expect(results.filter(r => r.status === 'rejected' && (r.reason as any).code === 'ai_daily_limit')).toHaveLength(15);
    expect((await store.getUsage(month()))!.costUsd).toBeCloseTo(5 * costUsd(REQ.model, IN, 10), 12);
  });
});
