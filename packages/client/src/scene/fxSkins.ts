import type { Texture } from 'pixi.js';
import { art } from '../assets/load.js';
import { TELEPORT_REF } from '../assets/teleportArt.js';
import { TELE_STARWEAVER_FILE, TELE_STARWEAVER_REF } from '../assets/teleStarweaverArt.js';
import type { ShieldLoop } from '../assets/shieldArt.js';
import { FX_RECOLORS, shieldRecolorFile, teleRecolorFile, type FxRecolor } from '../assets/fxRecolorArt.js';

/**
 * docs/SPEC-fx-slots.md: the teleport and shield effects' art, by shop item id (`tele_<set>`, `shield_<set>`); `default` is the purple
 * swirl and the violet hexagons. A worn id without art here (an item still coming soon, or one an older client does not know) draws
 * the default. Each entry keeps the default's timing (docs/SPEC-theme-bundles.md §3.1).
 */
export interface TeleportArt {
  /** The back and front swirls (5 frames each), the loose pieces, and the ground ring (5 frames; none: drawn in code). */
  frames: () => { back: Texture[]; front: Texture[]; ring?: Texture[] };
  /** The four loose pieces drawn round the body. */
  pieces: () => Texture[];
  /** Each loop's reference width (texture px). */
  ref: { back: number; front: number; ring?: number };
  /** Widths (body units) of the back and front loops' canvases, and where they sit (relative to the feet). */
  backW: number;
  frontW: number;
  backY: number;
  frontY: number;
  /** The tint of the ghost left where the wizard vanished. */
  ghostTint: number;
  /** Its own effect sheet, loaded when worn (assets/load.ts `loadSkinFx`). */
  sheet?: string;
  /** docs/SPEC-teleport-starweaver.md: the constellation and the star chart ring (scene/constellation.ts), with this star picture. */
  constellation?: () => Texture;
  /** docs/SPEC-teleport-starweaver.md (owner 2026-11-13): how long the effect stays where the wizard left (ms; default 300) and at the
   *  arrival (ms; default 500). Only the picture: the jump itself is timed by the game. */
  tailMs?: number;
  inMs?: number;
  /** The front loop follows its own timeline (`FxFrame.sweep`: the starweaver's crescent sweeps up, then comes down with the arrival). */
  sweep?: true;
}

export interface ShieldArt {
  /** form, hold and break (4 frames each), one canvas and one anchor for all. */
  frames?: () => Record<ShieldLoop, Texture[]>;
  /** docs/SPEC-shield-starweaver.md: drawn in code instead (scene/diamondShield.ts). */
  diamond?: true;
  /** How long its break plays (ms; default shieldFx's BREAK_MS). Only the picture: the game's shield is already down. */
  breakMs?: number;
  /** docs/SPEC-fx-recolor.md: its own effect sheet, loaded when worn (assets/load.ts `loadSkinFx`). */
  sheet?: string;
}

const DEFAULT = 'default';

/** docs/SPEC-fx-recolor.md: the ghost's tint per recoloured teleport (the default's is lavender). */
const RECOLOR_GHOST: Readonly<Record<FxRecolor, number>> = { white: 0xe4e9f4, black: 0x8c88a4, gold: 0xf2d79a, red: 0xec9a8e };

export const TELEPORT_ART: Readonly<Record<string, TeleportArt>> = {
  [DEFAULT]: {
    frames: () => art().teleport,
    pieces: () => {
      const t = art().teleport;
      return [t.dot[0]!, t.star[1]!, t.dot[2]!, t.star[3]!];
    },
    ref: TELEPORT_REF,
    backW: 80,
    frontW: 76,
    backY: 3,
    frontY: -13,
    ghostTint: 0xb6a4e8,
  },
  // docs/SPEC-teleport-starweaver.md: the nebula swirl and the crescent painted; the constellation and the star chart in code
  tele_starweaver: {
    frames: () => art().teleStarweaver,
    pieces: () => {
      const t = art().teleStarweaver;
      return [t.dot[1]!, t.star[1]!, t.dot[2]!, t.star[2]!];
    },
    ref: TELE_STARWEAVER_REF,
    backW: 84,
    frontW: 80,
    backY: 3,
    frontY: 1,
    ghostTint: 0xb8ccff,
    sheet: TELE_STARWEAVER_FILE,
    constellation: () => art().teleStarweaver.star[2]!,
    sweep: true,
    tailMs: 800,
    inMs: 1000,
  },
  // docs/SPEC-fx-recolor.md: the default swirl recoloured — the default's sizes, places and timing, its own sheet
  ...Object.fromEntries(
    FX_RECOLORS.map((set): [string, TeleportArt] => [
      `tele_${set}`,
      {
        frames: () => art().teleRecolor[set],
        pieces: () => {
          const t = art().teleRecolor[set];
          return [t.dot[0]!, t.star[1]!, t.dot[2]!, t.star[3]!];
        },
        ref: TELEPORT_REF,
        backW: 80,
        frontW: 76,
        backY: 3,
        frontY: -13,
        ghostTint: RECOLOR_GHOST[set],
        sheet: teleRecolorFile(set),
      },
    ]),
  ),
};

export const SHIELD_ART: Readonly<Record<string, ShieldArt>> = {
  [DEFAULT]: { frames: () => art().shield },
  // owner 2026-11-13: the break slower, with stars, the shards lingering
  shield_starweaver: { diamond: true, breakMs: 1000 },
  // docs/SPEC-fx-recolor.md: the default dome recoloured, its own sheet
  ...Object.fromEntries(FX_RECOLORS.map((set): [string, ShieldArt] => [`shield_${set}`, { frames: () => art().shieldRecolor[set], sheet: shieldRecolorFile(set) }])),
};

/** The art for a worn teleport effect (null, unknown or without art: the default). */
export function teleportArtOf(id: string | null | undefined): TeleportArt {
  return id && Object.hasOwn(TELEPORT_ART, id) ? TELEPORT_ART[id]! : TELEPORT_ART[DEFAULT]!;
}

/** The art for a worn shield effect (null, unknown or without art: the default). */
export function shieldArtOf(id: string | null | undefined): ShieldArt {
  return id && Object.hasOwn(SHIELD_ART, id) ? SHIELD_ART[id]! : SHIELD_ART[DEFAULT]!;
}
