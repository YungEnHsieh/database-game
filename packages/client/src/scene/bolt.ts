import { Container, Sprite, type Texture } from 'pixi.js';
import type { WeaponId } from '@typewizard/shared';
import { art } from '../assets/load.js';
import { ARCANE_REF } from '../assets/arcaneArt.js';
import { FIRE_REF } from '../assets/fireArt.js';
import { FROST_REF } from '../assets/frostArt.js';
import { ARCANE_FX } from './arcaneFx.js';
import { FIRE_DENSITY, FIRE_FX } from './fireFx.js';
import { FrameLoop } from './frameLoop.js';
import { FROST_FX } from './frostFx.js';
import type { Particles } from './Particles.js';
import { vineArt } from '../assets/vineArt.js';
import { VINE_FX } from './vineFx.js';

/**
 * v2.23.4 bolt prototype. Every staff's shots — normal and ultimate — are the same bolt: a painted loop with its head
 * on the arc (turned to the flight, upright when flying left), animated in the same steps (the body looping on the
 * bolt's own clock, a few helper particles shed from the tail, a landing). What differs per staff and per shot is its
 * element (`BoltElement`): the frames, the helper pieces and the landing. Fire, the wand (arcane) and (v2.23.6) frost
 * are all drawn now; the pixel bolts (boltArt.ts) remain only as a fallback.
 */

/** A helper particle at (x, y) moving (vx, vy) for `life` ms. */
type Piece = (particles: Particles, x: number, y: number, vx: number, vy: number, life: number) => void;

/** What one staff's shot looks like. */
export interface BoltElement {
  /** The bolt's body, built once per pooled bolt. */
  build(): BoltLayer[];
  /** Trail behind a bolt whose head is at (x, y) flying at `dir`; called with the ms since the last frame. */
  trail(particles: Particles, x: number, y: number, dir: number, acc: { ms: number }, dt: number): void;
  /** Landing particles thrown out where it hit, flying at `dir`. */
  burst(particles: Particles, x: number, y: number, dir: number): void;
  /** Landing: the bolt swells and fades where it hit, or a one-shot impact loop plays there (read at each landing: /demo tunes them). */
  land: { flare: () => { ms: number; scale: number } } | { impact: () => Impact };
}

/** A one-shot landing loop: its frames, one scale for all of them (`len` world units for the `ref` px median width). */
export interface Impact {
  frames(): readonly Texture[];
  ref: number;
  len: number;
  frameMs: number;
  /** v2.23.6: played this far below the hit point (frost's crystals stand on the ground). */
  offsetY?: number;
}

/** One body layer: a display object that animates itself from a time in ms. */
export interface BoltLayer {
  view: Container;
  animate(ms: number): void;
}

/** The shared bolt: the element's body layers, each animated from the bolt's own clock. */
export class Bolt extends Container {
  private readonly layers: BoltLayer[];
  /** Each bolt starts its cycle somewhere else. */
  private readonly seed = Math.random() * 1000;

  constructor(
    readonly kind: string,
    element: BoltElement,
  ) {
    super();
    this.layers = element.build();
    for (const l of this.layers) this.addChild(l.view);
  }

  /** Head at (x, y) flying at `dir`; upright when flying left. */
  place(x: number, y: number, dir: number): void {
    this.position.set(x, y);
    this.rotation = dir;
    this.scale.set(1, Math.abs(dir) > Math.PI / 2 ? -1 : 1);
  }

  animate(now: number): void {
    for (const l of this.layers) l.animate(now + this.seed);
  }
}

/**
 * A body that is one painted loop, `c.frameMs` a frame, `c.len` long (both read every frame: /demo tunes them on pooled bolts).
 * docs/SPEC-wand-bolt-shape.md: `c.stretch` / `c.squash` (default 1) draw it longer along the flight and narrower across it.
 */
function loopBody(frames: () => readonly Texture[], ref: number, c: { len: number; frameMs: number; stretch?: number; squash?: number }): () => BoltLayer[] {
  return () => {
    const body = new FrameLoop(frames(), ref, c.len);
    return [
      {
        view: body,
        animate: (ms) => {
          body.scale.set((c.len / ref) * (c.stretch ?? 1), (c.len / ref) * (c.squash ?? 1));
          body.show(Math.floor(ms / c.frameMs));
        },
      },
    ];
  };
}

