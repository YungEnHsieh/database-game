/**
 * The thunder staff's two effects, one layer of the world.
 *
 * - `chain()` (v2.36.2) — the normal attack: a jagged bolt from the caster's staff tip to the target, re-drawn every
 *   `jitterMs` (it flickers), gone in about 0.2 s; sparks at the tip, a spark burst and little left-over arcs where it
 *   lands, a light shake. It can jump on to further targets (`jumps`, `jumpRange`), off by default: the server hurts one
 *   target only.
 * - the ultimate (v2.38, docs/SPEC-v2.38.md): the server marks the enemy and strikes them `markMs` later wherever they are
 *   (ult.markMs), and this draws it as a state machine per shot: `lock` (storm clouds close in over the top of the screen,
 *   the screen darkens, the thunder eye opens over the target, a big strike circle under their feet) → `track` (eye and
 *   circle follow the target with a lag, the circle shrinks onto their feet as a countdown, leaders grow down from the eye
 *   a step at a time, the target charges up) → `final` (the leaders reach the head, arcs rise to meet them, the rest of the
 *   screen goes darker and the background holds still) → `strike` (the main bolt from above the screen, hit stop, a
 *   full-screen flash with the target as a dark silhouette, the burst, a shock ring, sparks, a strong shake and a short
 *   zoom; a faint afterimage of the bolt) → `fade` (arcs and the circle fade, the eye closes, the clouds go, the light and
 *   the background come back). lock / track / final follow the server's clock (launchAt → arriveAt), so the strike is
 *   drawn when the server's result arrives.
 *
 * Every glow is additive (`blendMode = 'add'`); the clouds, dust and the dark veil blend normally. Sprites, Graphics and
 * sparks are pooled and given back when an effect ends; `clearAll()` drops everything (room change).
 */
import { CanvasSource, Container, Graphics, RenderTexture, Sprite, Texture } from 'pixi.js';
import { starRenderer } from './starFlow.js';
import { WORLD_H, WORLD_W, type Island, type Shot } from '@typewizard/shared';
import { thunderArt } from '../assets/thunderArt.js';
import { SIZES } from '../theme.js';
import { GROUND_S, groundBand } from './feetRing.js';
import { Phases, SparkPool, SpritePool, easeIn, easeOut, lerp } from './fxKit.js';
import { boltPath, lightning, type BranchOptions, type Lightning, type PathOptions } from './lightningPath.js';

/** Line widths of the three layers (world units). */
interface Widths {
  glow: number;
  main: number;
  core: number;
}

type Range = readonly [number, number];

/** The ultimate's phase lengths (ms); /demo's tuner changes them live (docs/SPEC-demo-workbench.md §1.5). */
export interface UltPhases {
  lock: number;
  /** Only on /demo (its fake server marks for lock + track + final = the live 2000); a real match tracks for whatever the server's markMs leaves. */
  track: number;
  final: number;
  /** The main bolt on screen. */
  strike: number;
  /** Its faint afterimage after it. */
  afterimage: number;
  fade: number;
}

/** Every number of both effects. Times in ms, sizes in world units (the world is 1600 × 900). */
export const THUNDER_FX = {
  color: {
    /** Near-white core. */
    core: 0xfffde7,
    /** Lightning yellow. */
    main: 0xffe66d,
    /** Golden outer glow (drawn see-through). */
    glow: 0xffb300,
    glowAlpha: 0.35,
    mainAlpha: 0.95,
  },
  chain: {
    lifeMs: 200,
    /** Fully bright this long, then it fades fast. */
    fullMs: 40,
    /** A new path this often (the flicker). */
    jitterMs: 50,
    /** v2.39.1: a shop trail's afterglow is laid at this share of `lifeMs` (the bolt about to go), in its last shape. */
    trailAt: 0.75,
    /**
     * v2.38.2: the main path reads clearly as the one going to the target — nearly straight (a slight tremble, no big
     * zigzag that looks like a fork), thicker and brighter; the branches keep the old jagged look (their own `path`, the
     * old main path's 1.3× roughness) but thinner, see-through, leaning well away from it and drawn under it.
     */
    width: { glow: 13, main: 3.5, core: 1.6 } as Widths,
    path: { roughness: 0.07, minSeg: 9, decay: 0.55 } as PathOptions,
    branches: { count: [2, 4], length: [0.14, 0.3], angle: [0.5, 0.95], path: { roughness: 0.208, minSeg: 7.2 } } as BranchOptions,
    /** Branch width as a share of the main path's, and the branches' opacity. */
    branchWidth: 0.4,
    branchAlpha: 0.6,
    /** Jumps on to further targets after the first (0 = none: the server hurts one target only). */
    jumps: 0,
    /** Furthest a jump reaches. */
    jumpRange: 360,
    /** Each jump starts this much later than the one before. */
    jumpDelayMs: 45,
    tipSparks: 7,
    hitSparks: 14,
    hitBurst: { size: 80, ms: 180 },
    /** Little arcs left where it struck. */
    arcs: { count: 3, ms: 280, radius: 26, jitterMs: 60, width: { glow: 5, main: 1.8, core: 0.8 } as Widths },
    shake: { px: 2, ms: 120 },
  },
  /** v2.38 the ultimate: tracking, then the great strike. */
  ult: {
    phases: { lock: 400, track: 1300, final: 300, strike: 240, afterimage: 200, fade: 600 } as UltPhases,
    /** How fast the eye catches up with the target (per second; higher = less lag). The circle sits on the feet, no lag. */
    trackLag: 5,
    dim: {
      color: 0x04060e,
      /** Veil alpha at the end of each phase (it rises through them). */
      lock: 0.3,
      track: 0.5,
      final: 0.74,
      /**
       * The target stays lit inside this radius (v2.38.1: a pool of light on the ground round its feet, flattened like the
       * island surface, plus the wizard itself)…
       */
      hole: 90,
      /** v2.38.1: half the width of the lit column over the wizard (capped by the pool), and how far above the head it reaches. */
      body: 50,
      bodyTop: 26,
      /** v2.38.1: the veil's soft edge (world units of blur): at least `soft`, the pool `softPerR` of its radius (softer when wide). */
      soft: 18,
      softPerR: 0.2,
      /**
       * …reached in two focuses (ms from the cast): from `from` it closes to `hole`, opens to `spread`, closes to `hole`
       * again (fast; closing a touch faster than opening, for a feel of inertia), then stays at `hole` until the strike.
       * Squeezed to fit a shorter mark. v2.38.2: the third focus just before the strike is gone, and the first close starts
       * wider (900 → 1300: from nearly the whole screen) and takes longer (`firstCloseMs`, 270 → 650, out of the wait).
       */
      focus: {
        from: 1300,
        spread: 380,
        firstCloseMs: 650,
        closeMs: 270,
        openMs: 320,
      },
    },
    clouds: {
      /** Clouds across the top of the screen (the four of the sheet, repeated, random size, flipped at random). */
      /** Off for now (the owner's call); true brings them back. Their inner flashes go with them. */
      show: false,
      count: 12,
      /** Their centres' height band. */
      y: [-30, 60] as Range,
      scale: [0.85, 1.45] as Range,
      /** A cloud's width at scale 1. */
      size: 300,
      /** How far off its side (left half: the left edge, right half: the right) each starts. */
      from: 950,
      /** Share of lock + track + final they take to close in (slowly, for the mood). */
      gather: 0.9,
      /** Flashes inside the clouds per second, from the start of the track to its end. */
      flashPerSec: [0.8, 7] as Range,
      flashMs: 110,
    },
    /** The thunder eye. Off for now (the owner's call): the leaders still start from where it would be. */
    eye: { show: false, y: 70, w: 170, h: 58, pulse: 0.12 },
    circle: {
      /** Diameter when it appears, and when it has closed in on the feet. */
      /** Off for now (the owner's call); true brings it back. */
      show: false,
      big: 440,
      small: 190,
      squash: 0.42,
      /** Turns per second, from the lock to the strike. */
      spin: [0.35, 2.2] as Range,
    },
    leader: {
      /** Off for now (the owner's call): they still grow unseen, so the final's rising arcs know where to reach. */
      show: false,
      count: [2, 3] as Range,
      width: { glow: 6, main: 1.8, core: 0.8 } as Widths,
      alpha: 0.55,
      /** One step's length, its random turn (radians), and the pause after each step (ms). */
      seg: 30,
      turn: 0.55,
      pauseMs: [50, 140] as Range,
      /** Through the track the tips stop this far above the head; in the final they come down to `finalGap`. */
      stopAbove: 60,
      finalGap: 18,
      /** A step sometimes leaves a short stub branch. */
      branchChance: 0.25,
    },
    /** Arcs rising from the head to meet the leaders (final). */
    upArcs: { count: [2, 3] as Range, jitterMs: 60, width: { glow: 5, main: 1.5, core: 0.7 } as Widths },
    /** The target charging up (0 → 1 over the track). */
    charge: {
      /** Little arcs on the body per second. */
      arcsPerSec: [1, 16] as Range,
      /** Dust and stones rising off the ground per second. */
      dustPerSec: [3, 22] as Range,
      /** The figure's random shake (world px). */
      jitter: [0, 2.2] as Range,
      /** The outline glow (PlayerView): alpha, flicker speed (Hz), blur, size. */
      glow: { alpha: [0.15, 0.85] as Range, flickerHz: [2, 16] as Range, blur: 7, scale: 1.07 },
      /** The blinking light on the staff tip. */
      tip: [14, 34] as Range,
    },
    strike: {
      /** The bolt starts above the screen (world y < 0). */
      topY: -360,
      /** At least 4 × the chain's. */
      width: { glow: 48, main: 12, core: 5 } as Widths,
      path: { roughness: 0.12, minSeg: 12 } as PathOptions,
      branches: { count: [8, 12], length: [0.1, 0.32], angle: [0.3, 1.0] } as BranchOptions,
      branchWidth: 0.45,
      jitterMs: 50,
      afterimageAlpha: 0.25,
      /** Frames the whole scene holds when it lands (60 fps frames). */
      hitStopFrames: 3,
      flashAlpha: 0.85,
      /** The flash, and the target drawn dark while it lasts. */
      flashMs: 320,
      burstSize: 420,
      burstMs: 450,
      ringRadius: 300,
      ringMs: 560,
      ringWidth: 16,
      sparks: 100,
      sparkSpeed: [280, 720] as Range,
      sparkLife: [450, 900] as Range,
      shake: { px: 12, ms: 480 },
      /** A short zoom on the target that springs back. */
      zoom: { amount: 0.07, ms: 360 },
    },
    groundArcs: { count: 4, jitterMs: 70, width: { glow: 7, main: 2.4, core: 1 } as Widths },
  },
  /** Additive sparks shared by both effects; dust is a separate, normally blended pool. */
  pool: 300,
  dustPool: 120,
};


