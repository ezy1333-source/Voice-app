// Dollars per million tokens. The real list comes from the AI_PRICES app setting
// (see config.ts), so prices can change without a code change. These defaults
// match Anthropic's pricing page as checked on 2026-12-15.
// longOver/longIn/longOut: a higher price for prompts over that many input tokens.
export type Price = { in: number; out: number; longOver?: number; longIn?: number; longOut?: number };
export type Prices = Record<string, Price>;

export const DEFAULT_PRICES: Prices = {
  'claude-haiku-5-5': { in: 0.1, out: 0.5, longOver: 100_000, longIn: 0.5, longOut: 2.5 },
  'claude-sonnet-5-5': { in: 2, out: 10 },
};

const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Checks a price list from settings. Returns null if anything in it is wrong. */
export function parsePrices(raw: string | undefined): Prices | null {
  if (!raw) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Prices = {};
  for (const [model, p] of Object.entries(v as Record<string, any>)) {
    if (!/^[a-z0-9.-]{1,80}$/.test(model) || !p || !num(p.in) || !num(p.out)) return null;
    const hasLong = p.longOver !== undefined || p.longIn !== undefined || p.longOut !== undefined;
    if (hasLong && !(num(p.longOver) && num(p.longIn) && num(p.longOut))) return null;
    out[model] = hasLong ? { in: p.in, out: p.out, longOver: p.longOver, longIn: p.longIn, longOut: p.longOut } : { in: p.in, out: p.out };
  }
  return Object.keys(out).length ? out : null;
}

/** A model missing from the list is charged at the highest price in it, so the cap stays safe. */
function highest(prices: Prices): { in: number; out: number } {
  let i = 0, o = 0;
  for (const p of Object.values(prices)) {
    i = Math.max(i, p.in, p.longIn ?? 0);
    o = Math.max(o, p.out, p.longOut ?? 0);
  }
  return { in: i, out: o };
}

export function costUsd(model: string, inputTokens: number, outputTokens: number, prices: Prices = DEFAULT_PRICES) {
  const p = prices[model];
  let rate = p ? { in: p.in, out: p.out } : highest(prices);
  if (p?.longOver !== undefined && inputTokens > p.longOver) rate = { in: p.longIn!, out: p.longOut! };
  return (inputTokens * rate.in + outputTokens * rate.out) / 1_000_000;
}