/** Shed `count` pieces alive at once over `life` ms from the tail half of a bolt `len` long. */
function shed(c: { len: number; trail: number; trailLife: number; stretch?: number; squash?: number }, density: number, piece: Piece): BoltElement['trail'] {
  return (particles, x, y, dir, acc, dt) => {
    const every = c.trailLife / (c.trail * density);
    acc.ms += dt;
    const cos = Math.cos(dir);
    const sin = Math.sin(dir);
    while (acc.ms >= every) {
      acc.ms -= every;
      // docs/SPEC-wand-bolt-shape.md: along the drawn (stretched / squashed) body
      const along = c.len * (c.stretch ?? 1) * (0.45 + Math.random() * 0.4);
      const across = (Math.random() - 0.5) * c.len * (c.squash ?? 1) * 0.3;
      const sp = 20 + Math.random() * 30;
      piece(
        particles,
        x - cos * along - sin * across,
        y - sin * along + cos * across,
        -cos * sp + (Math.random() - 0.5) * 14,
        -sin * sp - 10 - Math.random() * 10,
        c.trailLife * (0.8 + Math.random() * 0.4),
      );
    }
  };
}

/** Throw `c.burst` pieces out round the landing point, mostly away from where the bolt came from. */
function radiate(c: { burst: number; burstSpeed: number }, life: number, piece: Piece): BoltElement['burst'] {
  return (particles, x, y, dir) => {
    const n = Math.round(c.burst * FIRE_DENSITY);
    for (let i = 0; i < n; i++) {
      const a = dir + Math.PI + (i / n) * Math.PI * 2 + Math.random() * 0.5;
      const sp = c.burstSpeed * (0.5 + Math.random() * 0.7);
      piece(particles, x, y, Math.cos(a) * sp, Math.sin(a) * sp - 30, life * (0.8 + Math.random() * 0.4));
    }
  };
}

// ---------------------------------------------------------------- fire

/** Fire helpers: mostly flame fragments, a few sparks (`flameShare`). */
function firePiece(c: { trailSize: number; sparkSize: number }, flameShare: number): Piece {
  return (particles, x, y, vx, vy, life) => {
    const flame = Math.random() < flameShare;
    particles.spawn({
      x,
      y,
      vx,
      vy,
      drag: 1.4,
      gravity: flame ? -30 : 40,
      color: 0xffffff,
      life,
      size: (flame ? c.trailSize : c.sparkSize) * (0.8 + Math.random() * 0.4),
      endScale: 0.2,
      shape: flame ? 'flame' : 'ember',
      spin: flame ? 0 : (Math.random() - 0.5) * 4,
    });
  };
}

const FIRE_BOLT: BoltElement = {
  build: loopBody(() => art().fire.fireball, FIRE_REF.fireball, FIRE_FX.normal),
  trail: shed(FIRE_FX.normal, FIRE_DENSITY, firePiece(FIRE_FX.normal, 0.7)),
  burst: radiate(FIRE_FX.normal, 420, firePiece(FIRE_FX.normal, 0.67)),
  land: { flare: () => ({ ms: FIRE_FX.normal.flareMs, scale: FIRE_FX.normal.flareScale }) },
};

const FIRE_ULT: BoltElement = {
  build: loopBody(() => art().fire.fireball_ult, FIRE_REF.fireball_ult, FIRE_FX.ult),
  trail: shed(FIRE_FX.ult, FIRE_DENSITY, firePiece(FIRE_FX.ult, 0.65)),
  burst: radiate(FIRE_FX.ult, 560, firePiece(FIRE_FX.ult, 0.67)),
  land: { flare: () => ({ ms: FIRE_FX.ult.flareMs, scale: FIRE_FX.ult.flareScale }) },
};

// ---------------------------------------------------------------- wand (arcane)

/** Arcane helpers: violet shards turning slowly, with the odd mote or little star; short-lived. */
function arcanePiece(c: { shardSize: number; moteSize: number }): Piece {
  return (particles, x, y, vx, vy, life) => {
    const r = Math.random();
    const shape = r < 0.6 ? 'shard' : r < 0.85 ? 'mote' : 'twinkle';
    particles.spawn({
      x,
      y,
      vx,
      vy,
      drag: 1.8,
      color: 0xffffff,
      life,
      size: (shape === 'shard' ? c.shardSize : c.moteSize) * (0.8 + Math.random() * 0.4),
      endScale: 0.2,
      shape,
      spin: shape === 'shard' ? (Math.random() - 0.5) * 3 : 0,
    });
  };
}

const ARCANE_BOLT: BoltElement = {
  build: loopBody(() => art().arcane.bolt, ARCANE_REF.bolt, ARCANE_FX.normal),
  trail: shed(ARCANE_FX.normal, FIRE_DENSITY, arcanePiece(ARCANE_FX.normal)),
  burst: radiate(ARCANE_FX.normal, 320, arcanePiece(ARCANE_FX.normal)),
  land: { impact: () => ({ frames: () => art().arcane.impact, ref: ARCANE_REF.impact, len: ARCANE_FX.normal.impactLen, frameMs: ARCANE_FX.normal.impactMs }) },
};