type P = { x: number; y: number };

/** Where a wizard is drawn (world units): its x, feet, top of the hat, and staff tip (null: no tip). */
export interface UltTarget {
  x: number;
  feet: number;
  head: number;
  tip: P | null;
}

/** What the ultimate needs from the scene each frame. */
export interface UltScene {
  shots: readonly Shot[];
  /** The wizard `pid` as drawn now, or null (not shown / dead). */
  wizard(pid: string): UltTarget | null;
  island(id: number): Island | undefined;
}

interface Chain {
  g: Graphics;
  age: number;
  /** ms until the next new path. */
  regen: number;
  /** Still waiting to start (a jump). */
  delay: number;
  from: P;
  to: P;
  /** The live start (the staff tip as it moves), else `from`. */
  src: ((out: P) => P | null) | null;
  first: boolean;
  /** v2.39.1: the shooter's trail cosmetic colour (null: none), the lightning last drawn, whether its afterglow was laid. */
  trail: number | null;
  last: Lightning | null;
  glowed: boolean;
}

interface Arcs {
  g: Graphics;
  x: number;
  y: number;
  rx: number;
  ry: number;
  age: number;
  ms: number;
  regen: number;
  count: number;
  width: Widths;
  jitterMs: number;
}

interface Pop {
  s: Sprite;
  age: number;
  ms: number;
  /** Size (the texture's longer side) at start and end, world units. */
  from: number;
  to: number;
}

interface Ring {
  g: Graphics;
  x: number;
  y: number;
  age: number;
}

interface Cloud {
  s: Sprite;
  k: number;
  homeX: number;
  homeY: number;
  /** Where it comes from (off one side). */
  fromX: number;
  size: number;
  flip: number;
  drift: number;
}

/** A leader: a path growing down from the eye, kept relative to the eye (it moves with it). */
interface Leader {
  pts: number[];
  stubs: number[][];
  wait: number;
}

type UltPhase = 'lock' | 'track' | 'final' | 'strike' | 'fade';

