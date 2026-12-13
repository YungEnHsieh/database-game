import type { WeaponId } from '@typewizard/shared';

/** What the bolt designs draw with: single pixels on an integer grid (the head sits at x, y; the bolt flies towards +x). */
export interface PixLike {
  dot(x: number, y: number, c: string): void;
  rect(x: number, y: number, w: number, h: number, c: string): void;
  disc(cx: number, cy: number, r: number, c: string): void;
  ring(cx: number, cy: number, r: number, dashes: number, rot: number, c: string): void;
}

type DrawBolt = (p: PixLike, t: number, x: number, y: number) => void;

/** A cheap deterministic wobble in -1..1 so edges flicker without random() between frames. */
const wob = (i: number, t: number, k = 1): number => Math.sin(i * 12.9898 + Math.floor(t / 90) * 4.1414 * k);

// ---- palettes
export const V = ['#f6ecff', '#d9b8ff', '#b27cff', '#8a4fe0', '#5b2fa8'] as const; // violet: white → deep
export const PINK = '#ff9cf0';
export const F = ['#fff3b0', '#ffd24a', '#ff7a2a', '#d8421c', '#7a2418'] as const; // fire: core → ember
export const I = ['#ffffff', '#dff4ff', '#bfe9ff', '#8fd0f5', '#5aa8e0', '#3d7fc0'] as const; // ice: white → deep
/** v2.31 placeholders: thunder gold, vine (seed) leaf green. */
export const T = ['#fffbe0', '#fff1a0', '#ffe066', '#c9a227'] as const;
export const L = ['#e9ffd2', '#b7f08f', '#7ed957', '#3f8f2a'] as const;
/** docs/SPEC-star-staff.md: star gold. */
export const S = ['#fffdf0', '#fff2a8', '#ffd23f', '#d19a12'] as const;

// ---------------------------------------------------------------- normal shot: the fireball's dart, in each weapon's colours
/** [white-hot tip, hot, mid, dark] per weapon. */
const PALETTE: Record<WeaponId, readonly [string, string, string, string]> = {
  wand: [V[0], V[1], V[2], V[3]],
  fire: [F[0], F[1], F[2], F[3]],
  frost: [I[0], I[1], I[3], I[4]],
  thunder: [T[0], T[1], T[2], T[3]],
  vine: [L[0], L[1], L[2], L[3]],
  star: [S[0], S[1], S[2], S[3]],
  // docs/SPEC-wind-staff.md (trial): never drawn as a bolt (windFx.ts draws the gust)
  wind: ['#ffffff', '#eefbf8', '#d8f3ee', '#9fd3ca'],
};

/** 3 pixels tall, 8 long: a dark tail, a hot body and a bright tip; the two side rows flicker. */
function dart(pal: readonly [string, string, string, string]): DrawBolt {
  return (p, t, x, y) => {
    const short = Math.floor(t / 90) % 2 === 0;
    for (let i = -5; i <= 2; i++) p.dot(x + i, y, i > 1 ? pal[0] : i > -1 ? pal[1] : i > -3 ? pal[2] : pal[3]);
    for (const s of [-1, 1]) for (let i = short ? -3 : -4; i <= 0; i++) p.dot(x + i, y + s, i > -1 ? pal[1] : i > -3 ? pal[2] : pal[3]);
  };
}

// ---------------------------------------------------------------- ultimates: small, natural, no trail
/** Wand: a soft orb of layered light with a few motes drifting round it. */
const wandOrb: DrawBolt = (p, t, x, y) => {
  p.disc(x, y, 3, V[3]);
  p.disc(x, y, 2, V[2]);
  p.disc(x, y, 1, V[1]);
  p.dot(x, y, V[0]);
  for (let k = 0; k < 3; k++) {
    const a = t / (260 + k * 90) + k * 2.1;
    p.dot(x + Math.cos(a) * 4.6, y + Math.sin(a) * 3.8, k === 1 ? PINK : V[1]);
  }
};

