// Dictation languages: English and Hebrew. Speech is always turned into text
// on the phone (offline); there is no outside transcription service.
// Yiddish on its own is not supported by Android speech recognition; Yiddish
// words inside English or Hebrew are handled by the AI instructions.
// Pure functions (no phone APIs) so they can be tested on their own.

export type LangKey = 'en' | 'he';

export const LANGS: Record<LangKey, { label: string; short: string; prefer: string[] }> = {
  en: { label: 'English', short: 'English', prefer: ['en-US', 'en-GB'] },
  // Android often still names Hebrew "iw" (its old code).
  he: { label: 'Hebrew (עברית)', short: 'עברית', prefer: ['he-IL', 'iw-IL'] },
};

export const isLangKey = (v: unknown): v is LangKey => v === 'en' || v === 'he';
export const otherLang = (k: LangKey): LangKey => (k === 'en' ? 'he' : 'en');

const baseOf = (code: string) => {
  const b = code.toLowerCase().split(/[-_]/)[0];
  return b === 'iw' ? 'he' : b;
};

/** The phone's own name for this language, from a list it gave us. */
export function findLocale(key: LangKey, list: string[]): string | undefined {
  const lower = list.map(l => l.toLowerCase().replace('_', '-'));
  for (const p of LANGS[key].prefer) {
    const i = lower.indexOf(p.toLowerCase());
    if (i >= 0) return list[i];
  }
  return list.find(l => baseOf(l) === key);
}

/**
 * offline  - installed; works with no internet.
 * download - the phone knows it but it isn't installed yet; can be downloaded.
 * missing  - this phone can't do it.
 * unknown  - the phone doesn't say what is installed (Android 12 and older).
 */
export type LangStatus = 'offline' | 'download' | 'missing' | 'unknown';
export type SupportedLocales = { locales: string[]; installedLocales: string[] };

export function langStatus(key: LangKey, r: SupportedLocales | null): { status: LangStatus; locale: string } {
  const fallback = LANGS[key].prefer[0];
  if (!r) return { status: 'unknown', locale: fallback };
  const inst = findLocale(key, r.installedLocales);
  if (inst) return { status: 'offline', locale: inst };
  const known = findLocale(key, r.locales);
  if (!r.installedLocales.length) return { status: known || !r.locales.length ? 'unknown' : 'missing', locale: known ?? fallback };
  return known ? { status: 'download', locale: known } : { status: 'missing', locale: fallback };
}

export function statusText(s: LangStatus): string {
  switch (s) {
    case 'offline': return 'Ready, works offline';
    case 'download': return 'Not downloaded yet';
    case 'missing': return 'Not available on this phone';
    default: return 'This phone does not say. Try it.';
  }
}

/* ---------- right-to-left text ---------- */

const HEBREW = /[֐-׿יִ-ﭏ]/g;
const LATIN = /[A-Za-zÀ-ɏ]/g;

/** True when most letters are Hebrew, so the text should read right to left. */
export function isRtl(text: string | undefined | null): boolean {
  if (!text) return false;
  const he = text.match(HEBREW)?.length ?? 0;
  const la = text.match(LATIN)?.length ?? 0;
  return he > 0 && he >= la;
}

/** Style for a Text or TextInput holding this text. */
export function dirStyle(text: string | undefined | null): { writingDirection: 'rtl' | 'ltr'; textAlign: 'right' | 'left' } | undefined {
  return isRtl(text) ? { writingDirection: 'rtl', textAlign: 'right' } : undefined;
}
