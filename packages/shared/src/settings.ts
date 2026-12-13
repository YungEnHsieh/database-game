/**
 * docs/SPEC-account-settings.md: the interface languages (v2.33; the client words them) and the
 * settings kept on the account (`users.settings`). Everything else stays in the browser.
 */
import { isAvatarId } from './avatars.js';

export type Locale = 'zh-TW' | 'en';
export const LOCALES: readonly Locale[] = ['zh-TW', 'en'];

/** A valid locale or null (anything else, e.g. a broken `tw.lang` or `?lang=`). */
export function parseLocale(v: unknown): Locale | null {
  return v === 'zh-TW' || v === 'en' ? v : null;
}

/** `users.settings` / `GET /api/me` `settings`: a key the player never chose is absent. */
export interface AccountSettings {
  lang?: Locale;
  nextName?: boolean;
  /** docs/SPEC-avatar-per-account.md: the picked avatar (an AVATAR_IDS id); in a POST, null = back to the default (the key is removed). */
  avatar?: string | null;
}

/** The known keys of `v`; null when one of them is invalid (unknown keys are dropped). */
export function parseAccountSettings(v: unknown): AccountSettings | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const out: AccountSettings = {};
  if (o.lang !== undefined) {
    const l = parseLocale(o.lang);
    if (!l) return null;
    out.lang = l;
  }
  if (o.nextName !== undefined) {
    if (typeof o.nextName !== 'boolean') return null;
    out.nextName = o.nextName;
  }
  if (o.avatar !== undefined) {
    if (o.avatar !== null && !isAvatarId(o.avatar)) return null;
    out.avatar = o.avatar;
  }
  return out;
}
