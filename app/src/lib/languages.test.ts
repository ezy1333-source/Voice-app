import { describe, expect, it } from 'vitest';
import { dirStyle, findLocale, isRtl, langStatus, otherLang } from './languages';

describe('dictation languages', () => {
  it('finds Hebrew under either of its names', () => {
    expect(findLocale('he', ['en-US', 'he-IL'])).toBe('he-IL');
    expect(findLocale('he', ['en-US', 'iw-IL'])).toBe('iw-IL');
    expect(findLocale('he', ['iw'])).toBe('iw');
    expect(findLocale('en', ['en-GB', 'fr-FR'])).toBe('en-GB');
    expect(findLocale('he', ['en-US'])).toBeUndefined();
  });

  it('says what the phone can do offline', () => {
    const r = { locales: ['en-US', 'iw-IL', 'fr-FR'], installedLocales: ['en-US'] };
    expect(langStatus('en', r)).toEqual({ status: 'offline', locale: 'en-US' });
    expect(langStatus('he', r)).toEqual({ status: 'download', locale: 'iw-IL' });
    expect(langStatus('he', { locales: ['en-US'], installedLocales: ['en-US'] }).status).toBe('missing');
    expect(langStatus('he', { locales: ['en-US', 'he-IL'], installedLocales: ['en-US', 'he-IL'] })).toEqual({ status: 'offline', locale: 'he-IL' });
  });

  it('Android 12 and older do not list installed languages', () => {
    expect(langStatus('he', { locales: [], installedLocales: [] })).toEqual({ status: 'unknown', locale: 'he-IL' });
    expect(langStatus('he', { locales: ['iw-IL'], installedLocales: [] })).toEqual({ status: 'unknown', locale: 'iw-IL' });
    expect(langStatus('he', null).status).toBe('unknown');
  });

  it('long-press switches between the two', () => {
    expect(otherLang('en')).toBe('he');
    expect(otherLang('he')).toBe('en');
  });
});

describe('right-to-left text', () => {
  it('Hebrew reads right to left, English left to right, mixed goes by most letters', () => {
    expect(isRtl('להתקשר לרב מחר')).toBe(true);
    expect(isRtl('Call the rabbi tomorrow')).toBe(false);
    expect(isRtl('Zoom עם דוד מחר בבוקר')).toBe(true);
    expect(isRtl('Buy wine for shabbos at השוק')).toBe(false);
    expect(isRtl('')).toBe(false);
    expect(isRtl('12:30')).toBe(false);
    expect(dirStyle('שלום')).toEqual({ writingDirection: 'rtl', textAlign: 'right' });
    expect(dirStyle('hello')).toBeUndefined();
  });
});
