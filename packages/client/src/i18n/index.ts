import { tierLengths, type Locale, type StartBlock, type WordListPick } from '@typewizard/shared';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';
import { en } from './en.js';
import { zhTW, type Dict } from './zh-TW.js';

/**
 * v2.33 interface languages (spec v2.33 §1.1–1.2). The server sends codes (and keeps the
 * player's pick in `users.settings`), the dictionaries word them. `Prefs.locale` is the source of truth;
 * it keeps the module-level `i18n` below in step for code outside Preact (Pixi, flashes).
 */
export type { Dict };
// docs/SPEC-account-settings.md: the codes live in shared (the server validates `users.settings.lang`).
export { LOCALES, parseLocale, type Locale } from '@typewizard/shared';

/** Each language named in itself (the settings switch); never translated. */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = { 'zh-TW': '繁體中文', en: 'English' };
/** The settings row's label, readable in both languages. */
export const LANGUAGE_LABEL = '語言 / Language';

const DICTS: Readonly<Record<Locale, Dict>> = { 'zh-TW': zhTW, en };

/** `Intl` locale for dates and numbers. */
const INTL: Readonly<Record<Locale, string>> = { 'zh-TW': 'zh-TW', en: 'en-US' };
/** `<html lang>`: picks the font fallback and the screen reader's voice. */
export const HTML_LANG: Readonly<Record<Locale, string>> = { 'zh-TW': 'zh-Hant', en: 'en' };

/**
 * The browser's preferred languages → a locale: the first entry that starts with `zh` (any
 * case: zh, zh-TW, zh-Hant-HK, zh-CN) → zh-TW, with `en` → en; others are skipped; none → en.
 */
export function detectLocale(languages: readonly string[]): Locale {
  for (const raw of languages) {
    const l = String(raw).toLowerCase();
    if (l.startsWith('zh')) return 'zh-TW';
    if (l.startsWith('en')) return 'en';
  }
  return 'en';
}

let current: Locale = 'en';

/** Make `l` the current language for non-Preact code and the document (Prefs calls this). */
export function applyLocale(l: Locale): void {
  current = l;
  if (typeof document !== 'undefined') document.documentElement.lang = HTML_LANG[l];
}

/** The current language, for code outside Preact (`i18n.t.tutorial.followTarget`). */
export const i18n = {
  get locale(): Locale {
    return current;
  },
  get t(): Dict {
    return DICTS[current];
  },
  /** The `Intl` locale ('zh-TW' / 'en-US'). */
  get intl(): string {
    return INTL[current];
  },
};

/** v2.33 §1.6: a bilingual static page (privacy, data deletion), at its English half when the language is en. */
export function staticPageUrl(path: string): string {
  return current === 'en' ? `${path}#en` : path;
}

/** The dictionary of `l` (tests, and `useT`). */
export function dictOf(l: Locale): Dict {
  return DICTS[l];
}

/** Preact: the current dictionary; the component re-renders when the language changes. */
export function useT(): Dict {
  return DICTS[useStore(useServices().prefs.locale)];
}

/** A shop item's name and description by id (an unknown id: itself, no description). */
export function itemText(t: Dict, id: string): { name: string; desc: string } {
  return Object.hasOwn(t.item, id) ? t.item[id as keyof Dict['item']] : { name: id, desc: '' };
}

/** Why a private room cannot start, worded. */
export function startBlockText(t: Dict, b: StartBlock): string {
  switch (b.code) {
    case 'playing':
      return t.startBlock.playing;
    case 'need':
      return t.startBlock.need(b.n);
    case 'duel_two':
      return t.startBlock.duel_two;
    case 'ffa_max':
      return t.startBlock.ffa_max(b.max);
    case 'words_min':
      return t.startBlock.words_min(b.min, b.have);
    case 'no_human':
      return t.startBlock.no_human;
    case 'not_ready':
      return t.startBlock.not_ready(b.n);
  }
}

/** For people: 'Standard' | 'Tier 2–5' | '7000 Words L3–4' | 'Custom · 120 words' (one value: 'Tier 3'). */
export function wordListLabel(t: Dict, pick: WordListPick): string {
  const range = (p: { from: number; to: number }) => (p.from === p.to ? `${p.from}` : `${p.from}–${p.to}`);
  switch (pick.kind) {
    case 'std':
      return t.words.std;
    case 'tier':
      return t.words.tier(range(pick));
    case 'v7000':
      return t.words.v7000(range(pick));
    case 'custom':
      return t.words.custom(pick.words.length);
  }
}

/** Letters of a pick's words for people ('4–7 letters'); std 4–9; v7000 and custom null. */
export function wordListLetters(t: Dict, pick: WordListPick): string | null {
  switch (pick.kind) {
    case 'std':
      return t.words.letters(4, 9);
    case 'tier': {
      // docs/SPEC-first-match-teaches.md §1.3: Tier 0 included (1 letter)
      const ws = Array.from({ length: pick.to - pick.from + 1 }, (_, i) => tierLengths(pick.from + i)).filter((w) => !!w);
      if (!ws.length) return null;
      const [lo, hi] = [Math.min(...ws.map((w) => w[0])), Math.max(...ws.map((w) => w[1]))];
      return lo === hi ? t.words.lettersOne(lo) : t.words.letters(lo, hi);
    }
    default:
      return null;
  }
}
