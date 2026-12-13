/**
 * Visual theme: "a magic sea at night". Every colour the scene uses lives here; the DOM's CSS
 * variables are generated from it (`CSS_VARS`, written by main.tsx at start — v2.18.5), and
 * index.html only repeats the few the first paint (splash) needs.
 * Presentation only — nothing here is a game rule.
 */
import type { WeaponId } from '@typewizard/shared';

export const COLORS = {
  seaInner: 0x0a1a2f,
  seaOuter: 0x061120,
  seaEdge: 0x02070f,
  ripple: 0x1b3a5c,
  shallow: 0x2c7a96,
  sand: 0xe9d8a6,
  sandDark: 0xc9b47f,
  grass: 0x5fa86a,
  grassLight: 0x78c083,
  tree: 0x3f7a4a,
  treeLight: 0x55935f,
  rock: 0x8b8f99,
  rockDark: 0x5f636d,
  shadow: 0x020812,
  self: 0x4DE6A3,
  enemy: 0xFF5E84,
  wand: 0xb27cff, // arcane violet (was yellow, too close to the fireball's orange)
  fire: 0xff7a3d,
  frost: 0x6fd8ff,
  /** v2.31: thunder gold, vine leaf green (shared WEAPONS[…].color). */
  thunder: 0xffe066,
  vine: 0x7ed957,
  /** v2.31: a vine's DoT numbers and its owner's lifesteal +n. */
  vineDmg: 0x8fe36a,
  shield: 0x7fb8ff,
  rage: 0xF18A58,
  danger: 0xff5c7a,
  scorch: 0xff5a1f,
  ice: 0xbfefff,
  text: 0xf2f5fb,
  /** v2.22.6: outline of the scene's text (HP numbers, damage floaters, names, warnings). */
  textStroke: 0x51443f,
  muted: 0x8a94ad,
  capsule: 0x252B35,
  capsuleEdge: 0x656B70,
  face: 0x1a2238,
  white: 0xffffff,
  /** Every damage number. */
  damage: 0xEF686B,
  gold: 0xF5CE68,
  feedback: 0xf7c35f,
  segEmpty: 0x344154,
  /** DOM panels (`--panel` at 78 % opacity). */
  panel: 0x081426,
} as const;

export const WEAPON_COLOR: Record<WeaponId, number> = {
  wand: COLORS.wand,
  fire: COLORS.fire,
  frost: COLORS.frost,
  thunder: COLORS.thunder,
  vine: COLORS.vine,
  star: 0xffd23f,
  // docs/SPEC-wind-staff.md (trial): a very pale aqua (wind is nearly white; low chroma so it never reads as `self`)
  wind: 0xd8f3ee,
};

const rgba = (c: number, a: number) => `rgba(${(c >> 16) & 255}, ${(c >> 8) & 255}, ${c & 255}, ${a})`;

/** v2.18.5: the CSS variables index.html's styles use, from the colours above (one source of truth). */
export const CSS_VARS: Readonly<Record<string, string>> = {
  '--sea': hex(COLORS.seaInner),
  '--sea-deep': hex(COLORS.seaOuter),
  '--ripple': hex(COLORS.ripple),
  '--panel': rgba(COLORS.panel, 0.78),
  '--panel-solid': hex(COLORS.capsule),
  '--edge': hex(COLORS.capsuleEdge),
  '--fg': hex(COLORS.text),
  '--muted': hex(COLORS.muted),
  '--self': hex(COLORS.self),
  '--enemy': hex(COLORS.enemy),
  '--wand': hex(COLORS.wand),
  '--fire': hex(COLORS.fire),
  '--frost': hex(COLORS.frost),
  '--shield': hex(COLORS.shield),
  '--rage': hex(COLORS.rage),
  '--gold': hex(COLORS.gold),
};

/** Write CSS_VARS on <html> (inline style wins over index.html's :root). */
export function applyCssVars(el: HTMLElement = document.documentElement): void {
  for (const [k, v] of Object.entries(CSS_VARS)) el.style.setProperty(k, v);
}

/**
 * Fonts (v2.22.2; `public/assets/fonts`, SIL OFL 1.1, both variable — set the weight with `fontWeight`).
 * Declared with @font-face in styles.css (the same stacks are its `--font-game` / `--font-title`) and
 * awaited by assets/load.ts `loadFonts` before the scene draws. Neither has CJK glyphs: Chinese falls
 * back to the system's Traditional Chinese sans.
 */
const CJK_FALLBACK = "'Noto Sans TC', 'Microsoft JhengHei', 'PingFang TC', system-ui, sans-serif";
/** Nunito: all UI and in-game text (island names, typing capsules, labels, numbers, floaters). */
export const FONT_GAME = `'Nunito', ${CJK_FALLBACK}`;
/** Nunito: titles (page and result titles; the logo is art, /assets/logo.svg). */
export const FONT_TITLE = `'Nunito', ${CJK_FALLBACK}`;

/** Scene sizes (world units = server coordinates). */
export const SIZES = {
  islandNameFont: 28,
  /** Letter shards of my typo (SelfInput). */
  selfInputFont: 30,
  /** v2.22.2: extra letter spacing (px) for island names and the typing capsule (regular Nunito). */
  typingLetterSpacing: 1.5,
  /** Enemy typing bubble (small; a colour signal, not text to read). */
  enemyBubbleFont: 16,
  /** Self status bars under the own island's name capsule (label units). */
  selfBarW: 100,
  selfBarH: 8,
  selfRageH: 4,
  wizardFeetY: 4,
  hpBarW: 72,
  maxParticles: 300,
  maxFloaters: 32,
} as const;

export function hex(c: number): string {
  return `#${c.toString(16).padStart(6, '0')}`;
}

/** Linear blend of two 0xRRGGBB colours. */
export function mix(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 255,
    ag = (a >> 8) & 255,
    ab = a & 255;
  const br = (b >> 16) & 255,
    bg = (b >> 8) & 255,
    bb = b & 255;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

/** Deterministic PRNG (mulberry32) so every client draws the same island. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
