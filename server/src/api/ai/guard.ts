import type { Store } from '../../shared/store.js';
import { AppError, day, month, newId, nowIso } from '../../shared/util.js';
import { costUsd, DEFAULT_PRICES, type Prices } from '../../shared/prices.js';
import type { AIProvider, Completion } from './provider.js';

// Every AI call goes through here. It refuses calls once the monthly cap is
// reached, counts the cost of every call, and tells the owner (once) when AI
// work has been paused. Azure and Anthropic budget alerts are a second layer.

export class SpendGuard {
  constructor(
    private store: Store,
    private provider: AIProvider,
    private capUsd: number,
    private dailyCallLimit: number,
    private notify: (event: 'spending_paused') => Promise<void>,
    private prices: Prices = DEFAULT_PRICES,
  ) {}

  async status() {
    const u = await this.store.getUsage(month());
    const spent = u?.costUsd ?? 0;
    return { month: month(), spentUsd: Math.round(spent * 100) / 100, capUsd: this.capUsd, paused: spent >= this.capUsd };
  }

  /**
   * The most a call can cost: every byte of the prompt counted as a token (a token
   * is never smaller than a byte, so real prompts use far fewer, even in Hebrew),
   * plus a little for message framing, plus the full output allowance.
   */
  static worstCaseUsd(req: { model: string; system: string; user: string; maxTokens: number }, prices: Prices = DEFAULT_PRICES) {
    const inputTokens = Buffer.byteLength(req.system, 'utf8') + Buffer.byteLength(req.user, 'utf8') + 100;
    return costUsd(req.model, inputTokens, req.maxTokens, prices);
  }

  async complete(req: { model: string; system: string; user: string; maxTokens: number }): Promise<Completion> {
    const m = month();
    const d = `day-${day()}`;
    const paused = () => new AppError('ai_paused', 429, "This month's AI limit is reached, so sorting is paused. Your words are saved.");

    // 1. Reserve the worst-case cost first. Adding is atomic, so calls running at the
    //    same moment each see the others' reservations and together never pass the cap.
    const reserve = SpendGuard.worstCaseUsd(req, this.prices);
    const reserved = await this.store.addUsage(m, 0, 0, reserve, 0);
    if (reserved.costUsd > this.capUsd) {
      await this.store.addUsage(m, 0, 0, -reserve, 0);
      await this.pausedOnce();
      throw paused();
    }
    // 2. Same for today's call count.
    const today = await this.store.addUsage(d, 0, 0, 0, 1);
    if (today.calls > this.dailyCallLimit) {
      await this.store.addUsage(d, 0, 0, 0, -1);
      await this.store.addUsage(m, 0, 0, -reserve, 0);
      throw new AppError('ai_daily_limit', 429, "Today's AI limit is reached. Your words are saved and will be sorted tomorrow.");
    }

    // 3. Make the call, then replace the reservation with the real cost (0 if it failed).
    let out: Completion;
    try {
      out = await this.provider.complete(req);
    } catch (e) {
      await this.store.addUsage(m, 0, 0, -reserve, 0);
      await this.store.addUsage(d, 0, 0, 0, -1);
      throw e;
    }
    const cost = costUsd(out.model, out.inputTokens, out.outputTokens, this.prices);
    const after = await this.store.addUsage(m, out.inputTokens, out.outputTokens, cost - reserve, 1);
    await this.store.addUsage(d, out.inputTokens, out.outputTokens, cost, 0);
    if (after.costUsd >= this.capUsd) await this.pausedOnce();
    return out;
  }

  /** Tells the owner, once a month, that AI work is paused because of the cap. */
  private async pausedOnce() {
    if (!(await this.store.markPausedNotified(month()))) return;
    await this.store.addAudit({ id: newId(), type: 'spending_paused', detail: { capUsd: this.capUsd }, at: nowIso() });
    await this.notify('spending_paused').catch(() => {});
  }
}
