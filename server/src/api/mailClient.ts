import { AppError } from '../shared/util.js';

// The api app reaches Gmail only through the restricted mail service, and only
// through these calls. It never holds a Google token.

export type DraftRequest = { toName?: string; toEmail?: string; subject: string; body: string; messageId?: string };
export type DraftRef = { draftId: string; messageId: string };

export interface MailClient {
  createDraft(d: DraftRequest): Promise<DraftRef>;
  /** Read-only: the draft this server created with that Message-ID, or null. */
  findDraft(messageId: string): Promise<DraftRef | null>;
  searchContacts(query: string): Promise<{ name: string; email: string }[]>;
  health(): Promise<'connected' | 'expired' | 'not_connected' | 'turned_off' | 'unreachable'>;
  /** "Turn off Gmail now": cancels the sign-in at Google and removes it here. */
  turnOffGmail(): Promise<{ revokedAtGoogle: boolean }>;
  forget(): Promise<void>;
}

export class HttpMailClient implements MailClient {
  constructor(private baseUrl: string, private key: () => Promise<string | null>) {}

  private async post(path: string, body: unknown) {
    const k = await this.key();
    if (!k) throw new AppError('server_not_configured', 500);
    const res = await fetch(`${this.baseUrl}/api/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-key': k },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new AppError(data?.error ?? 'mail_service_error', res.status >= 500 ? 503 : res.status, data?.message);
    return data;
  }

  createDraft(d: DraftRequest) {
    return this.post('internal/drafts', d);
  }
  async findDraft(messageId: string) {
    return ((await this.post('internal/drafts/find', { messageId })).draft ?? null) as DraftRef | null;
  }
  async searchContacts(query: string) {
    return (await this.post('internal/contacts', { query })).matches ?? [];
  }
  async health() {
    try {
      const k = await this.key();
      const res = await fetch(`${this.baseUrl}/api/internal/health`, { headers: { 'x-internal-key': k ?? '' }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return 'unreachable' as const;
      return ((await res.json()) as any).google;
    } catch {
      return 'unreachable' as const;
    }
  }
  async turnOffGmail() {
    const r = await this.post('internal/gmail-off', {});
    return { revokedAtGoogle: r?.revokedAtGoogle === true };
  }
  async forget() {
    await this.post('internal/forget', {});
  }
}
