// WEB PREVIEW ONLY: a pretend session so the screens render in a browser.
export type Session = { deviceId: string; accessToken: string; refreshToken: string; accessExpires: string };
const s: Session = { deviceId: 'preview', accessToken: 'x', refreshToken: 'x', accessExpires: '2999-01-01T00:00:00Z' };
export const getSession = async () => s;
export const setSession = async (_: Session | null) => {};
export const markServerContact = async () => {};
export const offlineLimitPassed = async () => false;
export const clearSession = async () => {};
