import { Container, Graphics, Text } from 'pixi.js';
import { WEAPONS, type Shot } from '@typewizard/shared';
import { FONT_GAME } from '../theme.js';

/**
 * docs/SPEC-star-staff.md (trial): a star staff word's clump.
 *  1. LETTER_PART of the gather: the word's letters, where they stood in the caster's typing bubble, glow and shrink while a
 *     star swells in each one's place (the ultimate: two stars per letter);
 *  2. the rest: the stars float up a little and huddle into a clump right over the typing bubble, bobbing there;
 *  3. each star leaves the clump when its shot's `launchAt` comes and is thrown on a high arc (Projectiles, from `originOf`).
 * The clump stays where it was made: a teleport leaves it behind. Each word makes its own clump, a little off the last
 * (JITTER, from the word's submit time). Letters and stars are drawn once and only moved / faded / scaled
 * (docs/SPEC-star-flow-gpu.md).
 */
/**
 * How far over the typing bubble the clump sits, and how far out (away from the head, the side the bubble is on) — right
 * over the bubble it covered the name and the bars over the head; and how far a word's clump may sit off that point (world
 * units).
 */
const ABOVE_BOX = 30;
const OUT_BOX = 46;
const JITTER_X = 34;
const JITTER_Y = 16;
/** The clump: stars packed in a blob this big (world units) for this many stars, bobbing BOB units every BOB_MS. */
const CLUMP_MIN = 10;
const CLUMP_PER_STAR = 2.4;
const CLUMP_MAX = 46;
const BOB = 3;
const BOB_MS = 420;
/** The part of the gather the letters take to turn into stars; then the stars rise. */
const LETTER_PART = 0.35;
/** Star sizes (radius, world units): in the clump, and flying (Projectiles). */
export const STAR_R = 16;
export const STAR_FLY_R = 17;
export const STAR_GOLD = 0xffd23f;
export const STAR_PALE = 0xfff2a8;

const frac = (v: number) => v - Math.floor(v);

/**
 * docs/SPEC-star-staff.md: where star `i` of a word lands on its island, from the island's centre (world units): the word's
 * stars are sprinkled evenly over the island's top (an ellipse LAND_RX × LAND_RY on the ground), in a scattered order (a
 * golden-ratio sequence, turned by the word's submit time), not a sweep. Only the look: the server judges the island.
 */
const LAND_RX = 80;
const LAND_RY = 22;
const LAND_UP = 4;
export function starLanding(burst: { i: number; n: number; at: number }): { dx: number; dy: number } {
  const turn = frac(burst.at / 997);
  // evenly over the ellipse's area: radius by sqrt of an even step, angle by the golden angle
  const r = Math.sqrt((burst.i + 0.5) / burst.n);
  const a = (burst.i * 2.39996 + turn * Math.PI * 2) % (Math.PI * 2);
  return { dx: Math.cos(a) * r * LAND_RX, dy: Math.sin(a) * r * LAND_RY - LAND_UP };
}

/** docs/SPEC-star-staff.md: a thrown star's arc — much higher than a bolt's, higher the further it goes (world units). */
export function starLift(dist: number): number {
  return 70 + dist * 0.14;
}

