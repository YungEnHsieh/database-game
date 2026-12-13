/**
 * docs/SPEC-fx-recolor.md: the common teleport and shield effects — the default swirl and dome recoloured by
 * scripts/build-fx-recolor.py into `sprites/tele_<set>.webp` and `sprites/shield_<set>.webp`. Same sheet size, frame rects
 * and anchors as the default's (assets/teleportArt.ts, assets/shieldArt.ts), so they are cut with the default's tables.
 * The sets match the `tele_<set>` / `shield_<set>` shop items.
 */
export const FX_RECOLORS = ['white', 'black', 'gold', 'red'] as const;
export type FxRecolor = (typeof FX_RECOLORS)[number];

export const teleRecolorFile = (set: FxRecolor): string => `tele_${set}.webp`;
export const shieldRecolorFile = (set: FxRecolor): string => `shield_${set}.webp`;