const ARCANE_ULT: BoltElement = {
  build: loopBody(() => art().arcane.bolt_ult, ARCANE_REF.bolt_ult, ARCANE_FX.ult),
  trail: shed(ARCANE_FX.ult, FIRE_DENSITY, arcanePiece(ARCANE_FX.ult)),
  burst: radiate(ARCANE_FX.ult, 420, arcanePiece(ARCANE_FX.ult)),
  land: { impact: () => ({ frames: () => art().arcane.impact, ref: ARCANE_REF.impact, len: ARCANE_FX.ult.impactLen, frameMs: ARCANE_FX.ult.impactMs }) },
};

// ---------------------------------------------------------------- frost

/** Frost helpers: a few clear ice chips, turning and falling back a little; short-lived. */
function frostPiece(c: { chipSize: number }): Piece {
  return (particles, x, y, vx, vy, life) =>
    particles.spawn({
      x,
      y,
      vx,
      vy,
      drag: 1.6,
      gravity: 60,
      color: 0xffffff,
      life,
      size: c.chipSize * (0.8 + Math.random() * 0.4),
      endScale: 0.25,
      shape: 'chip',
      spin: (Math.random() - 0.5) * 4,
    });
}

const FROST_BOLT: BoltElement = {
  build: loopBody(() => art().frost.bolt, FROST_REF.bolt, FROST_FX.normal),
  trail: shed(FROST_FX.normal, FIRE_DENSITY, frostPiece(FROST_FX.normal)),
  burst: radiate(FROST_FX.normal, 360, frostPiece(FROST_FX.normal)),
  land: { impact: () => ({ frames: () => art().frost.impact, ref: FROST_REF.impact, len: FROST_FX.normal.impactLen, frameMs: FROST_FX.normal.impactMs, offsetY: FROST_FX.impactDrop }) },
};

const FROST_ULT: BoltElement = {
  build: loopBody(() => art().frost.bolt_ult, FROST_REF.bolt_ult, FROST_FX.ult),
  trail: shed(FROST_FX.ult, FIRE_DENSITY, frostPiece(FROST_FX.ult)),
  burst: radiate(FROST_FX.ult, 460, frostPiece(FROST_FX.ult)),
  land: { impact: () => ({ frames: () => art().frost.impact, ref: FROST_REF.impact, len: FROST_FX.ult.impactLen, frameMs: FROST_FX.ult.impactMs, offsetY: FROST_FX.impactDrop }) },
};

// ---------------------------------------------------------------- vine (v2.38.2)

/** Vine helpers: little leaves turning as they drift down, the odd mote of pollen. */
function vinePiece(c: { leafSize: number; pollenSize: number }): Piece {
  return (particles, x, y, vx, vy, life) => {
    const leaf = Math.random() < 0.7;
    particles.spawn({
      x,
      y,
      vx,
      vy,
      drag: 1.6,
      gravity: leaf ? 50 : -20,
      color: 0xffffff,
      life,
      size: (leaf ? c.leafSize : c.pollenSize) * (0.8 + Math.random() * 0.4),
      endScale: 0.3,
      shape: leaf ? 'leaf' : 'pollen',
      spin: leaf ? (Math.random() - 0.5) * 6 : 0,
    });
  };
}

/**
 * The seed: the magic seed turning slowly as it flies (whichever way it flies), trailing leaves and pollen; where it lands
 * it fades at once — the seed dropping into the ground, the dust and the ring are vineFx.ts's (they come with the
 * server's new layer of vine).
 */
const VINE_BOLT: BoltElement = {
  build: () => {
    const s = new Sprite(vineArt().seed);
    s.anchor.set(0.5);
    return [
      {
        view: s,
        animate: (ms) => {
          s.scale.set(VINE_FX.seed.len / Math.max(1, s.texture.height));
          s.rotation = (ms / 1000) * VINE_FX.seed.spin;
        },
      },
    ];
  },
  trail: shed(VINE_FX.seed, FIRE_DENSITY, vinePiece(VINE_FX.seed)),
  burst: radiate(VINE_FX.seed, 520, vinePiece(VINE_FX.seed)),
  land: { flare: () => ({ ms: VINE_FX.seed.fadeMs, scale: 1 }) },
};

/** Every staff's shots, normal and ultimate. v2.39.1: the vine ultimate's seeds (one at every island) are the same seed. */
export const NORMAL_BOLTS: Partial<Record<WeaponId, BoltElement>> = { fire: FIRE_BOLT, wand: ARCANE_BOLT, frost: FROST_BOLT, vine: VINE_BOLT };
export const ULT_BOLTS: Partial<Record<WeaponId, BoltElement>> = { fire: FIRE_ULT, wand: ARCANE_ULT, frost: FROST_ULT, vine: VINE_BOLT };

/** The element of a shot, or undefined when its staff still draws pixel bolts. */
export function boltElement(weapon: WeaponId, ult: boolean): BoltElement | undefined {
  return (ult ? ULT_BOLTS : NORMAL_BOLTS)[weapon];
}