/** A soft five-pointed star with a halo and a white heart, centred on 0, 0 (drawn once; scale and turn it). */
export function drawStar(g: Graphics, r: number, ult: boolean): Graphics {
  const pts: number[] = [];
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    const rr = k % 2 === 0 ? r : r * 0.45;
    pts.push(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  g.circle(0, 0, r * 1.7).fill({ color: STAR_GOLD, alpha: 0.12 });
  g.circle(0, 0, r * 1.1).fill({ color: STAR_GOLD, alpha: 0.18 });
  g.poly(pts).fill(ult ? STAR_PALE : STAR_GOLD);
  g.poly(pts).stroke({ width: Math.max(1, r * 0.12), color: 0xffffff, alpha: 0.55, join: 'round' });
  g.circle(0, 0, r * 0.28).fill(0xffffff);
  return g;
}

export interface StarAnchors {
  /** Where the word's letters stood in the caster's typing bubble (null: not shown — they rise from `tip`). */
  letters: { pts: { x: number; y: number }[]; size: number } | null;
  tip: { x: number; y: number };
}

interface Clump {
  pid: string;
  at: number;
  gatherMs: number;
  /** The clump's centre (world units, taken when first seen). */
  x: number;
  y: number;
  /** Each star's own place in the clump, from its centre. */
  spots: { x: number; y: number }[];
  /** Where each letter (and so each star) starts. */
  from: { x: number; y: number }[];
  letters: Text[];
  stars: Graphics[];
  /** Each star has been placed at least once (its last place is where it leaves from). */
  placed: boolean[];
  seen: boolean;
}

export class StarFx extends Container {
  private readonly clumps = new Map<string, Clump>();

  /** Where star `s` leaves from (its last place in its clump); null: not a star, or no clump. */
  originOf(s: Shot, out: { x: number; y: number }): { x: number; y: number } | null {
    if (!s.burst) return null;
    const c = this.clumps.get(`${s.pid}:${s.burst.at}`);
    if (!c) return null;
    const st = c.stars[s.burst.i];
    const placed = st && c.placed[s.burst.i];
    out.x = placed ? st.x : c.x;
    out.y = placed ? st.y : c.y;
    return out;
  }

  update(shots: readonly Shot[], now: number, anchorsOf: (s: Shot) => StarAnchors | null): void {
    for (const c of this.clumps.values()) c.seen = false;
    const waiting = new Map<string, Set<number>>();
    for (const s of shots) {
      if (!s.burst) continue;
      const key = `${s.pid}:${s.burst.at}`;
      let c = this.clumps.get(key);
      if (!c) {
        const a = anchorsOf(s);
        if (!a) continue;
        c = this.make(s, a);
        this.clumps.set(key, c);
      }
      c.seen = true;
      if (now < s.launchAt) {
        let w = waiting.get(key);
        if (!w) waiting.set(key, (w = new Set()));
        w.add(s.burst.i);
      }
    }
    for (const [key, c] of this.clumps) {
      // kept while any of its stars is still in the air, so a late one still knows where it left from
      if (!c.seen) {
        this.drop(key, c);
        continue;
      }
      this.draw(c, waiting.get(key) ?? new Set(), now);
    }
  }

  private make(s: Shot, a: StarAnchors): Clump {
    const burst = s.burst!;
    const word = s.ult ? s.word.toUpperCase() : s.word;
    const from = a.letters?.pts ?? [...word].map((_, i) => ({ x: a.tip.x + (i - (word.length - 1) / 2) * 14, y: a.tip.y }));
    const size = a.letters?.size ?? 18;
    // the clump: over the middle of the letters, a little off for each word
    const out = from.reduce((v, p) => v + p.x, 0) / from.length >= a.tip.x ? 1 : -1;
    const mx = (out > 0 ? Math.max(...from.map((p) => p.x)) : Math.min(...from.map((p) => p.x))) + (a.letters ? out * OUT_BOX - out * 30 : 0);
    const my = Math.min(...from.map((p) => p.y));
    const jx = (frac(burst.at / 389) * 2 - 1) * JITTER_X;
    const jy = (frac(burst.at / 613) * 2 - 1) * JITTER_Y;
    // the stars packed in a blob (a sunflower spiral squashed a little), each with its own small offset
    const R = Math.min(CLUMP_MAX, CLUMP_MIN + burst.n * CLUMP_PER_STAR);
    const spots = Array.from({ length: burst.n }, (_, i) => {
      const r = R * Math.sqrt((i + 0.5) / burst.n);
      const t = i * 2.39996 + frac(burst.at / 257) * 6.28;
      return { x: Math.cos(t) * r + (frac(i * 0.7548 + burst.at / 101) - 0.5) * 6, y: Math.sin(t) * r * 0.7 + (frac(i * 0.5698 + burst.at / 131) - 0.5) * 6 };
    });
    const c: Clump = {
      pid: s.pid,
      at: burst.at,
      gatherMs: Math.max(1, WEAPONS[s.weapon].burst?.gatherMs ?? 1),
      x: mx + jx,
      y: my - ABOVE_BOX + jy,
      spots,
      from,
      letters: [],
      stars: [],
      placed: [],
      seen: true,
    };
    for (let i = 0; i < word.length; i++) {
      const t = new Text({ text: word[i]!, style: { fontFamily: FONT_GAME, fontWeight: '800', fontSize: size, fill: STAR_PALE, stroke: { color: 0x8a6200, width: Math.max(2, size * 0.14), join: 'round' } } });
      t.anchor.set(0.5);
      this.addChild(t);
      c.letters.push(t);
    }
    for (let i = 0; i < burst.n; i++) {
      const g = drawStar(new Graphics(), STAR_R, s.ult);
      g.visible = false;
      this.addChild(g);
      c.stars.push(g);
    }
    return c;
  }

  private draw(c: Clump, waiting: Set<number>, now: number): void {
    const u = Math.min(1, Math.max(0, (now - c.at) / c.gatherMs));
    const L = c.letters.length;
    const n = c.stars.length;
    // 1. the letters glow up and shrink away where they stood, a star swelling in their place
    const lu = Math.min(1, u / LETTER_PART);
    for (let i = 0; i < L; i++) {
      const t = c.letters[i]!;
      const p = c.from[i] ?? c.from[0]!;
      t.position.set(p.x, p.y - lu * 6);
      t.scale.set(Math.max(0.05, 1 + 0.25 * Math.sin(lu * Math.PI) - 0.6 * lu * lu));
      t.alpha = 1 - lu * lu;
      t.visible = lu < 1;
    }
    // 2. the stars float up from their letters into the clump (ease out), then bob there until they leave
    const ru = u <= LETTER_PART ? 0 : (u - LETTER_PART) / (1 - LETTER_PART);
    const ease = 1 - (1 - ru) ** 3;
    for (let i = 0; i < n; i++) {
      const g = c.stars[i]!;
      g.visible = waiting.has(i);
      if (!g.visible) continue;
      const p = c.from[i % L] ?? c.from[0]!;
      const sp = c.spots[i]!;
      const bob = Math.sin(now / BOB_MS + i * 1.9) * BOB;
      const tx = c.x + sp.x;
      const ty = c.y + sp.y + bob;
      // the ultimate's second star of a letter leaves it a moment later, so each letter splits in two
      const lag = n > L && i >= L ? 0.12 : 0;
      const k = Math.max(0, Math.min(1, (ease - lag) / (1 - lag)));
      g.position.set(p.x + (tx - p.x) * k, p.y + (ty - p.y) * k);
      g.rotation = Math.sin(now / 700 + i * 2.3) * 0.35 + i;
      const born = Math.min(1, lu * 1.4);
      g.scale.set(Math.max(0.05, born * (0.6 + 0.4 * k) * (0.94 + 0.08 * Math.sin(now / 160 + i * 1.7))));
      c.placed[i] = true;
    }
  }

  private drop(key: string, c: Clump): void {
    for (const t of c.letters) t.destroy();
    for (const g of c.stars) g.destroy();
    this.clumps.delete(key);
  }

  clearAll(): void {
    for (const [key, c] of this.clumps) this.drop(key, c);
  }
}
