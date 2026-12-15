import type { Store } from '../../shared/store.js';
import { AppError, day, month, newId, nowIso } from '../../shared/util.js';
import { costUsd, type AIProvider, type Completion } from './provider.js';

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
  ) {}

  async status() {
    const u = await this.store.getUsage(month());
    const spent = u?.costUsd ?? 0;
    return { month: month(), spentUsd: Math.round(spent * 100) / 100, capUsd: this.capUsd, paused: spent >= this.capUsd };
  }

  async complete(req: { model: string; system: string; user: string; maxTokens: number }): Promise<Completion> {
    const m = month();
    const u = await this.store.getUsage(m);
    if ((u?.costUsd ?? 0) >= this.capUsd) throw new AppError('ai_paused', 429, "This month's AI limit is reached, so sorting is paused. Your words are saved.");
    const today = await this.store.getUsage(`day-${day()}`);
    if ((today?.calls ?? 0) >= this.dailyCallLimit) throw new AppError('ai_daily_limit', 429, "Today's AI limit is reached. Your words are saved and will be sorted tomorrow.");

    const out = await this.provider.complete(req);
    const cost = costUsd(out.model, out.inputTokens, out.outputTokens);
    const after = await this.store.addUsage(m, out.inputTokens, out.outputTokens, cost);
    await this.store.addUsage(`day-${day()}`, out.inputTokens, out.outputTokens, cost);
    if (after.costUsd >= this.capUsd && !after.pausedNotified) {
      await this.store.putUsage({ ...after, pausedNotified: true });
      await this.store.addAudit({ id: newId(), type: 'spending_paused', detail: { capUsd: this.capUsd }, at: nowIso() });
      await this.notify('spending_paused').catch(() => {});
    }
    return out;
  }
}