/** Fireball: a ball of fire — turning hot spots on the surface and flames licking off the rim. */
const fireSwirl: DrawBolt = (p, t, x, y) => {
  p.disc(x, y, 3, F[3]);
  p.disc(x, y, 2, F[2]);
  for (let k = 0; k < 3; k++) {
    const a = t / 170 + (k * Math.PI * 2) / 3;
    p.dot(x + Math.cos(a) * 1.6, y + Math.sin(a) * 1.6, k === 0 ? F[0] : F[1]);
  }
  p.dot(x, y, F[1]);
  for (let k = 0; k < 6; k++) {
    if (Math.floor(t / 100 + k * 3) % 3 === 0) continue;
    const a = (k * Math.PI * 2) / 6 + wob(k, t, 2) * 0.4;
    p.dot(x + Math.cos(a) * 4.4, y + Math.sin(a) * 4.4, k % 2 ? F[2] : F[1]);
  }
};

/** Frost: a snowflake turning slowly — six arms with little branches. */
const snowflake: DrawBolt = (p, t, x, y) => {
  for (let k = 0; k < 6; k++) {
    const a = t / 900 + (k * Math.PI) / 3;
    const c = Math.cos(a);
    const s = Math.sin(a);
    for (let i = 1; i <= 4; i++) p.dot(x + c * i, y + s * i, i > 3 ? I[0] : I[2]);
    for (const side of [-1, 1]) p.dot(x + c * 2.5 - s * side * 1.2, y + s * 2.5 + c * side * 1.2, I[3]);
  }
  p.disc(x, y, 1, I[1]);
  p.dot(x, y, I[0]);
};

/**
 * docs/SPEC-star-staff.md: a five-pointed star turning as it flies (the ultimate's a little bigger), with a white-hot heart
 * and a twinkle that comes and goes.
 */
function starBolt(r: number): DrawBolt {
  return (p, t, x, y) => {
    const rot = t / 160;
    for (let k = 0; k < 5; k++) {
      const a = rot + (k * Math.PI * 2) / 5;
      const c = Math.cos(a);
      const s = Math.sin(a);
      for (let i = 1; i <= r; i++) p.dot(x + c * i, y + s * i, i === r ? S[3] : i > r / 2 ? S[2] : S[1]);
      // the arm's two shoulders, so it reads as a star and not a spark
      const b = a + Math.PI / 5;
      p.dot(x + Math.cos(b) * 1.4, y + Math.sin(b) * 1.4, S[2]);
    }
    p.disc(x, y, 1, S[1]);
    p.dot(x, y, S[0]);
    if (Math.floor(t / 120) % 3 === 0) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) p.dot(x + dx * (r + 1), y + dy * (r + 1), S[0]);
  };
}

/** v2.31: thunder has no bolt (Projectiles draws its cloud and strike); the vine's seed is the dart, its ultimate too. */
const NONE: DrawBolt = () => {};
const NORMAL: Record<WeaponId, DrawBolt> = {
  wand: dart(PALETTE.wand),
  fire: dart(PALETTE.fire),
  frost: dart(PALETTE.frost),
  thunder: NONE,
  vine: dart(PALETTE.vine),
  star: starBolt(3),
  wind: NONE,
};
const ULT: Record<WeaponId, DrawBolt> = { wand: wandOrb, fire: fireSwirl, frost: snowflake, thunder: NONE, vine: dart(PALETTE.vine), star: starBolt(4), wind: NONE };

/** The bolt of each weapon, normal or ultimate. */
export const BOLT_ART: Record<WeaponId, (p: PixLike, t: number, ult: boolean, x: number, y: number) => void> = {
  wand: (p, t, ult, x, y) => (ult ? ULT.wand : NORMAL.wand)(p, t, x, y),
  fire: (p, t, ult, x, y) => (ult ? ULT.fire : NORMAL.fire)(p, t, x, y),
  frost: (p, t, ult, x, y) => (ult ? ULT.frost : NORMAL.frost)(p, t, x, y),
  thunder: (p, t, ult, x, y) => (ult ? ULT.thunder : NORMAL.thunder)(p, t, x, y),
  vine: (p, t, ult, x, y) => (ult ? ULT.vine : NORMAL.vine)(p, t, x, y),
  star: (p, t, ult, x, y) => (ult ? ULT.star : NORMAL.star)(p, t, x, y),
  wind: () => {},
};
