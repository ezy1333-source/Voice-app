import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const newId = () => randomBytes(16).toString('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** Tokens are stored only as a keyed hash, so a database copy can't be used to sign in. */
export const hashToken = (token: string, pepper: string) => createHmac('sha256', pepper).update(token).digest('hex');
export const nowIso = () => new Date().toISOString();
export const addSeconds = (s: number) => new Date(Date.now() + s * 1000).toISOString();
export const month = (d = new Date()) => d.toISOString().slice(0, 7);
export const day = (d = new Date()) => d.toISOString().slice(0, 10);

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** An error whose code and HTTP status are safe to show to the app. */
export class AppError extends Error {
  constructor(public code: string, public status = 400, public userMessage?: string) {
    super(code);
  }
}