interface Storm {
  shotId: number;
  pid: string;
  /** v2.39.1: the caster's trail cosmetic colour (null: none): an afterglow along the strike's bolt. */
  trail: number | null;
  markPid: string | null;
  island: number;
  launchAt: number;
  arriveAt: number;
  ph: Phases<UltPhase>;
  /** The phase's progress (0..1). */
  u: number;
  /** 0..1 how far through lock + track + final (for the rising numbers). */
  build: number;
  charge: number;
  dark: number;
  /** ms since its shot left the room with no strike (it fades after a while). */
  gone: number;
  /** The target now, and the eye / circle following it. */
  t: UltTarget;
  ex: number;
  cx: number;
  cy: number;
  clouds: Cloud[];
  cloudFlash: Sprite;
  cloudFlashLeft: number;
  eye: Sprite;
  circleWrap: Container;
  circle: Sprite;
  tipGlow: Sprite;
  leaders: Leader[];
  leaderG: Graphics;
  upG: Graphics;
  upRegen: number;
  boltG: Graphics;
  bolt: Lightning | null;
  boltRegen: number;
  groundG: Graphics;
  groundRegen: number;
  arcAcc: number;
  dustAcc: number;
  flashLeft: number;
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

/**
 * v2.38: the spotlight's radius `t` ms after the cast of a mark lasting `total` ms (dim.focus): close, open, close, then
 * it waits at the hole until the strike (v2.38.2: no third focus). Closing eases out (fast, then settling), opening eases
 * in and out.
 */
function holeRadius(t: number, total: number): number {
  const d = THUNDER_FX.ult.dim;
  const f = d.focus;
  const first = f.firstCloseMs + f.openMs + f.closeMs;
  // Too short for the focuses: squeezed in proportion.
  const k = Math.min(1, total / Math.max(1, first));
  const close = (u: number) => 1 - (1 - u) ** 3;
  const open = (u: number) => u * u * (3 - 2 * u);
  const seg = (at: number, ms: number) => Math.max(0, Math.min(1, (t - at) / Math.max(1, ms * k)));
  const c1 = f.firstCloseMs * k;
  const o1 = f.openMs * k;
  if (t < c1) return lerp(f.from, d.hole, close(seg(0, f.firstCloseMs)));
  if (t < c1 + o1) return lerp(d.hole, f.spread, open(seg(c1, f.openMs)));
  if (t < first * k) return lerp(f.spread, d.hole, close(seg(c1 + o1, f.closeMs)));
  return d.hole;
}
/** v2.38.1: the veil canvas's resolution (canvas pixels per world unit); the blur and the smooth scaling hide it. */
const VEIL_RES = 0.25;
const rndR = (r: Range) => rnd(r[0], r[1]);
const rndI = (r: Range) => r[0] + Math.floor(Math.random() * (r[1] - r[0] + 1));

/**
 * docs/SPEC-star-flow-gpu.md §4: a filled ellipse (`rx` × `ry` px) blurred by `blur` px, as a picture to rub out of the veil. Painted
 * once per shape — the ellipse's proportions and how soft it is against its size, in coarse steps — at a fixed size; the caller
 * scales it to the size asked (`rx`, `ry` here are the picture's own), so a pool closing in or a wizard bobbing paints nothing new.
 */
const SOFT_REF = 96;
const softCache = new Map<string, { texture: Texture; rx: number; ry: number }>();
function softEllipse(rx: number, ry: number, blur: number): { texture: Texture; rx: number; ry: number } {
  const big = Math.max(rx, ry, 1);
  // proportions and softness to 1 part in 32 (the picture is scaled to the exact size: only the blur's shape is that coarse)
  const q = (v: number) => Math.max(1, Math.round((v / big) * 32));
  const key = `${q(rx)}:${q(ry)}:${q(blur)}`;
  let hit = softCache.get(key);
  if (!hit) {
    const w = (q(rx) / 32) * SOFT_REF;
    const h = (q(ry) / 32) * SOFT_REF;
    const b = (q(blur) / 32) * SOFT_REF;
    const pad = Math.ceil(b * 3);
    const c = document.createElement('canvas');
    c.width = Math.ceil(2 * (w + pad));
    c.height = Math.ceil(2 * (h + pad));
    const g = c.getContext('2d')!;
    g.filter = `blur(${b}px)`;
    g.beginPath();
    g.ellipse(c.width / 2, c.height / 2, w, h, 0, 0, Math.PI * 2);
    g.fill();
    softCache.set(key, (hit = { texture: new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear' }) }), rx: w, ry: h }));
  }
  return hit;
}

export class ThunderFx extends Container {
  /** The veil off the world's edges (the shake and zoom can show them); the world itself is `veilSprite`. */
  private readonly veil = new Graphics();
  /**
   * v2.38.1: the veil over the world at a low resolution, with the lights cut out. docs/SPEC-star-flow-gpu.md §4: put together by
   * the GPU each frame it shows (a white picture, each light a soft ellipse rubbed out of it; it was painted on a canvas with blurs
   * and uploaded every frame).
   */
  private readonly veilTexture = RenderTexture.create({ width: Math.ceil(WORLD_W * VEIL_RES), height: Math.ceil(WORLD_H * VEIL_RES), resolution: 1, scaleMode: 'linear' });
  private readonly veilHoles = new Container();
  private readonly veilSprite: Sprite;
  private readonly cloudLayer = new Container();
  private readonly dust = new SparkPool(THUNDER_FX.dustPool, 'normal');
  private readonly circleLayer = new Container();
  private readonly lineLayer = new Container();
  private readonly popLayer = new Container();
  private readonly sparks = new SparkPool(THUNDER_FX.pool);
  private readonly flashG = new Graphics();
  private readonly cloudPool = new SpritePool(this.cloudLayer, 'normal');
  private readonly glowPool = new SpritePool(this.popLayer, 'add');
  private readonly spareG: Graphics[] = [];
  private chains: Chain[] = [];
  private arcs: Arcs[] = [];
  private pops: Pop[] = [];
  private rings: Ring[] = [];
  private storms: Storm[] = [];
  private flashLeft = 0;
  /** The server clock of the current frame. */
  private lastNow = 0;
  private readonly tmp: P = { x: 0, y: 0 };

  /**
   * `fx`: the scene's screen shake (px, ms), hit stop (ms) and zoom (on a world point, by `amount`, over ms); v2.39.1
   * `afterglow`: the shop trail laid along a bolt's main path (x, y, … from the staff to the target) as it fades.
   */
  constructor(
    private readonly fx: {
      shake: (px: number, ms: number) => void;
      hitStop: (ms: number) => void;
      zoom: (x: number, y: number, amount: number, ms: number) => void;
      afterglow?: (l: Lightning, color: number, ult: boolean, width: { glow: number; main: number }, branchK: number, branchAlpha: number) => void;
    },
  ) {
    super();
    this.veil.visible = false;
    this.veilSprite = new Sprite(this.veilTexture);
    this.veilSprite.scale.set(1 / VEIL_RES);
    this.veilSprite.visible = false;
    this.drawBounds(WORLD_W, WORLD_H);
    this.flashG.blendMode = 'add';
    this.flashG.alpha = 0;
    this.flashG.visible = false;
    this.circleLayer.blendMode = 'add';
    this.addChild(this.veil, this.veilSprite, this.cloudLayer, this.dust, this.circleLayer, this.lineLayer, this.popLayer, this.sparks, this.flashG);
    thunderArt(); // starts loading the painted files
  }

  /** The veil's frame round the world and the flash, for a world of `w` × `h` units (tinted live: drawVeil, update). */
  private drawBounds(w: number, h: number): void {
    const M = 4000;
    this.veil.clear().rect(-M, -M, w + 2 * M, h + 2 * M).fill(0xffffff).rect(0, 0, w, h).cut();
    this.flashG.clear().rect(-M, -M, w + 2 * M, h + 2 * M).fill(0xffffff);
  }

  /**
   * docs/SPEC-mobile-playable.md §1.4 fit B: the world as drawn is `w` × `h` units (WORLD_W × WORLD_H otherwise) — the veil
   * covers that (its low-resolution picture is resized, once per layout change).
   */
  setWorldSize(w: number, h: number): void {
    const tw = Math.ceil(w * VEIL_RES);
    const th = Math.ceil(h * VEIL_RES);
    if (tw === this.veilTexture.width && th === this.veilTexture.height) return;
    this.veilTexture.resize(tw, th);
    this.drawBounds(w, h);
  }

  // ---------- read by the scene ----------

  /** v2.38: how charged `pid` is by a strike coming for them (0..1, for the outline glow and the shake). */
  chargeOf(pid: string): number {
    let k = 0;
    for (const s of this.storms) if (s.markPid === pid) k = Math.max(k, s.charge);
    return k;
  }

  /** v2.38: `pid` is drawn as a dark silhouette (in the strike's flash). */
  darkOf(pid: string): boolean {
    return this.storms.some((s) => s.markPid === pid && s.flashLeft > 0);
  }

  /** v2.38: the background holds still (an ultimate in its final lock, strike or afterimage). */
  get freeze(): boolean {
    return this.storms.some((s) => s.ph.phase === 'final' || s.ph.phase === 'strike');
  }

  // ---------- pooled Graphics ----------

  private takeG(): Graphics {
    let g = this.spareG.pop();
    if (!g) {
      g = new Graphics();
      g.blendMode = 'add';
      this.lineLayer.addChild(g);
    }
    g.clear();
    g.visible = true;
    g.alpha = 1;
    return g;
  }

  private giveG(g: Graphics): void {
    g.clear();
    g.visible = false;
    this.spareG.push(g);
  }

  /**
   * Draws a bolt in three layers (glow → main → core): every glow first so the cores stay on top. v2.38.2: with
   * `branchAlpha` the branches are see-through and drawn whole under the main path (the normal attack's chain).
   */
  private drawBolt(g: Graphics, l: Lightning, w: Widths, branchK: number, alpha = 1, branchAlpha?: number): void {
    const c = THUNDER_FX.color;
    const layers: [keyof Widths, number, number][] = [
      ['glow', c.glow, c.glowAlpha],
      ['main', c.main, c.mainAlpha],
      ['core', c.core, 1],
    ];
    if (branchAlpha !== undefined) {
      for (const [k, color, a] of layers) for (const b of l.branches) g.poly(b, false).stroke({ width: w[k] * branchK, color, alpha: a * alpha * branchAlpha, cap: 'round', join: 'round' });
      for (const [k, color, a] of layers) g.poly(l.main, false).stroke({ width: w[k], color, alpha: a * alpha, cap: 'round', join: 'round' });
      return;
    }
    for (const [k, color, a] of layers) {
      for (const b of l.branches) g.poly(b, false).stroke({ width: w[k] * branchK, color, alpha: a * alpha, cap: 'round', join: 'round' });
      g.poly(l.main, false).stroke({ width: w[k], color, alpha: a * alpha, cap: 'round', join: 'round' });
    }
  }

  // ---------- normal attack: the chain ----------

  /**
   * The normal attack lands: a bolt from `from` (`src`: the live staff tip, re-read at every new path) to `to`, then
   * `jumps` more to the nearest of `others` within `jumpRange`.
   */
  chain(from: P, to: P, src: ((out: P) => P | null) | null = null, others: readonly P[] = [], trail: number | null = null): void {
    const o = THUNDER_FX.chain;
    this.chains.push({ g: this.takeG(), age: 0, regen: 0, delay: 0, from: { ...from }, to: { ...to }, src, first: true, trail, last: null, glowed: false });
    let at = to;
    const used = new Set<P>();
    for (let k = 1; k <= o.jumps; k++) {
      let best: P | null = null;
      let bd = o.jumpRange;
      for (const p of others) {
        if (used.has(p)) continue;
        const d = Math.hypot(p.x - at.x, p.y - at.y);
        if (d > 1 && d <= bd) {
          bd = d;
          best = p;
        }
      }
      if (!best) break;
      used.add(best);
      this.chains.push({ g: this.takeG(), age: 0, regen: 0, delay: k * o.jumpDelayMs, from: { ...at }, to: { ...best }, src: null, first: false, trail, last: null, glowed: false });
      at = best;
    }
  }

  /** A chain link starts: sparks at its start (the staff tip), the burst, sparks and arcs where it lands, a light shake. */
  private chainStart(c: Chain): void {
    const o = THUNDER_FX.chain;
    const t = thunderArt();
    const col = THUNDER_FX.color;
    if (c.first) {
      for (let n = 0; n < o.tipSparks; n++) {
        const a = Math.random() * Math.PI * 2;
        const sp = rnd(60, 180);
        this.sparks.spawn({ x: c.from.x, y: c.from.y, texture: t.streak, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: rnd(160, 280), size: rnd(5, 9), stretch: 2.4, align: true, drag: 3, color: n % 2 ? col.main : col.core });
      }
      this.pop(t.glow, c.from.x, c.from.y, 26, 40, 140);
      this.fx.shake(o.shake.px, o.shake.ms);
    }
    this.pop(t.spark, c.to.x, c.to.y, o.hitBurst.size * 0.5, o.hitBurst.size, o.hitBurst.ms);
    // Sparks thrown away from where the bolt came from.
    const back = Math.atan2(c.from.y - c.to.y, c.from.x - c.to.x) + Math.PI;
    for (let n = 0; n < o.hitSparks; n++) {
      const a = back + (Math.random() - 0.5) * Math.PI * 1.6;
      const sp = rnd(120, 320);
      this.sparks.spawn({ x: c.to.x, y: c.to.y, texture: t.streak, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40, gravity: 420, drag: 1.5, life: rnd(220, 420), size: rnd(6, 11), stretch: 2.6, align: true, color: n % 3 ? col.main : col.core });
    }
    this.addArcs(c.to.x, c.to.y, o.arcs.radius, o.arcs.radius * 0.8, o.arcs.ms, o.arcs.count, o.arcs.width, o.arcs.jitterMs);
  }

  private updateChains(dt: number): void {
    const o = THUNDER_FX.chain;
    this.chains = this.chains.filter((c) => {
      if (c.delay > 0) {
        c.delay -= dt;
        if (c.delay > 0) return true;
      }
      if (c.age === 0) this.chainStart(c);
      c.age += dt;
      if (c.age >= o.lifeMs) {
        this.giveG(c.g);
        return false;
      }
      c.regen -= dt;
      // v2.39.1: once its trail afterglow is laid, the bolt keeps that shape while it fades (they must line up).
      if (c.regen <= 0 && !c.glowed) {
        c.regen = o.jitterMs;
        const s = c.src?.(this.tmp) ?? c.from;
        c.g.clear();
        const l = lightning(s.x, s.y, c.to.x, c.to.y, o.path, o.branches);
        c.last = l;
        this.drawBolt(c.g, l, o.width, o.branchWidth, 1, o.branchAlpha);
      }
      // v2.39.1: as the bolt is about to go (`trailAt` of its life), the shooter's trail is left glowing in its shape.
      if (!c.glowed && c.age >= o.lifeMs * o.trailAt && c.trail !== null && c.last) {
        c.glowed = true;
        this.fx.afterglow?.(c.last, c.trail, false, o.width, o.branchWidth, o.branchAlpha);
      }
      // On at once, then a fast fade.
      const u = Math.max(0, (c.age - o.fullMs) / (o.lifeMs - o.fullMs));
      c.g.alpha = 1 - u * u * (3 - 2 * u);
      return true;
    });
  }

  // ---------- small shared pieces ----------

  /** Little arcs crawling inside an ellipse, re-drawn every `jitterMs`, fading over `ms`. */
  private addArcs(x: number, y: number, rx: number, ry: number, ms: number, count: number, width: Widths, jitterMs: number): void {
    this.arcs.push({ g: this.takeG(), x, y, rx, ry, age: 0, ms, regen: 0, count, width, jitterMs });
  }

  private drawArcs(g: Graphics, x: number, y: number, rx: number, ry: number, count: number, w: Widths): void {
    g.clear();
    for (let k = 0; k < count; k++) {
      const a = Math.random() * Math.PI * 2;
      const b = a + rnd(0.5, 1.4) * (Math.random() < 0.5 ? -1 : 1);
      const r0 = rnd(0.3, 1);
      const r1 = rnd(0.3, 1);
      const l = lightning(x + Math.cos(a) * rx * r0, y + Math.sin(a) * ry * r0, x + Math.cos(b) * rx * r1, y + Math.sin(b) * ry * r1, { roughness: 0.35, minSeg: 5 }, { count: [0, 1], length: [0.2, 0.4], angle: [0.4, 1] });
      this.drawBolt(g, l, w, 0.6);
    }
  }

  private updateArcs(dt: number): void {
    this.arcs = this.arcs.filter((a) => {
      a.age += dt;
      if (a.age >= a.ms) {
        this.giveG(a.g);
        return false;
      }
      a.regen -= dt;
      if (a.regen <= 0) {
        a.regen = a.jitterMs;
        this.drawArcs(a.g, a.x, a.y, a.rx, a.ry, a.count, a.width);
      }
      a.g.alpha = 1 - a.age / a.ms;
      return true;
    });
  }

  /** An additive sprite growing from `from` to `to` (world units) and fading out over `ms`. */
  private pop(texture: Sprite['texture'], x: number, y: number, from: number, to: number, ms: number): void {
    const s = this.glowPool.take(texture);
    s.position.set(x, y);
    s.rotation = Math.random() * Math.PI * 2;
    this.pops.push({ s, age: 0, ms, from, to });
  }

  private updatePops(dt: number): void {
    this.pops = this.pops.filter((p) => {
      p.age += dt;
      const u = p.age / p.ms;
      if (u >= 1) {
        this.glowPool.give(p.s);
        return false;
      }
      const tex = p.s.texture;
      p.s.scale.set(lerp(p.from, p.to, easeOut(u)) / Math.max(1, tex.width, tex.height));
      p.s.alpha = u < 0.3 ? 1 : 1 - (u - 0.3) / 0.7;
      return true;
    });
  }

  private updateRings(dt: number): void {
    const b = THUNDER_FX.ult.strike;
    const col = THUNDER_FX.color;
    this.rings = this.rings.filter((r) => {
      r.age += dt;
      const u = r.age / b.ringMs;
      if (u >= 1) {
        this.giveG(r.g);
        return false;
      }
      const rad = b.ringRadius * easeOut(u);
      const w = b.ringWidth * (1 - u) + 1;
      // A flat ring lying on the ground (v2.38.1: the island plane, thinner at the front and back), a wide gold glow
      // under a thin bright edge.
      r.g.clear();
      groundBand(r.g, rad, rad * GROUND_S, r.y, w * 2.4, { color: col.glow, alpha: 0.4 }, 1, 0, r.x);
      groundBand(r.g, rad, rad * GROUND_S, r.y, w, { color: col.core, alpha: 0.9 }, 1, 0, r.x);
      r.g.alpha = 1 - u;
      return true;
    });
  }

  // ---------- ultimate ----------

  /** Where the ultimate is aimed now: the marked wizard as drawn, else the island it falls on. */
  private targetOf(s: Pick<Storm, 'markPid' | 'island'>, scene: UltScene): UltTarget | null {
    const w = s.markPid ? scene.wizard(s.markPid) : null;
    if (w) return w;
    const i = scene.island(s.island);
    if (!i) return null;
    const feet = i.y + SIZES.wizardFeetY;
    return { x: i.x, feet, head: feet - 70, tip: null };
  }

  private makeStorm(shot: Pick<Shot, 'id' | 'pid' | 'to' | 'launchAt' | 'arriveAt'> & { markPid?: string }, t: UltTarget): Storm {
    const o = THUNDER_FX.ult;
    const art = thunderArt();
    // Clouds across the top, the sheet's four repeated, random size and flip; each starts off the side it is on.
    const clouds: Cloud[] = [];
    for (let k = 0; o.clouds.show && k < o.clouds.count; k++) {
      const homeX = -80 + ((WORLD_W + 160) * (k + rnd(0.2, 0.8))) / o.clouds.count;
      const tex = Math.floor(Math.random() * 4);
      const s = this.cloudPool.take(art.clouds[tex % art.clouds.length]!);
      clouds.push({ s, k: tex, homeX, homeY: rndR(o.clouds.y), fromX: homeX + (homeX < WORLD_W / 2 ? -o.clouds.from : o.clouds.from), size: o.clouds.size * rndR(o.clouds.scale), flip: Math.random() < 0.5 ? -1 : 1, drift: rnd(0, Math.PI * 2) });
      s.alpha = 0;
    }
    // Nearest to the middle of the screen on top (drawn last).
    clouds.sort((a, b) => Math.abs(b.homeX - WORLD_W / 2) - Math.abs(a.homeX - WORLD_W / 2));
    for (const c of clouds) this.cloudLayer.addChild(c.s);
    const circleWrap = new Container();
    const circle = this.glowPool.take(art.circle);
    this.popLayer.removeChild(circle);
    circleWrap.addChild(circle);
    this.circleLayer.addChild(circleWrap);
    circleWrap.alpha = 0;
    const eye = this.glowPool.take(art.eye);
    eye.alpha = 0;
    const tipGlow = this.glowPool.take(art.glow);
    tipGlow.alpha = 0;
    tipGlow.tint = THUNDER_FX.color.main;
    const cloudFlash = this.glowPool.take(art.glow);
    cloudFlash.alpha = 0;
    cloudFlash.tint = THUNDER_FX.color.main;
    const s: Storm = {
      shotId: shot.id,
      trail: null,
      pid: shot.pid,
      markPid: shot.markPid ?? null,
      island: shot.to,
      launchAt: shot.launchAt,
      arriveAt: shot.arriveAt,
      ph: new Phases<UltPhase>('lock'),
      u: 0,
      build: 0,
      charge: 0,
      dark: 0,
      gone: 0,
      t,
      ex: t.x,
      cx: t.x,
      cy: t.feet,
      clouds,
      cloudFlash,
      cloudFlashLeft: 0,
      eye,
      circleWrap,
      circle,
      tipGlow,
      leaders: Array.from({ length: rndI(o.leader.count) }, () => ({ pts: [0, 0], stubs: [], wait: rndR(o.leader.pauseMs) })),
      leaderG: this.takeG(),
      upG: this.takeG(),
      upRegen: 0,
      boltG: this.takeG(),
      bolt: null,
      boltRegen: 0,
      groundG: this.takeG(),
      groundRegen: 0,
      arcAcc: 0,
      dustAcc: 0,
      flashLeft: 0,
    };
    this.storms.push(s);
    return s;
  }

  private dropStorm(s: Storm): void {
    for (const c of s.clouds) this.cloudPool.give(c.s);
    s.circleWrap.removeChild(s.circle);
    this.popLayer.addChild(s.circle);
    this.glowPool.give(s.circle);
    s.circleWrap.destroy();
    for (const sp of [s.eye, s.tipGlow, s.cloudFlash]) this.glowPool.give(sp);
    for (const g of [s.leaderG, s.upG, s.boltG, s.groundG]) this.giveG(g);
    this.storms = this.storms.filter((x) => x !== s);
  }

  /**
   * v2.38: a thunder ultimate landed on `island` (hit, blocked or dodged): the strike. Matched to the caster's storm still
   * waiting for it; one is made on the spot if there is none (e.g. joined after it was cast).
   */
  strike(pid: string, island: Island, scene: UltScene, victimId?: string, trail: number | null = null): void {
    let s = this.storms.find((x) => x.pid === pid && x.ph.phase !== 'strike' && x.ph.phase !== 'fade');
    if (!s) {
      const feet = island.y + SIZES.wizardFeetY;
      s = this.makeStorm({ id: -1, pid, to: island.id, launchAt: 0, arriveAt: 0, ...(victimId ? { markPid: victimId } : {}) }, { x: island.x, feet, head: feet - 70, tip: null });
      s.dark = THUNDER_FX.ult.dim.track;
    }
    // The strike lands where the server says: the marked wizard's island now.
    s.island = island.id;
    s.trail = trail;
    const t = this.targetOf(s, scene) ?? s.t;
    s.t = t;
    s.ex = t.x;
    s.cx = t.x;
    s.cy = t.feet;
    s.ph.go('strike');
    s.u = 0;
    s.charge = 1;
    s.leaderG.clear();
    s.upG.clear();
    s.boltRegen = 0;
    this.blast(s);
  }

  private blast(s: Storm): void {
    const o = THUNDER_FX.ult.strike;
    const col = THUNDER_FX.color;
    const art = thunderArt();
    const y = (s.t.feet + s.t.head) / 2;
    this.flashLeft = o.flashMs;
    s.flashLeft = o.flashMs;
    this.pop(art.burst, s.t.x, y, o.burstSize * 0.25, o.burstSize, o.burstMs);
    this.pop(art.glow, s.t.x, y, 60, o.burstSize * 0.8, o.burstMs * 0.8);
    this.rings.push({ g: this.takeG(), x: s.t.x, y: s.t.feet, age: 0 });
    for (let n = 0; n < o.sparks; n++) {
      const a = Math.random() * Math.PI * 2;
      const sp = rndR(o.sparkSpeed);
      const big = n % 5 === 0;
      this.sparks.spawn({
        x: s.t.x,
        y,
        texture: big ? art.spark : art.streak,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp * 0.7 - 120,
        gravity: 600,
        drag: 1.4,
        life: rndR(o.sparkLife),
        size: big ? rnd(18, 28) : rnd(8, 15),
        stretch: big ? 1 : 3,
        align: !big,
        color: n % 3 ? col.main : col.core,
      });
    }
    this.fx.shake(o.shake.px, o.shake.ms);
    this.fx.zoom(s.t.x, y, o.zoom.amount, o.zoom.ms);
    this.fx.hitStop((o.hitStopFrames * 1000) / 60);
  }

  /** The phase from the server's clock (lock / track / final), or the strike / fade timers once it struck. */
  private stepPhase(s: Storm, dt: number, now: number): void {
    const p = THUNDER_FX.ult.phases;
    if (s.ph.phase === 'strike' || s.ph.phase === 'fade') {
      s.ph.update(dt);
      if (s.ph.phase === 'strike' && s.ph.t >= p.strike + p.afterimage) s.ph.go('fade');
      s.u = s.ph.phase === 'strike' ? s.ph.t / Math.max(1, p.strike + p.afterimage) : s.ph.u(p.fade);
      return;
    }
    const total = Math.max(1, s.arriveAt - s.launchAt);
    const lock = Math.min(p.lock, total * 0.3);
    const final = Math.min(p.final, total * 0.3);
    const track = Math.max(1, total - lock - final);
    const t = Math.max(0, now - s.launchAt);
    const next: UltPhase = t < lock ? 'lock' : t < lock + track ? 'track' : 'final';
    if (next !== s.ph.phase) s.ph.go(next);
    s.ph.t = t;
    s.u = next === 'lock' ? t / Math.max(1, lock) : next === 'track' ? (t - lock) / track : Math.min(1, (t - lock - track) / Math.max(1, final));
    s.build = Math.min(1, t / total);
  }

  private updateStorm(s: Storm, dt: number, now: number, scene: UltScene): boolean {
    const o = THUNDER_FX.ult;
    const art = thunderArt();
    // A storm whose shot is gone with no strike (the caster left, the round ended) fades after a moment.
    if (s.ph.phase !== 'strike' && s.ph.phase !== 'fade') {
      if (s.shotId >= 0 && !scene.shots.some((x) => x.id === s.shotId)) {
        s.gone += dt;
        if (s.gone > 400) {
          s.ph.go('fade');
          s.leaderG.clear();
          s.upG.clear();
        }
      } else s.gone = 0;
    }
    this.stepPhase(s, dt, now);
    const phase = s.ph.phase;
    const u = Math.min(1, s.u);
    if (phase === 'fade' && u >= 1) {
      this.dropStorm(s);
      return false;
    }

    // The eye follows the target with a lag; the circle stays right under the feet as drawn, every frame and every phase
    // (bob and teleports included). Once it struck, the strike point holds still.
    const live = this.targetOf(s, scene);
    if (phase !== 'strike' && phase !== 'fade') {
      if (live) s.t = live;
      const k = 1 - Math.exp((-o.trackLag * dt) / 1000);
      s.ex += (s.t.x - s.ex) * k;
    }
    const feet = live ?? s.t;
    s.cx = feet.x;
    s.cy = feet.feet;

    // Darkness, charge.
    if (phase === 'lock') s.dark = lerp(0, o.dim.lock, u);
    else if (phase === 'track') s.dark = lerp(o.dim.lock, o.dim.track, u);
    else if (phase === 'final') s.dark = lerp(o.dim.track, o.dim.final, u);
    else if (phase === 'strike') s.dark = Math.max(s.dark, o.dim.track);
    else s.dark = Math.min(s.dark, o.dim.final * (1 - u));
    s.charge = phase === 'lock' ? 0 : phase === 'track' ? easeIn(u) * 0.85 + 0.15 * u : phase === 'final' ? 1 : phase === 'strike' && s.flashLeft > 0 ? 1 : 0;
    s.flashLeft = Math.max(0, s.flashLeft - dt);

    // Clouds: slowly in from the left and right edges over lock + track + final (mood only, not tied to the target), a slow
    // drift, out again as it fades.
    const inK = phase === 'strike' || phase === 'fade' ? 1 : easeOut(Math.min(1, s.build / o.clouds.gather));
    const outK = phase === 'fade' ? easeOut(u) : 0;
    for (const c of s.clouds) {
      c.s.texture = art.clouds[c.k % art.clouds.length]!;
      const x = lerp(c.fromX, c.homeX, inK) + Math.sin(now / 2400 + c.drift) * 6 + (c.fromX - c.homeX) * 0.6 * outK;
      c.s.position.set(x, c.homeY + Math.cos(now / 3100 + c.drift) * 3 - 30 * outK);
      const sc = c.size / Math.max(1, c.s.texture.width);
      c.s.scale.set(sc * c.flip, sc);
      c.s.alpha = Math.min(1, inK * 2.5) * (1 - outK) * 0.96;
    }
    // Flashes inside the clouds, more often as it builds.
    if (s.clouds.length && phase !== 'fade' && phase !== 'strike' && Math.random() < (lerp(o.clouds.flashPerSec[0], o.clouds.flashPerSec[1], s.build) * dt) / 1000) {
      const c = s.clouds[Math.floor(Math.random() * s.clouds.length)]!;
      s.cloudFlashLeft = o.clouds.flashMs;
      s.cloudFlash.position.set(c.s.x + rnd(-40, 40), c.s.y + rnd(-10, 20));
      s.cloudFlash.scale.set((c.size * rnd(0.6, 1)) / Math.max(1, s.cloudFlash.texture.width));
    }
    s.cloudFlashLeft = Math.max(0, s.cloudFlashLeft - dt);
    s.cloudFlash.alpha = (s.cloudFlashLeft / o.clouds.flashMs) * 0.9;

    // The eye: opens over the lock (flat → full), pulses as the charge builds, closes as it fades.
    const open = phase === 'lock' ? easeOut(u) : phase === 'fade' ? 1 - easeOut(u) : 1;
    s.eye.texture = art.eye;
    s.eye.position.set(s.ex, o.eye.y);
    const pulse = 1 + o.eye.pulse * s.build * Math.sin(now / 70);
    s.eye.scale.set((o.eye.w * pulse) / art.eye.width, (o.eye.h * Math.max(0.04, open) * pulse) / art.eye.height);
    s.eye.alpha = Math.min(1, open * 1.5);
    s.eye.visible = o.eye.show;

    // The circle: big at the lock, closing in on the feet over the track (the countdown), spinning faster.
    s.circle.texture = art.circle;
    const size = phase === 'lock' ? o.circle.big : phase === 'track' ? lerp(o.circle.big, o.circle.small, easeOut(u)) : o.circle.small;
    s.circle.scale.set(size / Math.max(1, art.circle.width, art.circle.height));
    const spin = phase === 'fade' ? o.circle.spin[0] : lerp(o.circle.spin[0], o.circle.spin[1], s.build);
    s.circle.rotation += (spin * Math.PI * 2 * dt) / 1000;
    s.circleWrap.position.set(s.cx, s.cy);
    s.circleWrap.scale.set(1, o.circle.squash);
    s.circleWrap.alpha = phase === 'lock' ? u : phase === 'fade' ? 1 - u : 1;
    s.circleWrap.visible = o.circle.show;

    // Leaders (track, final): growing down from the eye a step at a time towards the head.
    if (phase === 'track' || phase === 'final') this.growLeaders(s, dt);
    if ((phase === 'track' || phase === 'final') && o.leader.show) this.drawLeaders(s);

    // Final: arcs rise from the head to meet the leaders.
    if (phase === 'final') {
      s.upRegen -= dt;
      if (s.upRegen <= 0) {
        s.upRegen = o.upArcs.jitterMs;
        s.upG.clear();
        const n = rndI(o.upArcs.count);
        for (let k = 0; k < n; k++) {
          const l = s.leaders[k % s.leaders.length]!;
          const tipX = s.ex + l.pts[l.pts.length - 2]!;
          const tipY = o.eye.y + l.pts[l.pts.length - 1]!;
          const hx = s.t.x + rnd(-8, 8);
          const hy = s.t.head + 4;
          const reach = lerp(0.25, 0.6, u);
          this.drawBolt(s.upG, { main: boltPath(hx, hy, lerp(hx, tipX, reach), lerp(hy, tipY, reach), { roughness: 0.3, minSeg: 5 }), branches: [] }, o.upArcs.width, 0.6, 0.8);
        }
      }
    }

    // Charge on the target: arcs on the body, a blinking light on the staff tip, dust rising off the ground.
    if (s.markPid && s.charge > 0 && phase !== 'fade') {
      const c = o.charge;
      const k = s.charge;
      s.arcAcc += (lerp(c.arcsPerSec[0], c.arcsPerSec[1], k) * dt) / 1000;
      while (s.arcAcc >= 1) {
        s.arcAcc -= 1;
        const mid = (s.t.feet + s.t.head) / 2;
        const ry = (s.t.feet - s.t.head) * 0.42;
        this.addArcs(s.t.x + rnd(-8, 8), mid + rnd(-ry, ry) * 0.6, 16, ry * 0.5, 90, 1, o.upArcs.width, 90);
      }
      s.dustAcc += (lerp(c.dustPerSec[0], c.dustPerSec[1], k) * dt) / 1000;
      while (s.dustAcc >= 1) {
        s.dustAcc -= 1;
        this.dust.spawn({ x: s.t.x + rnd(-28, 28), y: s.t.feet + rnd(-3, 4), texture: art.dust, vx: rnd(-6, 6), vy: -rnd(14, 38), life: rnd(900, 1500), size: rnd(3, 6), endScale: 0.6, alpha: 0.85 });
      }
      const tip = s.t.tip ?? { x: s.t.x, y: s.t.head };
      s.tipGlow.position.set(tip.x, tip.y);
      s.tipGlow.scale.set(lerp(c.tip[0], c.tip[1], k) / Math.max(1, s.tipGlow.texture.width));
      s.tipGlow.alpha = k * (Math.random() < 0.25 + 0.6 * k ? 1 : 0.35);
    } else s.tipGlow.alpha = Math.max(0, s.tipGlow.alpha - dt / 150);

    // The strike: the main bolt from above the screen, flickering; then its faint afterimage.
    if (phase === 'strike') {
      const p = THUNDER_FX.ult.phases;
      if (s.ph.t < p.strike) {
        s.boltRegen -= dt;
        if (s.boltRegen <= 0) {
          s.boltRegen = o.strike.jitterMs;
          s.bolt = lightning(s.t.x + rnd(-60, 60), o.strike.topY, s.t.x, s.t.feet - 8, o.strike.path, o.strike.branches);
          s.boltG.clear();
          this.drawBolt(s.boltG, s.bolt, o.strike.width, o.strike.branchWidth);
        }
        s.boltG.alpha = 1;
      } else if (s.bolt) {
        // Afterimage: the last shape, faint, fading out.
        const a = 1 - (s.ph.t - p.strike) / Math.max(1, p.afterimage);
        if (s.boltRegen !== -1) {
          s.boltRegen = -1;
          s.boltG.clear();
          this.drawBolt(s.boltG, s.bolt, o.strike.width, o.strike.branchWidth);
          // v2.39.1: the caster's trail glows along the strike's bolt as it fades.
          if (s.trail !== null) this.fx.afterglow?.(s.bolt, s.trail, true, o.strike.width, o.strike.branchWidth, 1);
        }
        s.boltG.alpha = Math.max(0, a) * o.strike.afterimageAlpha;
      }
    } else if (phase === 'fade' && s.boltG.visible) s.boltG.clear();

    // Arcs left crawling round the circle from the strike on.
    if (phase === 'strike' || phase === 'fade') {
      s.groundRegen -= dt;
      if (s.groundRegen <= 0) {
        s.groundRegen = o.groundArcs.jitterMs;
        const r = o.circle.small * 0.5;
        this.drawArcs(s.groundG, s.cx, s.cy, r, r * o.circle.squash, o.groundArcs.count, o.groundArcs.width);
      }
      s.groundG.alpha = phase === 'strike' ? 1 : 1 - u;
    }
    return true;
  }

  /** Each leader steps towards a point that comes down with the track (it reaches the head in the final). */
  private growLeaders(s: Storm, dt: number): void {
    const o = THUNDER_FX.ult.leader;
    const eyeY = THUNDER_FX.ult.eye.y;
    const final = s.ph.phase === 'final';
    const reach = final ? 1 : s.u;
    const gap = final ? lerp(o.stopAbove, o.finalGap, s.u) : o.stopAbove;
    // The goal, relative to the eye.
    const gx = s.t.x - s.ex;
    const gy = (s.t.head - gap - eyeY) * reach;
    for (const [i, l] of s.leaders.entries()) {
      const spread = (i - (s.leaders.length - 1) / 2) * 26 * (1 - reach * 0.7);
      let tx = l.pts[l.pts.length - 2]!;
      let ty = l.pts[l.pts.length - 1]!;
      // The target jumped far away (a teleport): the leader starts again from the eye.
      if (Math.abs(tx - (gx + spread)) > 180) {
        l.pts = [0, 0];
        l.stubs = [];
        tx = 0;
        ty = 0;
      }
      l.wait -= dt;
      if (l.wait > 0) continue;
      const dx = gx + spread - tx;
      const dy = gy - ty;
      const d = Math.hypot(dx, dy);
      if (d < o.seg * 0.5) continue;
      // Behind (it started again after a teleport): longer steps, shorter pauses, so it still reaches the head in time.
      const left = Math.max(1, s.arriveAt - this.lastNow);
      const need = (d / o.seg) * ((o.pauseMs[0] + o.pauseMs[1]) / 2);
      const hurry = final || need > left ? Math.max(0.25, Math.min(1, left / need)) : 1;
      l.wait = rndR(o.pauseMs) * hurry;
      const a = Math.atan2(dy, dx) + rnd(-o.turn, o.turn);
      const len = Math.min(d, (o.seg * rnd(0.6, 1.2)) / Math.sqrt(hurry));
      const nx = tx + Math.cos(a) * len;
      const ny = ty + Math.sin(a) * len;
      const seg = boltPath(tx, ty, nx, ny, { roughness: 0.3, minSeg: 6 });
      for (let k = 2; k < seg.length; k++) l.pts.push(seg[k]!);
      if (Math.random() < o.branchChance) {
        const b = a + rnd(0.6, 1.1) * (Math.random() < 0.5 ? -1 : 1);
        l.stubs.push(boltPath(nx, ny, nx + Math.cos(b) * o.seg * 0.6, ny + Math.sin(b) * o.seg * 0.6, { roughness: 0.35, minSeg: 5 }));
      }
    }
  }

  private drawLeaders(s: Storm): void {
    const o = THUNDER_FX.ult.leader;
    const eyeY = THUNDER_FX.ult.eye.y;
    const off = (p: number[]) => p.map((v, i) => v + (i % 2 ? eyeY : s.ex));
    s.leaderG.clear();
    for (const l of s.leaders) {
      if (l.pts.length < 4) continue;
      this.drawBolt(s.leaderG, { main: off(l.pts), branches: l.stubs.map(off) }, o.width, 0.6, o.alpha);
    }
  }

  /**
   * The dark veil: the darkest storm sets it (several never stack). v2.38.1: round each marked target, a spotlight from
   * above: a pool of light on the ground at its feet (flattened like the island surface) and the wizard standing in it
   * lit; both soft-edged (a blurred, low-resolution canvas).
   */
  private drawVeil(): void {
    const o = THUNDER_FX.ult.dim;
    let dark = 0;
    for (const s of this.storms) dark = Math.max(dark, s.dark);
    const on = dark > 0.001;
    this.veil.visible = on;
    this.veilSprite.visible = on;
    if (!on) return;
    this.veil.tint = this.veilSprite.tint = o.color;
    const stage = starRenderer();
    if (!stage) return;
    const k = VEIL_RES;
    let n = 0;
    const hole = (x: number, y: number, rx: number, ry: number, blur: number) => {
      let sp = this.veilHoles.children[n++] as Sprite | undefined;
      if (!sp) {
        sp = new Sprite();
        sp.anchor.set(0.5);
        sp.blendMode = 'erase';
        this.veilHoles.addChild(sp);
      }
      sp.visible = true;
      const t = softEllipse(rx, ry, blur);
      sp.texture = t.texture;
      sp.position.set(x, y);
      sp.scale.set(rx / t.rx, ry / t.ry);
    };
    for (const s of this.storms) {
      if (!s.markPid || s.ph.phase === 'fade') continue;
      // v2.38: the spotlight closes in on the target as it builds (eased), and stays tight through the strike.
      const r = (s.ph.phase === 'strike' ? o.hole : holeRadius(Math.max(0, this.lastNow - s.launchAt), s.arriveAt - s.launchAt)) * k;
      const x = s.t.x * k;
      const feet = s.t.feet * k;
      const top = (s.t.head - o.bodyTop) * k;
      // The pool on the ground, softer the wider it is.
      hole(x, feet, r, r * GROUND_S, Math.max(o.soft * k, r * o.softPerR));
      // The wizard in it: a column from the pool up past the head.
      hole(x, (feet + top) / 2, Math.min(r, o.body * k), (feet - top) / 2, o.soft * k);
    }
    for (let i = n; i < this.veilHoles.children.length; i++) this.veilHoles.children[i]!.visible = false;
    stage.render({ container: this.veilHoles, target: this.veilTexture, clear: true, clearColor: [1, 1, 1, 1] });
    this.veil.alpha = dark;
    this.veilSprite.alpha = dark;
  }

  // ---------- frame ----------

  /** Every frame: `now` is the server clock; new thunder ultimates in `scene.shots` start their storm. */
  update(dt: number, now: number, scene: UltScene): void {
    this.lastNow = now;
    for (const shot of scene.shots) {
      if (shot.weapon !== 'thunder' || !shot.ult || this.storms.some((s) => s.shotId === shot.id)) continue;
      const t = this.targetOf({ markPid: shot.markPid ?? null, island: shot.to }, scene);
      if (t) this.makeStorm(shot, t);
    }
    for (const s of [...this.storms]) this.updateStorm(s, dt, now, scene);
    this.drawVeil();
    this.flashLeft = Math.max(0, this.flashLeft - dt);
    const f = this.flashLeft / THUNDER_FX.ult.strike.flashMs;
    this.flashG.alpha = THUNDER_FX.ult.strike.flashAlpha * f * f;
    this.flashG.tint = THUNDER_FX.color.core;
    this.flashG.visible = f > 0;
    this.updateChains(dt);
    this.updateArcs(dt);
    this.updatePops(dt);
    this.updateRings(dt);
    this.sparks.update(dt);
    this.dust.update(dt);
  }

  clearAll(): void {
    for (const s of [...this.storms]) this.dropStorm(s);
    for (const c of this.chains) this.giveG(c.g);
    for (const a of this.arcs) this.giveG(a.g);
    for (const r of this.rings) this.giveG(r.g);
    for (const p of this.pops) this.glowPool.give(p.s);
    this.veil.visible = false;
    this.veilSprite.visible = false;
    this.chains = [];
    this.arcs = [];
    this.rings = [];
    this.pops = [];
    this.sparks.clearAll();
    this.dust.clearAll();
    this.flashLeft = 0;
    this.flashG.visible = false;
  }
}
