/**
 * Art manifest (v2.4 §2): the sprite sheets under `public/assets/sprites/` that are cut here (the islands and the
 * name plate; the painted effect sheets have their own tables in assets/*Art.ts). Sources and licences:
 * `public/assets/CREDITS-art.md`. The old pixel-art sheets (the Kenney wizard, bolts, sparks, water, icons, panel)
 * were removed; everything left is painted art, sampled smoothly.
 */
import { FX_RECOLORS, shieldRecolorFile, teleRecolorFile } from './fxRecolorArt.js';

export type Anchor = { x: number; y: number };

/** A single rectangle cut from a PNG. */
export interface StillDef {
  file: string;
  x: number;
  y: number;
  w: number;
  h: number;
  anchor: Anchor;
  scale: number;
}

/**
 * Island art (`sprites/islands.webp`): three variants side by side, each in a 46×34 frame
 * (so the sheet is 138×34). To redraw them keep three things in step with the image:
 *   ISLAND_W / ISLAND_H   the frame size;
 *   ISLAND_ANCHOR         the centre of the walkable top surface inside a frame (here 23, 15);
 *   ISLAND_FOOT           per variant, relative to that anchor, in art pixels: the surface
 *                         ellipse (cx, rx, ry) and `bottom`, the lowest opaque row of the cliff
 *                         (before the foam). Labels, flames, rings and outlines are placed from it.
 * The size on screen is the frame × ISLAND_PX (scene/IslandView.ts).
 */
const ISLAND_W = 46;
const ISLAND_H = 34;
/**
 * The islands are painted art, not pixel art: each frame in `islands.webp` is ISLAND_TEX texture pixels
 * per "art pixel", so the sheet is 3 × (46·12) by (34·12) = 1656×408. All the island geometry below
 * (anchor, ISLAND_FOOT, labels, flames) stays in art pixels; IslandView scales the sprite by
 * `px(ISLAND_PX) / ISLAND_TEX`.
 */
export const ISLAND_TEX = 12;
/** Sheets that are sampled smoothly (painted art) instead of nearest-neighbour. */
export const SMOOTH_SHEETS: ReadonlySet<string> = new Set(['islands.webp', 'name_plate.png', 'fire.webp', 'arcane.webp', 'frost.webp', 'teleport.webp', 'cast.webp', 'hit_ring.webp', 'death_shards.webp', 'shield_dome.webp', 'frost_coat.webp', 'miss_puff.webp', 'vine.webp', 'tele_starweaver.webp', ...FX_RECOLORS.flatMap((s) => [teleRecolorFile(s), shieldRecolorFile(s)])]);

/**
 * v2.22.6 island name plate (`sprites/name_plate.png`, painted stone frame; scripts/build-name-plate.py):
 * left end, a plain middle stretch and the right end side by side. IslandView draws it as a
 * NineSliceSprite: the ends (`end` texture px each) keep their size, the middle stretches with the
 * name. `res` texture px per label unit; the stone body starts `bodyTop` texture px down and is
 * `bodyH` tall. To make the plate taller only the plain band between the top `top` and bottom
 * `bottom` texture rows (rims) stretches.
 * v2.23.3: redrawn from 島嶼名V2.png (pale grey stones, pointed ends, no leaves); `bodyH` is 2 × CAP_H
 * so the pointed ends are never stretched; the points reach `tip` texture px in from each side.
 */
export const NAME_PLATE = { w: 205, h: 92, end: 75, res: 2, bodyTop: 1.9, bodyH: 88, top: 14, bottom: 14, tip: 46 } as const;
const ISLAND_ANCHOR: Anchor = { x: 23 / ISLAND_W, y: 15 / ISLAND_H };
const island = (i: number): StillDef => ({
  file: 'islands.webp',
  x: i * ISLAND_W * ISLAND_TEX,
  y: 0,
  w: ISLAND_W * ISLAND_TEX,
  h: ISLAND_H * ISLAND_TEX,
  anchor: ISLAND_ANCHOR,
  scale: 1,
});

