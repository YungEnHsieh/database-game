/**
 * docs/SPEC-invite-page.md §1.8: the invite page's language, by the game's own rules (prefs.ts, main.tsx) without loading
 * them: `?lang=` for this page only, else the stored `tw.lang` (the game's language pick, shared both ways), else the
 * browser's languages. DOM-free apart from the `env` it is given.
 */
import type { Locale } from '@typewizard/shared';
import { inviteEn } from '../i18n/invite.en.js';
import { inviteZhTW, type InviteDict } from '../i18n/invite.zh-TW.js';

/**
 * shared/settings.ts LOCALES and parseLocale, restated: importing them at run time would make the bundler put a slice of
 * @typewizard/shared (profiles, weapons, …) in the chunk this page shares with the game. The type import keeps them in step.
 */
export const LOCALES: readonly Locale[] = ['zh-TW', 'en'];
export const parseLocale = (v: unknown): Locale | null => (v === 'zh-TW' || v === 'en' ? v : null);

/** prefs.ts's key. */
export const LANG_KEY = 'tw.lang';

const DICTS: Readonly<Record<Locale, InviteDict>> = { 'zh-TW': inviteZhTW, en: inviteEn };
export const inviteDict = (l: Locale): InviteDict => DICTS[l];

/** i18n/index.ts HTML_LANG (not imported: that module brings the game's whole dictionaries). */
export const HTML_LANG: Readonly<Record<Locale, string>> = { 'zh-TW': 'zh-Hant', en: 'en' };

/** i18n/index.ts detectLocale, same rule: the first `zh*` or `en*` entry; none → en. */
export function detectLocale(languages: readonly string[]): Locale {
  for (const raw of languages) {
    const l = String(raw).toLowerCase();
    if (l.startsWith('zh')) return 'zh-TW';
    if (l.startsWith('en')) return 'en';
  }
  return 'en';
}

export interface LocaleEnv {
  search: string;
  stored: string | null;
  languages: readonly string[];
}

export function initialLocale(env: LocaleEnv): Locale {
  return parseLocale(new URLSearchParams(env.search).get('lang')) ?? parseLocale(env.stored) ?? detectLocale(env.languages);
}
