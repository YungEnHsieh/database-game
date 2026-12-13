import { i18n } from './i18n/index.js';

/** m:ss from milliseconds. */
export const mmss = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** n / d as a whole percentage, '—' without a denominator. */
export const pct = (n: number, d: number): string => (d > 0 ? `${Math.round((100 * n) / d)}%` : '—');

/** "10/26" (month/day in the current language, v2.33). */
export const fmtDay = (iso: string): string => new Date(iso).toLocaleDateString(i18n.intl, { month: 'numeric', day: 'numeric' });

/** v2.33 (was MailThreadPage's): month/day and time, for mail. */
export const fmtTime = (iso: string): string => new Date(iso).toLocaleString(i18n.intl, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
