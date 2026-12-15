import { AppError } from '../../shared/util.js';

// The one place that talks to an AI company. Swapping providers means adding
// another class with the same shape and changing the AI_PROVIDER setting.

export type Completion = { text: string; inputTokens: number; outputTokens: number; model: string };

export interface AIProvider {
  readonly name: string;
  complete(req: { model: string; system: string; user: string; maxTokens: number }): Promise<Completion>;
}

export { costUsd, DEFAULT_PRICES, parsePrices, type Price, type Prices } from '../../shared/prices.js';

export class AnthropicProvider implements AIProvider {
  readonly name = 'anthropic';
  constructor(private apiKey: () => Promise<string | null>) {}

  async complete(req: { model: string; system: string; user: string; maxTokens: number }): Promise<Completion> {
    const key = await this.apiKey();
    if (!key) throw new AppError('server_not_configured', 500);
    let res: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: req.model, max_tokens: req.maxTokens, system: req.system, messages: [{ role: 'user', content: req.user }] }),
        signal: AbortSignal.timeout(45_000),
      }).catch(() => null);
      if (res && res.status !== 429 && res.status !== 529 && res.status < 500) break;
      await new Promise(r => setTimeout(r, 800 * (attempt + 1) + Math.random() * 400));
    }
    if (!res) throw new AppError('ai_unavailable', 503, "The AI didn't answer. Your words are saved and will be retried.");
    if (res.status === 401 || res.status === 403) throw new AppError('server_not_configured', 500);
    if (!res.ok) throw new AppError('ai_unavailable', 503, "The AI didn't answer. Your words are saved and will be retried.");
    const data: any = await res.json();
    const text = (data.content ?? []).filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('');
    return { text, inputTokens: Number(data.usage?.input_tokens ?? 0), outputTokens: Number(data.usage?.output_tokens ?? 0), model: req.model };
  }
}
