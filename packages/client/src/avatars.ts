/**
 * docs/SPEC-avatar-picker.md: the avatars a player can pick on /me (`Prefs.avatar`; docs/SPEC-avatar-per-account.md: kept on the account).
 * docs/SPEC-avatar-art.md: the painted portraits (public/assets/avatars/<id>.webp, built by scripts/build-avatars.py);
 * no pick (or an id no longer in the list) shows DEFAULT_AVATAR.
 */
import { AVATAR_IDS } from '@typewizard/shared';
import { assetUrl } from './assets/loader.js';

export interface Avatar {
  id: string;
  src: string;
}

/** docs/SPEC-avatar-per-account.md §1.1: the ids are shared's AVATAR_IDS (the server checks them). */
/** docs/SPEC-asset-tiers.md §1.8: `?v=` like the sprites, so the lobby's preload of DEFAULT_AVATAR (tier 2) is the very URL the `<img>` asks for. */
export const AVATARS: readonly Avatar[] = AVATAR_IDS.map((id) => ({ id, src: assetUrl(`assets/avatars/${id}.webp`) }));

export const DEFAULT_AVATAR = '01_arcane_purple';

/** The picked avatar's image, or null when `id` is not one of AVATARS (no pick, or an old id). */
export function avatarSrc(id: string | null): string | null {
  return (id && AVATARS.find((a) => a.id === id)?.src) || null;
}

/** The avatar shown for a pick: the picked one if it is listed, else DEFAULT_AVATAR. */
export function shownAvatar(id: string | null): string {
  return avatarSrc(id) ? id! : DEFAULT_AVATAR;
}
