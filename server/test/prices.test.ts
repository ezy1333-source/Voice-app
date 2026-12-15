import { describe, expect, it } from 'vitest';
import { SpendGuard } from '../src/api/ai/guard.js';
import { config } from '../src/shared/config.js';
import { costUsd, DEFAULT_PRICES, parsePrices } from '../src/shared/prices.js';
import { MemoryStore } from '../src/shared/store.js';
import { month } from '../src/shared/util.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('AI model prices from settings', () => {
  it('defaults match Anthropic pricing checked on 2026-12-15', () => {
    expect(costUsd('claude-haiku-5-5', 100_000, 0)).toBeCloseTo(0.01, 10); // $0.10 per million, at the 100k limit
    expect(costUsd('claude-haiku-5-5', 1_000_000, 0)).toBeCloseTo(0.5, 10); // over 100k: $0.50 per million
    expect(costUsd('claude-haiku-5-5', 0, 1_000_000)).toBeCloseTo(0.5, 10);
    expect(costUsd('claude-haiku-5-5', 200_000, 1_000_000)).toBeCloseTo(0.1 + 2.5, 10); // over 100k: long prices
    expect(costUsd('claude-sonnet-5-5', 1_000_000, 1_000_000)).toBeCloseTo(12, 10);
  });

  it('the example deploy config holds the same defaults', () => {
    const ex = JSON.parse(readFileSync(join(process.cwd(), '..', 'deploy.config.example.json'), 'utf8'));
    expect(parsePrices(JSON.stringify(ex.aiPrices))).toEqual(DEFAULT_PRICES);
    expect(ex.aiFastModel).toBe('claude-haiku-5-5');
  });

  it('reads prices from the AI_PRICES setting', () => {
    const before = process.env.AI_PRICES;
    process.env.AI_PRICES = JSON.stringify({ 'claude-haiku-6': { in: 0.2, out: 1 } });
    try {
      const p = config.aiPrices();
      expect(p.fromSettings).toBe(true);
      expect(costUsd('claude-haiku-6', 1_000_000, 1_000_000, p.prices)).toBeCloseTo(1.2, 10);
    } finally {
      if (before === undefined) delete process.env.AI_PRICES; else process.env.AI_PRICES = before;
    }
  });

  it('a broken setting falls back to the built-in prices', () => {
    for (const bad of ['not json', '[]', '{}', '{"m":{"in":"cheap","out":1}}', '{"m":{"in":-1,"out":1}}', '{"m":{"in":1,"out":1,"longOver":5}}', '{"BAD NAME":{"in":1,"out":1}}']) {
      expect(parsePrices(bad)).toBeNull();
    }
    const before = process.env.AI_PRICES;
    process.env.AI_PRICES = 'not json';
    try {
      expect(config.aiPrices()).toEqual({ prices: DEFAULT_PRICES, fromSettings: false });
    } finally {
      if (before === undefined) delete process.env.AI_PRICES; else process.env.AI_PRICES = before;
    }
  });

  it('a model missing from the list is charged at the highest listed price', () => {
    expect(costUsd('claude-unknown', 1_000_000, 1_000_000)).toBeCloseTo(2 + 10, 10);
    const prices = { a: { in: 1, out: 2, longOver: 10, longIn: 7, longOut: 9 } };
    expect(costUsd('b', 1_000_000, 1_000_000, prices)).toBeCloseTo(16, 10);
  });

  it('the spending guard uses the prices it is given', async () => {
    const store = new MemoryStore();
    const prices = { 'm-1': { in: 100, out: 100 } };
    const ai = { name: 'x', complete: async () => ({ text: '', inputTokens: 10, outputTokens: 10, model: 'm-1' }) };
    await new SpendGuard(store, ai, 1000, 100, async () => {}, prices).complete({ model: 'm-1', system: '', user: 'hi', maxTokens: 10 });
    expect((await store.getUsage(month()))!.costUsd).toBeCloseTo((20 * 100) / 1_000_000, 12);
  });
});