const whole = (file: string, w: number, h: number, anchor: Anchor): StillDef => ({ file, x: 0, y: 0, w, h, anchor, scale: 1 });

export const STILLS = {
  /** Island variants; pick by `island.id` hash % ISLAND_VARIANTS. */
  island_0: island(0),
  island_1: island(1),
  island_2: island(2),
  /** v2.22.6 island name plate (NAME_PLATE). */
  name_plate: whole('name_plate.png', NAME_PLATE.w, NAME_PLATE.h, { x: 0, y: 0 }),
} as const satisfies Record<string, StillDef>;

export type StillName = keyof typeof STILLS;

export const ISLAND_VARIANTS = 3;

/**
 * Walkable top surface of each island variant in art pixels, relative to the
 * sprite anchor: an ellipse (cx, rx, ry) plus `bottom`, where the name plate starts.
 * Used for labels, scorch flames, rings. v2.22.2: the painted islands' rock mass ends
 * around row 9 and only a thin spike hangs down to row 15, so the plate starts at row 10
 * (over the spike) instead of under its tip. The server's island spacing assumes this
 * (`PLATE_TOP` in server/src/islands.ts).
 */
export const ISLAND_FOOT: readonly { cx: number; rx: number; ry: number; bottom: number }[] = [
  { cx: 0, rx: 16, ry: 6, bottom: 6 },
  { cx: 0, rx: 16, ry: 6, bottom: 6 },
  { cx: 0, rx: 16, ry: 6, bottom: 6 },
];

/**
 * Fonts in `assets/fonts/` (v2.22.2; Google Fonts repo, SIL OFL 1.1 — licences next to the files).
 * Both are variable fonts; `weight` is the supported range. styles.css declares the faces with
 * `@font-face` (font-display: block) and index.html preloads both files; `loadFonts` waits for them.
 */
export const FONTS = {
  /** Nunito: all UI, in-game text and titles (theme.ts FONT_GAME / FONT_TITLE). */
  game: { family: 'Nunito', file: 'Nunito.woff2', weight: '200 1000' },
} as const;

export const SPRITE_DIR = 'assets/sprites/';
export const FONT_DIR = 'assets/fonts/';

/**
 * Full-screen scene background (a painted sky, NOT pixel art): `public/assets/backgrounds/sky.jpg`,
 * 1786×881. It replaces the tiled pixel sea (scene/Ocean.ts) and is drawn "cover"-fitted with
 * smooth (linear) sampling. To swap it, overwrite the file (any size/aspect works) or change the name here.
 */
export const BACKGROUND_DIR = 'assets/backgrounds/';
export const BACKGROUND_FILE = 'sky.jpg';

/**
 * Drifting sky effects (scene/SkyFx.ts): clouds cut from one atlas,
 * `public/assets/backgrounds/sky_fx.webp` (2048×388, smooth sampling, transparent).
 * SKY_CLOUDS are sorted widest first (0–7 big, 8–13 small). v2.23.4: the sheet's 12 birds
 * (row 3, x 123–1365) are no longer cut or shown.
 */
export interface SkyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const SKY_FX_FILE = 'sky_fx.webp';
export const SKY_CLOUDS: readonly SkyRect[] = [
  { x: 0, y: 0, w: 407, h: 83 },
  { x: 409, y: 0, w: 398, h: 129 },
  { x: 809, y: 0, w: 376, h: 92 },
  { x: 1187, y: 0, w: 365, h: 139 },
  { x: 1554, y: 0, w: 363, h: 115 },
  { x: 0, y: 141, w: 349, h: 151 },
  { x: 351, y: 141, w: 340, h: 104 },
  { x: 693, y: 141, w: 300, h: 84 },
  { x: 995, y: 141, w: 215, h: 49 },
  { x: 1212, y: 141, w: 206, h: 47 },
  { x: 1420, y: 141, w: 196, h: 53 },
  { x: 1618, y: 141, w: 187, h: 41 },
  { x: 1807, y: 141, w: 130, h: 39 },
  { x: 0, y: 294, w: 121, h: 36 },
];
