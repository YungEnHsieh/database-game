/**
 * docs/SPEC-avatar-per-account.md §1.1: the avatars a player can pick (docs/SPEC-avatar-picker.md; the art: client
 * public/assets/avatars/<id>.webp, docs/SPEC-avatar-art.md). Shared so the server can check `settings.avatar`.
 */
export const AVATAR_IDS: readonly string[] = [
  '01_arcane_purple',
  '02_forest_green',
  '03_fire_red',
  '04_astral_teal',
  '05_frost_blue',
  '06_courier_brown',
  '07_rune_lilac',
  '08_leaf_green',
  '09_stone_golem',
  '10_star_cat',
  '11_rock_sprout',
  '12_cloud_koi',
];

export function isAvatarId(v: unknown): v is string {
  return typeof v === 'string' && AVATAR_IDS.includes(v);
}
