import { ColorMatrixFilter, Container, Mesh, Point, RopeGeometry, Sprite, Text, Texture } from 'pixi.js';
import { rootAwake, vineLayersBiting, type Island, type PlayerState, type VineStack } from '@typewizard/shared';
import { ISLAND_FOOT, ISLAND_VARIANTS } from '../assets/manifest.js';
import { VINE_COLORS, foeVineArt, vineArt, type VineTextures } from '../assets/vineArt.js';
import { VINE_STAGE_THORNS } from '../assets/vineSheet.js';
import { COLORS, FONT_GAME } from '../theme.js';
import { px } from './art.js';
import { BODY, ENEMY_FEET_RING, GROUND_S } from './feetRing.js';
import { FrameLoop } from './frameLoop.js';
import { SparkPool, SpritePool, easeIn, easeOut, lerp } from './fxKit.js';
import { ISLAND_PX, ISLAND_SCALE } from './IslandView.js';

/**
 * v2.38.2 the vine staff's effects (docs/SPEC-v2.39.1.md): every size, time and count in one place. Lengths are world
 * units, times ms. The textures are assets/vineArt.ts (the painted pictures cut by scripts/build-vine.py, plus generated
 * glows). Only the look is set here: when vines grow and bite is the game's (layers, root, awake — shared/rules.ts).
 */
export const VINE_FX = {
  /**
   * The seed (scene/bolt.ts VINE_BOLT): the magic seed `len` tall turning `spin` radians a second, fading where the
   * bolt ends (`fadeMs`). With the new layer it drops `dropMs` into the ground: dust, a ring, and one more seed half
   * buried there (`buriedLen` tall, a glow `buriedGlow` wide) — growing at once into a vine if the vines are awake.
   */
  seed: { len: 30, spin: 2.4, trail: 3, trailLife: 520, burst: 6, burstSpeed: 75, leafSize: 11, pollenSize: 7, fadeMs: 90, dropMs: 200, dust: 9, ringMs: 520, ringR: 44, buriedLen: 17, buriedGlow: 30 },
  /**
   * The vines on an island: **one plant per owner**, growing with their layers instead of multiplying — layer 1 is
   * stage 1 (a sprout), …, `thresholds` (1 / 2 / 3 / 4) layers stage 4, more layers only change the "×n". Mine always
   * stand on the island's left (`MINE_SPOT`), every enemy's on its right (`FOE_SPOTS`, one each). The tallest stage is
   * `height` tall; the others keep their painted size against it. A stage gained grows in `growMs` (its height from
   * `growFrom` with a little overshoot), leaves and light thrown off it; the first one sprouts from nothing after the
   * seed has dropped in.
   *
   * Asleep / awake follows the owner (v2.39: their vines wake once they have stood 1 s on one island): asleep the plant
   * is smaller (`sleepK`), grey (`sleepTint`, `sleepAlpha`) and its thorns lie flat (hidden); while the owner stands
   * (`rooted`, the VINE_WAKE_MS to `awakeAt`) it straightens up and its thorns bristle out one by one along its outline
   * (assets/vineSheet.ts VINE_STAGE_THORNS, `thornLen` long at stage 4), all out once awake. Put to sleep (a teleport,
   * shield, freeze, stun, death) it snaps shut in `snapMs`: thorns drawn in, a dip (`snapDip`) and a few leaves.
   * The plants stand still: no sway.
   */
  growth: {
    thresholds: [1, 2, 3, 4],
    height: 92,
    growMs: 560,
    growFrom: 0.55,
    overshoot: 0.14,
    growLeaves: 7,
    growLights: 10,
    sleepK: 0.86,
    sleepTint: 0xb8c0b0,
    sleepAlpha: 0.95,
    thornLen: 13,
    snapMs: 180,
    snapDip: 0.1,
    snapLeaves: 4,
    /** The glow on the ground under an awake plant: its width and height, its strongest alpha. */
    glowW: 110,
    glowH: 44,
    glowAlpha: 0.55,
    /** A new layer that does not change the stage: the plant stretches up this much for `popMs`. */
    pop: 0.1,
    popMs: 380,
    /** Pollen rising off an awake plant, per second. */
    pollenPerSec: 1.6,
    /** The "×n" shows from this many layers. */
    countFrom: 2,
  },
  /** `holeRx`: the half-width of the root circle's empty middle (a little wider than the feet ring); `ringK`: its vines' ring, × that. */
  root: { holeRx: 50, ringK: 1.25, startScale: 1.35, rootsLen: 60, glowFrom: 0.3, motesPerSec: 18 },
  /** The moment the vines wake: the ripple and flashes. */
  awaken: { ringMs: 700, ringR: 420, ringW: 12, flashMs: 420, shakeMs: 420, shake: 0.16, leaves: 12 },
  /**
   * Biting (the thorn sheet): the thorny coil at the victim's feet (grows in `growMs` over 5 frames, then twitches
   * between the last two every `holdMs`; draws back in `retractMs`), squeezing `squeeze` for `squeezeMs` and shooting out
   * its thorns on every bite (`spikeMs`, `thornLen` each, `thorns` of them round the coil up to `coilH`).
   */
  /**
   * Life (step 3): while awake, sap flows up each plant every `beatMs` — all of one owner's plants on the same beat
   * (their own phase), a light streak from the root to the top in `sapMs` (`sapW` × `sapH`, `sapAlpha`), the plant
   * swelling `beatSwell` at the beat. Fed (it bites someone; at most once per `feedMs`): it swells `feedSwell` for
   * `feedMs` and a leaf springs off its top.
   */
  life: { beatMs: 1000, sapMs: 420, sapW: 14, sapH: 30, sapAlpha: 0.75, beatSwell: 0.025, feedMs: 320, feedSwell: 0.09 },
  bite: { growMs: 360, holdMs: 520, squeezeMs: 220, squeeze: 0.1, retractMs: 240, spikeMs: 320, thorns: 9, thornLen: [15, 19, 24], coilH: 66 },
  /**
   * Lifesteal: while `by`'s vines bite someone, a thin line of life flows from the victim's body (`lift` above the feet)
   * to `by`, arching `arch` high: a dim stem (`width`, a faint additive glow `glowW` wide under it) with swellings
   * (`pulses` of them, `pulseLen` of the line long, `pulseW` thicker) creeping along it to the caster in `flowMs`, the
   * whole line breathing every `breathMs`. Each bite sends one more swelling. It fades in and out over `fadeMs`.
   * Muted colours (`DRAIN`), not the bright magic light. Drawn cheaply: each line is one stroke of `steps` points a
   * frame (no per-segment widths or round caps — those cost most of a frame with a few lines), the swellings are
   * pooled sprites.
   */
  drain: { lift: 28, arch: 70, width: 3, glowW: 9, glowAlpha: 0.16, alpha: 0.8, pulses: 3, pulseLen: 0.15, pulseW: 4, flowMs: 1800, biteMs: 1100, breathMs: 1400, breath: 0.25, fadeMs: 320, steps: 20 },
  /** The root ends: the circle swells and fades, leaves fly. */
  unroot: { ms: 320, scale: 1.4, leaves: 9 },
  /** Burnt away: each clump or seed withers where it stood. */
  burn: { frameMs: 120, len: 64, ash: 8 },
  /**
   * Friend or foe: my vines keep their green; every other player's are turned `hue` degrees round the colour wheel
   * (crimson thorns on purple-brown stems) and their light, ripple, lifesteal line and "×n" are red. The turn is done
   * once on a copy of the sheet (assets/vineArt.ts foeVineArt), not with a filter (a render pass for every vine a frame).
   */
  foe: { hue: 268, saturate: 0.2 },
} as const;

type Side = 'mine' | 'foe';
const SIDE_GLOW: Record<Side, number> = { mine: VINE_COLORS.glow, foe: 0xff4d6a };
const SIDE_LIGHT: Record<Side, number> = { mine: VINE_COLORS.light, foe: 0xffb3c2 };
const SIDE_TEXT: Record<Side, number> = { mine: COLORS.self, foe: COLORS.enemy };
/** The lifesteal line's muted colours per side: the stem, its swellings, the glow under it. */
const DRAIN: Record<Side, { stem: number; pulse: number; glow: number }> = {
  mine: { stem: 0x3f7a32, pulse: 0x6fa850, glow: 0x7cc24e },
  foe: { stem: 0x7a3240, pulse: 0xa8505e, glow: 0xc24e62 },
};

type Pt = { x: number; y: number };

/**
 * Where the plants stand on an island's surface (fractions of its half-width / half-depth from its centre), clear of the
 * wizard in the middle: mine always on the left, each enemy's on the right (the first enemy's front right, the next
 * ones behind it).
 */
const MINE_SPOT: Pt = { x: -0.6, y: 0.25 };
const FOE_SPOTS: readonly Pt[] = [
  { x: 0.6, y: 0.25 },
  { x: 0.5, y: -0.55 },
  { x: 0.88, y: -0.1 },
  { x: 0.3, y: 0.66 },
  { x: 0.26, y: -0.72 },
];
/** The wrap's half-width at the feet: a little wider than the feet ring. */
const WRAP_RX = ENEMY_FEET_RING.rx * BODY * 1.05;
/** The feet ring's centre lies this far below the feet. */
const RING_DROP = ENEMY_FEET_RING.y * BODY;
/** Height of a bolt's impact point above the island centre (Projectiles SHOT_Y; not imported: Projectiles imports bolt, which imports this). */
const SHOT_LIFT = -18;

/** The stage frame (0–3) `layers` reach. */
export function vineStage(layers: number): number {
  return Math.max(0, VINE_FX.growth.thresholds.filter((t) => layers >= t).length - 1);
}

let foeMatrixCache: readonly number[] | null = null;
/** The colour matrix that turns a foe's vines crimson (built with ColorMatrixFilter, never drawn with it). */
function foeMatrix(): readonly number[] {
  if (foeMatrixCache) return foeMatrixCache;
  const f = new ColorMatrixFilter();
  f.hue(VINE_FX.foe.hue, false);
  f.saturate(VINE_FX.foe.saturate, true);
  foeMatrixCache = [...f.matrix];
  f.destroy();
  return foeMatrixCache;
}

/** The painted textures for a side: mine as painted, everyone else's recoloured once (assets/vineArt.ts foeVineArt). */
function sideArt(side: Side): VineTextures {
  return side === 'foe' ? foeVineArt(foeMatrix()) : vineArt();
}

/** One owner's plant on one island. */
interface Plant {
  by: string;
  side: Side;
  /** Its spot (island-local) and its place among the foe spots (-1: mine). */
  at: Pt;
  slot: number;
  c: Container;
  vine: Sprite;
  thorns: Sprite[];
  /** Each thorn's full scale. */
  thornK: number[];
  glow: Sprite;
  count: Text;
  layers: number;
  /** The stage frame shown (-1: not yet). */
  stage: number;
  /** ms before it shows (its first seed is still dropping), ms left of growing a stage, the height it grows from. */
  delay: number;
  grow: number;
  from: number;
  /** How awake it looks (0 asleep … 1 awake; follows the owner's second of standing) and ms left of snapping shut. */
  wake: number;
  snap: number;
  pop: number;
  phase: number;
  pollenAcc: number;
  /** The sap streak (additive, in the plant), ms left of being fed, the owner's beat phase. */
  sap: Sprite;
  feed: number;
  beat: number;
}

interface IslandVines {
  root: Container;
  /** Ground glows (additive), the plants (back to front), the counts. */
  glows: Container;
  plants: Container;
  labels: Container;
  byOwner: Map<string, Plant>;
  total: number;
  shake: number;
  flash: number;
}

interface RootView {
  root: Container;
  roots: FrameLoop;
  box: Container;
  circle: Sprite;
  glow: Sprite;
  side: Side;
  state: 'cast' | 'awake' | 'snap';
  t: number;
  flash: number;
  moteAcc: number;
}

interface Thorn {
  s: Sprite;
  base: number;
}

interface WrapView {
  back: Container;
  front: Container;
  backLoop: FrameLoop;
  frontLoop: FrameLoop;
  thorns: Thorn[];
  side: Side;
  state: 'grow' | 'hold' | 'retract';
  t: number;
  squeeze: number;
  spike: number;
}

/** One lifesteal line: from victim `to` caster `by` (key `victim>by`). */
interface Drain {
  victim: string;
  by: string;
  side: Side;
  /** Shown share (fades in and out), whether it still drains, its own clock, and the swellings sent by bites (ms old). */
  shown: number;
  on: boolean;
  t: number;
  bites: number[];
  /** The ends last drawn (kept while it fades if a wizard is gone). */
  a: Pt;
  b: Pt;
  /** The faint glow under the line and the line itself. */
  glow: Rope;
  line: Rope;
}

interface Burn {
  loop: FrameLoop;
  t: number;
}

interface Drop {
  s: Sprite;
  from: Pt;
  to: Pt;
  t: number;
  side: Side;
}

interface Ring {
  x: number;
  y: number;
  t: number;
  side: Side;
  ms: number;
  r0: number;
  r1: number;
  w: number;
  m?: Rope;
}

type Rope = Mesh<RopeGeometry>;
const NO_VINES: readonly VineStack[] = [];

/**
 * Pooled white strips along a fixed number of points, tinted (docs/SPEC-frontend-perf.md §2.4): the lifesteal lines and
 * the wake ripples. A frame only moves the points and sets width, tint and alpha (`shapeRope`) — no Graphics rebuild.
 * At most 50 points, so Pixi batches them with the sprites.
 */
class RopePool {
  private readonly spare: Rope[] = [];

  constructor(
    private readonly layer: Container,
    private readonly n: number,
    private readonly blend: 'add' | 'normal',
  ) {}

  take(tint: number): Rope {
    let m = this.spare.pop();
    if (!m) {
      const points = Array.from({ length: this.n }, () => new Point());
      m = new Mesh({ geometry: new RopeGeometry({ points, width: 1 }), texture: Texture.WHITE });
      m.blendMode = this.blend;
      this.layer.addChild(m);
    }
    m.visible = true;
    m.tint = tint;
    return m;
  }

  give(m: Rope): void {
    m.visible = false;
    this.spare.push(m);
  }
}

function shapeRope(m: Rope, width: number): void {
  m.geometry._width = width;
  m.geometry.updateVertices();
}

/** A ripple is a closed strip round a circle of RING_N segments, squashed onto the ground. */
const RING_N = 48;
const RING_COS = Array.from({ length: RING_N + 1 }, (_, i) => Math.cos((i / RING_N) * Math.PI * 2));
const RING_SIN = Array.from({ length: RING_N + 1 }, (_, i) => Math.sin((i / RING_N) * Math.PI * 2));

/**
 * The vine staff on the islands (v2.38.2, replacing the v2.31 placeholder arcs and the v2.37 green feet ring): seeds
 * dropping into the ground and growing through 4 stages on each island (sleeping: grey and slow; awake: their colour, a
 * glow, pollen), the root circle and roots at a rooted wizard's feet, the wake-up ripple, the thorny coil round a bitten
 * enemy's feet that shoots thorns on every bite, the lifesteal lines, the root snapping and burnt vines withering. Mine stay green;
 * everyone else's are crimson (VINE_FX.foe). Everything is read from the room state each frame (layers, `rooted`,
 * `rootAwake`), except the bites (`bitten`, from the scene's vine damage numbers).
 *
 * This container goes behind the wizards; `front` (the coil's front half and thorns, lifesteal lines, leaves, pollen) in front of them.
 */
export class Vines extends Container {
  readonly front = new Container();
  private readonly islandLayer = new Container();
  private readonly rootLayer = new Container();
  private readonly ripples = new Container();
  private readonly ringPool = new RopePool(this.ripples, RING_N + 1, 'add');
  private readonly burnLayer = new Container();
  private readonly wrapBackLayer = new Container();
  private readonly wrapFrontLayer = new Container();
  private readonly dropLayer = new Container();
  private readonly dropPool = new SpritePool(this.dropLayer, 'normal');
  /** Leaves, dirt, ash (normal blending). */
  private readonly leaves = new SparkPool(120, 'normal');
  /** Pollen, light motes, sparks (additive). */
  private readonly lights = new SparkPool(160, 'add');
  private readonly isl = new Map<number, IslandVines>();
  /** Past the first frame (vines there on it — joining a match — appear without seeds dropping in). */
  private warm = false;
  private readonly rootViews = new Map<string, RootView>();
  private readonly wraps = new Map<string, WrapView>();
  private readonly prev = new Map<string, { rooted: boolean; awake: boolean }>();
  private rings: Ring[] = [];
  private drains: Drain[] = [];
  /** Lifesteal lines: the dim stems and swellings (normal blending) over a faint glow (additive). */
  private readonly drainGlow = new Container();
  private readonly drainLines = new Container();
  private readonly drainGlowPool = new RopePool(this.drainGlow, VINE_FX.drain.steps + 1, 'add');
  private readonly drainLinePool = new RopePool(this.drainLines, VINE_FX.drain.steps + 1, 'normal');
  private readonly drainBlobLayer = new Container();
  private readonly drainBlobPool = new SpritePool(this.drainBlobLayer, 'normal');
  private drainBlobs: Sprite[] = [];
  private burns: Burn[] = [];
  private drops: Drop[] = [];
  private islands: readonly Island[] = [];
  private players: readonly PlayerState[] = [];
  private selfId = '';
  /** Whose vines are awake this frame; and a set each step reuses for what it saw (docs/SPEC-frontend-perf.md §2.6: no allocation a frame). */
  private readonly awake = new Set<string>();
  private readonly isAwake = (by: string): boolean => this.awake.has(by);
  private readonly scratch = new Set<string>();
  private feetOf: (pid: string) => Pt | null = () => null;

  constructor() {
    super();
    this.addChild(this.islandLayer, this.rootLayer, this.ripples, this.burnLayer, this.wrapBackLayer);
    this.front.addChild(this.wrapFrontLayer, this.dropLayer, this.drainGlow, this.drainLines, this.drainBlobLayer, this.leaves, this.lights);
  }

  private sideOf(pid: string): Side {
    return pid === this.selfId ? 'mine' : 'foe';
  }

  /**
   * One frame. `selfId`: whose vines are "mine"; `feet(pid)`: where that wizard's feet are now (world units, with the
   * island's bob), null when not drawn; `bob(islandId)`: the island's idle float.
   */
  update(dt: number, now: number, islands: readonly Island[], players: readonly PlayerState[], selfId: string, feet: (pid: string) => Pt | null, bob: (islandId: number) => number): void {
    this.islands = islands;
    this.players = players;
    this.selfId = selfId;
    this.feetOf = feet;
    this.awake.clear();
    for (const p of players) if (p.alive && rootAwake(p, now)) this.awake.add(p.id);
    // The foe's recoloured sheet follows the painted one as it loads (a cheap check once it is in).
    sideArt('foe');
    this.updateRoots(dt, now);
    this.updateIslands(dt, now, bob);
    this.updateDrops(dt);
    this.updateWraps(dt, now);
    this.updateDrains(dt);
    this.updateRings(dt);
    this.updateBurns(dt);
    this.leaves.update(dt);
    this.lights.update(dt);
    this.warm = true;
  }

  // ---------------------------------------------------------------- islands

  private geometry(i: Island): { cx: number; rx: number; ry: number } {
    const k = px(ISLAND_PX * ISLAND_SCALE);
    const foot = ISLAND_FOOT[i.id % ISLAND_VARIANTS]!;
    return { cx: foot.cx * k, rx: foot.rx * k, ry: foot.ry * k };
  }

  private spot(i: Island, f: Pt): Pt {
    const { cx, rx, ry } = this.geometry(i);
    return { x: cx + f.x * rx, y: f.y * ry };
  }

  private makeIsland(): IslandVines {
    const root = new Container();
    const glows = new Container();
    const plants = new Container();
    plants.sortableChildren = true;
    const labels = new Container();
    root.addChild(glows, plants, labels);
    this.islandLayer.addChild(root);
    return { root, glows, plants, labels, byOwner: new Map(), total: 0, shake: 0, flash: 0 };
  }

  /** A new plant for `by` on island `i` (its seed still to drop in when `sown`). */
  private makePlant(i: Island, v: IslandVines, by: string, sown: boolean): Plant {
    const side = this.sideOf(by);
    let slot = -1;
    if (side === 'foe') {
      const taken = new Set([...v.byOwner.values()].map((p) => p.slot));
      slot = FOE_SPOTS.findIndex((_, k) => !taken.has(k));
      if (slot < 0) slot = v.byOwner.size % FOE_SPOTS.length;
    }
    const at = this.spot(i, slot < 0 ? MINE_SPOT : FOE_SPOTS[slot]!);
    const art = sideArt(side);
    const c = new Container();
    c.position.set(at.x, at.y);
    c.zIndex = at.y;
    const vine = new Sprite(art.stages[0]!);
    vine.visible = false;
    const sap = new Sprite(vineArt().glow);
    sap.anchor.set(0.5);
    sap.blendMode = 'add';
    sap.tint = SIDE_LIGHT[side];
    sap.visible = false;
    c.addChild(vine, sap);
    const glow = new Sprite(vineArt().glow);
    glow.anchor.set(0.5);
    glow.blendMode = 'add';
    glow.tint = SIDE_GLOW[side];
    glow.alpha = 0;
    glow.position.set(at.x, at.y - 4);
    const count = new Text({ text: '', style: { fontFamily: FONT_GAME, fontWeight: '700', fontSize: 18, fill: SIDE_TEXT[side], stroke: { color: COLORS.textStroke, width: 4 } } });
    count.visible = false;
    v.plants.addChild(c);
    v.glows.addChild(glow);
    v.labels.addChild(count);
    return { by, side, at, slot, c, vine, thorns: [], thornK: [], glow, count, layers: 0, stage: -1, delay: sown ? VINE_FX.seed.dropMs : 0, grow: 0, from: 0, wake: 0, snap: 0, pop: 0, phase: Math.random() * Math.PI * 2, pollenAcc: 0, sap, feed: 0, beat: beatPhase(by) };
  }

  private dropPlant(pl: Plant): void {
    pl.c.destroy({ children: true });
    pl.glow.destroy();
    pl.count.destroy();
  }

  /** How far `pid`'s vines have woken: 0 asleep, rising while they stand (`rooted` → `awakeAt`), 1 awake. */
  private wakeOf(pid: string, now: number): number {
    if (this.awake.has(pid)) return 1;
    const p = this.players.find((x) => x.id === pid);
    if (!p?.alive || !p.rooted) return 0;
    const span = Math.max(1, p.rooted.awakeAt - p.rooted.since);
    return Math.min(1, Math.max(0, (now - p.rooted.since) / span));
  }

  private updateIslands(dt: number, now: number, bob: (islandId: number) => number): void {
    const G = VINE_FX.growth;
    for (const i of this.islands) {
      let n = 0;
      for (const x of i.vines ?? NO_VINES) n += Math.max(0, x.layers);
      let v = this.isl.get(i.id);
      if (!n) {
        if (v && v.total > 0) {
          this.burn(v);
          for (const pl of v.byOwner.values()) this.dropPlant(pl);
          v.byOwner.clear();
          v.total = 0;
          v.root.visible = false;
        }
        continue;
      }
      if (!v) this.isl.set(i.id, (v = this.makeIsland()));
      // Vines already there on the first frame (joining a match) appear without seeds dropping in.
      const first = !this.warm;
      v.root.visible = true;
      v.root.position.set(i.x, i.y + bob(i.id));
      v.total = n;
      v.shake = Math.max(0, v.shake - dt);
      v.flash = Math.max(0, v.flash - dt);
      const shake = v.shake > 0 ? VINE_FX.awaken.shake * Math.sin(v.shake * 0.06) * (v.shake / VINE_FX.awaken.shakeMs) : 0;
      const flash = v.flash / VINE_FX.awaken.flashMs;
      const { cx, rx } = this.geometry(i);
      const live = this.scratch;
      live.clear();
      for (const st of i.vines) {
        if (st.layers <= 0) continue;
        live.add(st.by);
        let pl = v.byOwner.get(st.by);
        if (!pl) v.byOwner.set(st.by, (pl = this.makePlant(i, v, st.by, !first)));
        if (st.layers > pl.layers) {
          // A seed landed: it drops into the plant's foot; the plant grows a stage, or stretches up if it is full grown.
          const stage = vineStage(st.layers);
          if (stage > pl.stage) {
            pl.from = pl.stage < 0 ? 0 : G.growFrom;
            pl.grow = G.growMs;
          } else pl.pop = G.popMs;
          if (!first) this.dropSeed(v, pl.at, pl.side);
        }
        pl.layers = st.layers;
        this.updatePlant(pl, v, dt, now, shake, flash, pl.at.x < cx);
        pl.count.text = `×${pl.layers}`;
        pl.count.visible = pl.layers >= G.countFrom;
        const left = pl.side === 'mine';
        pl.count.anchor.set(left ? 1 : 0, 0.5);
        pl.count.position.set(left ? cx - rx * 0.97 - 6 : cx + rx * 0.97 + 6, pl.at.y + 6);
      }
      for (const [by, pl] of v.byOwner) {
        if (live.has(by)) continue;
        this.dropPlant(pl);
        v.byOwner.delete(by);
      }
    }
  }

  /** One plant's frame: its stage and growth, how awake it looks, its thorns, glow and pollen. */
  private updatePlant(pl: Plant, v: IslandVines, dt: number, now: number, shake: number, flash: number, mirrored: boolean): void {
    const G = VINE_FX.growth;
    const art = sideArt(pl.side);
    if (pl.delay > 0) {
      pl.delay -= dt;
      pl.vine.visible = false;
      for (const t of pl.thorns) t.visible = false;
      return;
    }
    // The stage: switch when it grows (leaves and light off it), the height growing from `from`.
    const stage = vineStage(pl.layers);
    const scale = G.height / art.stageRef;
    if (stage !== pl.stage) {
      pl.stage = stage;
      pl.vine.texture = art.stages[stage]!;
      pl.vine.anchor.copyFrom(pl.vine.texture.defaultAnchor ?? { x: 0.5, y: 1 });
      pl.vine.visible = true;
      this.growBurst(v.root.x + pl.at.x, v.root.y + pl.at.y, pl.side, pl.vine.texture.height * scale);
      this.layThorns(pl, art);
    }
    let up = 1;
    if (pl.grow > 0) {
      pl.grow = Math.max(0, pl.grow - dt);
      up = lerp(pl.from, 1, backOut(1 - pl.grow / G.growMs, G.overshoot));
    }
    // Awake or asleep: rising with the owner's second of standing, snapping shut at once.
    const target = this.wakeOf(pl.by, now);
    if (target < pl.wake - 0.05 && pl.wake > 0.5) {
      pl.snap = G.snapMs;
      this.burstLeaves(v.root.x + pl.at.x, v.root.y + pl.at.y - 20, G.snapLeaves, 60, false);
    }
    pl.wake = target > pl.wake ? target : Math.max(target, pl.wake - dt / G.snapMs);
    pl.snap = Math.max(0, pl.snap - dt);
    pl.pop = Math.max(0, pl.pop - dt);
    const popU = 1 - pl.pop / G.popMs;
    const pop = pl.pop > 0 ? 1 + G.pop * Math.sin(popU * Math.PI) * (1 - popU * 0.5) : 1;
    const dip = pl.snap > 0 ? 1 - G.snapDip * Math.sin((1 - pl.snap / G.snapMs) * Math.PI) : 1;
    const size = lerp(G.sleepK, 1, easeOut(pl.wake));
    const flip = mirrored ? -1 : 1;
    // Life: the owner's beat (a little swell and sap rising up the stem) while awake; a bigger swell when fed.
    const L = VINE_FX.life;
    const bu = (((now + pl.beat) % L.beatMs) + L.beatMs) % L.beatMs;
    const beat = pl.wake >= 1 ? 1 + L.beatSwell * Math.max(0, Math.sin((bu / 260) * Math.PI)) * (bu < 260 ? 1 : 0) : 1;
    pl.feed = Math.max(0, pl.feed - dt);
    const fed = pl.feed > 0 ? 1 + L.feedSwell * Math.sin((1 - pl.feed / L.feedMs) * Math.PI) : 1;
    const h = pl.vine.texture.height * scale;
    const su = bu / L.sapMs;
    pl.sap.visible = pl.wake >= 1 && su < 1;
    if (pl.sap.visible) {
      const top = (VINE_STAGE_THORNS[pl.stage] ?? []).at(-1);
      pl.sap.position.set((top ? top.x * scale : 0) * su, -h * (0.08 + 0.85 * easeOut(su)));
      pl.sap.scale.set(L.sapW / pl.sap.texture.width, L.sapH / pl.sap.texture.height);
      pl.sap.alpha = L.sapAlpha * Math.sin(su * Math.PI);
    }
    pl.c.scale.set(size * flip * beat * fed, size * up * pop * dip * beat * fed);
    pl.c.rotation = shake;
    pl.vine.scale.set(scale);
    pl.vine.tint = mixColor(G.sleepTint, 0xffffff, pl.wake);
    pl.vine.alpha = lerp(G.sleepAlpha, 1, pl.wake);
    // Thorns bristle out one after another along the outline as it wakes; flat (hidden) asleep.
    const n = pl.thorns.length;
    pl.thorns.forEach((t, j) => {
      const at = n > 1 ? (j / (n - 1)) * 0.75 : 0;
      const u = Math.min(1, Math.max(0, (pl.wake - at) / 0.25));
      const k = u > 0 ? backOut(u, 0.3) : 0;
      t.visible = k > 0.02;
      t.scale.set(pl.thornK[j]! * k);
    });
    // The ground glow and pollen when awake.
    pl.glow.scale.set(G.glowW / pl.glow.texture.width, G.glowH / pl.glow.texture.height);
    pl.glow.alpha = Math.min(1, pl.wake * G.glowAlpha * (0.8 + 0.2 * Math.sin(now / 420 + pl.phase)) + flash * 0.6 * (pl.wake >= 1 ? 1 : 0));
    if (pl.wake >= 1) {
      pl.pollenAcc += (dt / 1000) * G.pollenPerSec;
      while (pl.pollenAcc >= 1) {
        pl.pollenAcc -= 1;
        const h = pl.vine.texture.height * scale;
        this.lights.spawn({
          x: v.root.x + pl.at.x + (Math.random() - 0.5) * 30,
          y: v.root.y + pl.at.y - Math.random() * h,
          vx: (Math.random() - 0.5) * 14,
          vy: -26 - Math.random() * 18,
          life: 1300,
          size: VINE_FX.seed.pollenSize + Math.random() * 3,
          endScale: 0.5,
          color: SIDE_LIGHT[pl.side],
          texture: vineArt().motes[Math.floor(Math.random() * vineArt().motes.length)]!,
        });
      }
    }
  }

  /** Lay the thorns along this stage's outline (texture px from the anchor, pointing out), sized by the stage. */
  private layThorns(pl: Plant, art: VineTextures): void {
    const G = VINE_FX.growth;
    for (const t of pl.thorns) t.destroy();
    pl.thorns = [];
    pl.thornK = [];
    const scale = G.height / art.stageRef;
    const len = G.thornLen * (0.55 + 0.15 * pl.stage);
    for (const [j, pt] of (VINE_STAGE_THORNS[pl.stage] ?? []).entries()) {
      const tex = art.thorns[2 + (j % 4)]!;
      const t = new Sprite(tex);
      t.anchor.copyFrom(tex.defaultAnchor ?? { x: 0.5, y: 1 });
      t.position.set(pt.x * scale, pt.y * scale);
      // The thorn is painted pointing up (-π/2); turned to point out from the outline. The container's flip mirrors it.
      t.rotation = pt.a + Math.PI / 2;
      t.visible = false;
      pl.c.addChild(t);
      pl.thorns.push(t);
      pl.thornK.push(len / tex.height);
    }
  }

  /** A vine growing a stage at (x, y), `h` tall: leaves thrown off it and light rising round it (× `more`). */
  private growBurst(x: number, y: number, side: Side, h: number, more = 1): void {
    const G = VINE_FX.growth;
    const tex = vineArt();
    for (let k = 0; k < G.growLeaves * more; k++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
      const sp = 60 + Math.random() * 60;
      this.leaves.spawn({
        x: x + (Math.random() - 0.5) * 16,
        y: y - Math.random() * h * 0.6,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        gravity: 110,
        drag: 1.4,
        life: 800 + Math.random() * 400,
        size: 9 + Math.random() * 4,
        endScale: 0.5,
        spin: (Math.random() - 0.5) * 7,
        texture: tex.leaves[k % tex.leaves.length]!,
      });
    }
    for (let k = 0; k < G.growLights * more; k++) {
      this.lights.spawn({
        x: x + (Math.random() - 0.5) * 30,
        y: y - Math.random() * h,
        vx: (Math.random() - 0.5) * 20,
        vy: -30 - Math.random() * 40,
        life: 700 + Math.random() * 400,
        size: 8 + Math.random() * 5,
        endScale: 0.3,
        color: k % 2 ? SIDE_LIGHT[side] : SIDE_GLOW[side],
        texture: tex.motes[k % tex.motes.length]!,
      });
    }
  }

  /** The new layer's seed drops from where the bolt ended into the ground at `to` (island-local). */
  private dropSeed(v: IslandVines, to: Pt, side: Side): void {
    const tex = vineArt();
    const s = this.dropPool.take(tex.seed);
    s.scale.set(VINE_FX.seed.len / tex.seed.height);
    const wx = v.root.x + to.x;
    const wy = v.root.y + to.y;
    this.drops.push({ s, from: { x: v.root.x + to.x * 0.4, y: v.root.y + SHOT_LIFT }, to: { x: wx, y: wy }, t: 0, side });
  }

  private updateDrops(dt: number): void {
    if (!this.drops.length) return;
    const S = VINE_FX.seed;
    const tex = vineArt();
    this.drops = this.drops.filter((d) => {
      d.t += dt;
      const u = Math.min(1, d.t / S.dropMs);
      const e = easeIn(u);
      d.s.position.set(lerp(d.from.x, d.to.x, u), lerp(d.from.y, d.to.y, e) - (d.s.texture.height * d.s.scale.y) * 0.25 * (1 - u));
      d.s.rotation += dt * 0.01;
      if (u < 1) return true;
      this.dropPool.give(d.s);
      // Dust off the ground and a ring of light round where it went in.
      for (let k = 0; k < S.dust; k++) {
        const a = Math.PI + (k / (S.dust - 1)) * Math.PI;
        const sp = 50 + Math.random() * 50;
        this.leaves.spawn({
          x: d.to.x,
          y: d.to.y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp * 0.8 - 20,
          gravity: 220,
          drag: 1.5,
          life: 380 + Math.random() * 220,
          size: 4 + Math.random() * 4,
          endScale: 0.4,
          color: 0xffffff,
          texture: tex.dirt,
        });
      }
      this.rings.push({ x: d.to.x, y: d.to.y, t: 0, side: d.side, ms: S.ringMs, r0: 6, r1: S.ringR, w: 5 });
      this.lights.spawn({ x: d.to.x, y: d.to.y - 4, life: 360, size: 34, endScale: 1.4, alpha: 0.7, squash: GROUND_S * 1.6, color: SIDE_GLOW[d.side], texture: tex.glow });
      return false;
    });
  }

  /** Burnt away: each plant withers where it stood, ash drifts up. */
  private burn(v: IslandVines): void {
    const tex = vineArt();
    {
      for (const d of [...v.byOwner.values()].map((pl) => pl.at)) {
        const loop = new FrameLoop(tex.wither, tex.witherRef, VINE_FX.burn.len);
        loop.position.set(v.root.x + d.x, v.root.y + d.y);
        this.burnLayer.addChild(loop);
        this.burns.push({ loop, t: 0 });
        for (let k = 0; k < VINE_FX.burn.ash; k++) {
          this.leaves.spawn({
            x: loop.x + (Math.random() - 0.5) * 40,
            y: loop.y - Math.random() * 20,
            vx: (Math.random() - 0.5) * 20,
            vy: -30 - Math.random() * 30,
            life: 900 + Math.random() * 500,
            size: 4 + Math.random() * 4,
            endScale: 0.4,
            color: 0x8a8580,
            texture: tex.glow,
          });
        }
      }
    }
  }

  private updateBurns(dt: number): void {
    if (!this.burns.length) return;
    const ms = VINE_FX.burn.frameMs;
    this.burns = this.burns.filter((b) => {
      b.t += dt;
      const f = Math.floor(b.t / ms);
      if (f >= b.loop.count) {
        b.loop.destroy();
        return false;
      }
      b.loop.show(f);
      b.loop.alpha = f < b.loop.count - 1 ? 1 : 1 - (b.t - f * ms) / ms;
      return true;
    });
  }

  // ---------------------------------------------------------------- the root

  private makeRoot(side: Side): RootView {
    const tex = sideArt(side);
    const root = new Container();
    const roots = new FrameLoop(tex.roots, tex.rootsRef, VINE_FX.root.rootsLen);
    const box = new Container();
    box.scale.y = GROUND_S / tex.circleS;
    const circle = new Sprite(tex.circle);
    circle.anchor.set(0.5);
    const glow = new Sprite(tex.circleGlow);
    glow.anchor.set(0.5);
    glow.blendMode = 'add';
    box.addChild(circle);
    root.addChild(roots, box, glow);
    this.rootLayer.addChild(root);
    glow.tint = SIDE_GLOW[side];
    return { root, roots, box, circle, glow, side, state: 'cast', t: 0, flash: 0, moteAcc: 0 };
  }

  private updateRoots(dt: number, now: number): void {
    const R = VINE_FX.root;
    const tex = vineArt();
    // The painted circle is already flat on the ground (it must not turn); the glow is round, so it is squashed to match.
    const cs = R.holeRx / tex.circleRx;
    const gs = (R.holeRx * R.ringK) / tex.circleGlowR;
    const size = (v: RootView, k: number) => {
      v.circle.scale.set(cs * k);
      v.glow.scale.set(gs * k, gs * k * GROUND_S);
    };
    const seen = this.scratch;
    seen.clear();
    for (const p of this.players) {
      seen.add(p.id);
      const rooted = !!p.rooted && p.alive;
      const awake = this.awake.has(p.id);
      const prev = this.prev.get(p.id);
      const wasAwake = prev?.awake === true;
      if (prev) {
        prev.rooted = rooted;
        prev.awake = awake;
      } else this.prev.set(p.id, { rooted, awake });
      const f = this.feetOf(p.id);
      const side = this.sideOf(p.id);
      let v = this.rootViews.get(p.id);
      if (rooted && (!v || v.state === 'snap')) {
        if (!v) this.rootViews.set(p.id, (v = this.makeRoot(side)));
        v.state = 'cast';
        v.t = 0;
        v.root.visible = true;
      }
      if (!v) continue;
      if (v.side !== side) {
        // Whose it is changed (who "I" am changed): rebuilt in the other side's colours, keeping where it was.
        const { state, t, flash } = v;
        v.root.destroy({ children: true });
        this.rootViews.set(p.id, (v = this.makeRoot(side)));
        Object.assign(v, { state, t, flash });
      }
      if (f) v.root.position.set(f.x, f.y + RING_DROP);
      if (rooted && awake && !wasAwake && f) this.awaken(p.id, f, v);
      if (!rooted && v.state !== 'snap') {
        v.state = 'snap';
        v.t = 0;
        if (f) this.burstLeaves(f.x, f.y + RING_DROP, VINE_FX.unroot.leaves, 150, true);
      }
      v.flash = Math.max(0, v.flash - dt);
      if (v.state === 'cast' && p.rooted) {
        const span = Math.max(1, p.rooted.awakeAt - p.rooted.since);
        const u = Math.min(1, Math.max(0, (now - p.rooted.since) / span));
        const e = easeOut(u);
        v.circle.alpha = 0.25 + 0.7 * e;
        size(v, lerp(R.startScale, 1, e));
        v.glow.alpha = (R.glowFrom + (1 - R.glowFrom) * u) * (0.75 + 0.25 * Math.sin(now / lerp(220, 70, u)));
        v.roots.show(Math.min(v.roots.count - 1, Math.floor(u * v.roots.count)));
        v.roots.alpha = 1;
        // Light motes rising off the circle, faster as it closes.
        v.moteAcc += (dt / 1000) * R.motesPerSec * (0.4 + u);
        while (v.moteAcc >= 1 && f) {
          v.moteAcc -= 1;
          const a = Math.random() * Math.PI * 2;
          const r = R.holeRx * R.ringK * lerp(R.startScale, 1, e);
          this.lights.spawn({
            x: f.x + Math.cos(a) * r,
            y: f.y + RING_DROP + Math.sin(a) * r * GROUND_S,
            vx: 0,
            vy: -50 - Math.random() * 40,
            life: 700,
            size: 8 + Math.random() * 4,
            endScale: 0.3,
            color: SIDE_LIGHT[side],
            texture: tex.motes[0]!,
          });
        }
        if (awake) v.state = 'awake';
      } else if (v.state === 'awake') {
        v.circle.alpha = 1;
        size(v, 1 + 0.02 * Math.sin(now / 500));
        v.glow.alpha = Math.min(1, 0.5 + 0.15 * Math.sin(now / 380) + (v.flash / VINE_FX.awaken.flashMs) * 0.6);
        v.roots.show(v.roots.count - 1);
        v.roots.alpha = 0.85;
      } else if (v.state === 'snap') {
        v.t += dt;
        const u = Math.min(1, v.t / VINE_FX.unroot.ms);
        size(v, lerp(1, VINE_FX.unroot.scale, easeOut(u)));
        v.circle.alpha = 1 - u;
        v.glow.alpha = 0.6 * (1 - u);
        v.roots.alpha = 1 - u;
        if (u >= 1) v.root.visible = false;
      }
    }
    for (const [pid, v] of this.rootViews) {
      if (seen.has(pid)) continue;
      v.root.destroy({ children: true });
      this.rootViews.delete(pid);
      this.prev.delete(pid);
    }
  }

  /** The vines of `pid` wake: a ripple from their feet, the circle flashes, leaves fly, their vines shake and flash. */
  private awaken(pid: string, f: Pt, v: RootView): void {
    const side = this.sideOf(pid);
    const A = VINE_FX.awaken;
    v.state = 'awake';
    v.flash = A.flashMs;
    this.rings.push({ x: f.x, y: f.y + RING_DROP, t: 0, side, ms: A.ringMs, r0: 30, r1: A.ringR, w: A.ringW });
    this.burstLeaves(f.x, f.y + RING_DROP, A.leaves, 130, false);
    for (const i of this.islands) {
      if (!(i.vines ?? []).some((s) => s.by === pid && s.layers > 0)) continue;
      const iv = this.isl.get(i.id);
      if (!iv) continue;
      iv.shake = A.shakeMs;
      iv.flash = A.flashMs;
    }
  }

  /** Leaves (and with `twigs` a few brown bits) thrown out round (x, y) along the ground. */
  private burstLeaves(x: number, y: number, n: number, speed: number, twigs: boolean): void {
    const tex = vineArt();
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.4;
      const sp = speed * (0.6 + Math.random() * 0.6);
      const twig = twigs && k % 3 === 0;
      this.leaves.spawn({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp * GROUND_S - 70 - Math.random() * 40,
        gravity: 160,
        drag: 1.2,
        life: 750 + Math.random() * 350,
        size: twig ? 6 : 13 + Math.random() * 4,
        endScale: 0.5,
        spin: (Math.random() - 0.5) * 8,
        color: 0xffffff,
        texture: twig ? tex.dirt : tex.leaves[k % tex.leaves.length]!,
      });
    }
  }

  /** The ripples: a band round a circle (the band `w` wide on radius `rad`), squashed flat on the ground (as feetRing's groundBand). */
  private updateRings(dt: number): void {
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i]!;
      r.t += dt;
      const u = r.t / r.ms;
      if (u >= 1) {
        if (r.m) this.ringPool.give(r.m);
        this.rings.splice(i, 1);
        continue;
      }
      const m = (r.m ??= this.ringPool.take(SIDE_GLOW[r.side]));
      const rad = lerp(r.r0, r.r1, easeOut(u));
      const pts = m.geometry.points;
      for (let k = 0; k <= RING_N; k++) {
        pts[k]!.x = RING_COS[k]! * rad;
        pts[k]!.y = RING_SIN[k]! * rad;
      }
      shapeRope(m, r.w * (1 - u) + 2);
      m.position.set(r.x, r.y);
      m.scale.set(1, GROUND_S);
      m.alpha = 0.85 * (1 - u);
    }
  }

  // ---------------------------------------------------------------- biting

  /** Whose vines bite `p` where they stand: "mine" if mine are among them. */
  private biterSide(p: PlayerState, i: Island): Side {
    return (i.vines ?? []).some((s) => s.by === this.selfId && s.by !== p.id && s.layers > 0 && this.awake.has(s.by)) ? 'mine' : 'foe';
  }

  private makeWrap(side: Side): WrapView {
    const tex = sideArt(side);
    const B = VINE_FX.bite;
    const back = new Container();
    const front = new Container();
    const backLoop = new FrameLoop(tex.wrapBack, tex.wrapRx, WRAP_RX);
    const frontLoop = new FrameLoop(tex.wrapFront, tex.wrapRx, WRAP_RX);
    back.addChild(backLoop);
    front.addChild(frontLoop);
    // Thorns round the coil, pointing outward and a little up; those on the near side go in front of the wizard.
    const thorns: Thorn[] = [];
    for (let k = 0; k < B.thorns; k++) {
      const a = (k / B.thorns) * Math.PI * 2 + 0.35;
      const t = tex.thorns[3 + (k % 3)]!;
      const s = new Sprite(t);
      s.anchor.copyFrom(t.defaultAnchor ?? { x: 0.5, y: 1 });
      const h = B.coilH * (0.2 + 0.6 * ((k * 0.37) % 1));
      s.position.set(Math.cos(a) * WRAP_RX * 0.85, Math.sin(a) * WRAP_RX * GROUND_S * 0.85 - h);
      s.rotation = Math.atan2(-0.35, Math.cos(a)) + Math.PI / 2;
      s.visible = false;
      (Math.sin(a) > 0 ? front : back).addChild(s);
      thorns.push({ s, base: B.thornLen[k % 3]! / t.height });
    }
    this.wrapBackLayer.addChild(back);
    this.wrapFrontLayer.addChild(front);
    return { back, front, backLoop, frontLoop, thorns, side, state: 'grow', t: 0, squeeze: 0, spike: 0 };
  }

  private dropWrap(pid: string, v: WrapView): void {
    v.back.destroy({ children: true });
    v.front.destroy({ children: true });
    this.wraps.delete(pid);
  }

  private updateWraps(dt: number, now: number): void {
    const B = VINE_FX.bite;
    const tex = vineArt();
    const seen = this.scratch;
    seen.clear();
    for (const p of this.players) {
      const i = this.islands[p.islandId];
      const f = this.feetOf(p.id);
      const biting = !!i && !!f && p.alive && vineLayersBiting(i, p.id, this.isAwake) > 0;
      let v = this.wraps.get(p.id);
      if (biting && !v) this.wraps.set(p.id, (v = this.makeWrap(this.biterSide(p, i!))));
      if (!v) continue;
      seen.add(p.id);
      if (biting) {
        const side = this.biterSide(p, i!);
        if (side !== v.side) {
          // Mine started (or stopped) biting them: the coil in the other side's colours, where it was.
          const { state, t, squeeze, spike } = v;
          this.dropWrap(p.id, v);
          this.wraps.set(p.id, (v = this.makeWrap(side)));
          Object.assign(v, { state, t, squeeze, spike });
        }
      }
      if (biting && v.state === 'retract') {
        // Back up from where it had shrunk to.
        v.state = 'grow';
        v.t = B.growMs * Math.max(0, 1 - v.t / B.retractMs);
      } else if (!biting && v.state !== 'retract') {
        v.state = 'retract';
        v.t = 0;
      }
      v.t += dt;
      v.squeeze = Math.max(0, v.squeeze - dt);
      v.spike = Math.max(0, v.spike - dt);
      let frame: number;
      if (v.state === 'grow') {
        frame = v.t < 0 ? -1 : Math.min(4, Math.floor((v.t / B.growMs) * 5));
        if (v.t >= B.growMs) {
          v.state = 'hold';
          v.t = 0;
        }
      } else if (v.state === 'hold') frame = v.squeeze > 0 ? 5 : Math.floor(now / B.holdMs) % 2 ? 5 : 4;
      else {
        frame = 4 - Math.floor((v.t / B.retractMs) * 5);
        if (frame < 0) {
          this.dropWrap(p.id, v);
          continue;
        }
      }
      const sq = v.squeeze > 0 ? B.squeeze * Math.sin((1 - v.squeeze / B.squeezeMs) * Math.PI) : 0;
      const k = WRAP_RX / tex.wrapRx;
      for (const l of [v.backLoop, v.frontLoop]) {
        l.visible = frame >= 0;
        if (frame >= 0) l.show(frame);
        l.scale.set(k * (1 - sq), k * (1 + sq * 0.6));
      }
      // Thorns shoot out on a bite: out fast, held, drawn back in.
      const u = v.spike > 0 ? 1 - v.spike / B.spikeMs : 1;
      const out = v.spike <= 0 || v.state !== 'hold' ? 0 : u < 0.25 ? easeOut(u / 0.25) : u < 0.6 ? 1 : 1 - (u - 0.6) / 0.4;
      for (const t of v.thorns) {
        t.s.visible = out > 0.02;
        t.s.scale.set(t.base * out);
      }
      if (f) {
        v.back.position.set(f.x, f.y + RING_DROP);
        v.front.position.set(f.x, f.y + RING_DROP);
      }
    }
    for (const [pid, v] of this.wraps) if (!seen.has(pid)) this.dropWrap(pid, v);
  }

  /** A plant fed by a bite: it swells, a leaf springs off its top and a little light rises. */
  private feed(pl: Plant, iv: IslandVines): void {
    pl.feed = VINE_FX.life.feedMs;
    const tex = vineArt();
    const h = pl.vine.texture.height * pl.vine.scale.y;
    const x = iv.root.x + pl.at.x;
    const y = iv.root.y + pl.at.y - h * 0.8;
    this.leaves.spawn({ x, y, vx: (Math.random() - 0.5) * 60, vy: -50 - Math.random() * 30, gravity: 70, drag: 1.6, life: 900, size: 12, endScale: 0.6, spin: (Math.random() - 0.5) * 6, texture: tex.leaves[Math.floor(Math.random() * tex.leaves.length)]! });
    for (let k = 0; k < 3; k++)
      this.lights.spawn({ x: x + (Math.random() - 0.5) * 20, y: y + Math.random() * 20, vx: (Math.random() - 0.5) * 16, vy: -30 - Math.random() * 20, life: 600, size: 9, endScale: 0.3, color: SIDE_LIGHT[pl.side], texture: tex.motes[k % tex.motes.length]! });
  }

  /**
   * `pid` just lost hp to vines on island `i` (the scene's vine damage numbers): the coil squeezes and shoots its thorns,
   * each lifesteal line from them sends one more swelling to its caster, and the biting plants swell (fed).
   */
  bitten(pid: string, i: Island): void {
    const B = VINE_FX.bite;
    const w = this.wraps.get(pid);
    if (w) {
      w.squeeze = B.squeezeMs;
      w.spike = B.spikeMs;
    }
    for (const s of i.vines ?? []) {
      if (s.by === pid || s.layers <= 0 || !this.awake.has(s.by)) continue;
      const d = this.drainOf(pid, s.by);
      // Several bites a second: one swelling at a time leaves the victim.
      if (d && !d.bites.some((t) => t < VINE_FX.drain.biteMs * 0.35)) d.bites.push(0);
      // The owner's plant here feeds (once per swell).
      const iv = this.isl.get(i.id);
      const pl = iv?.byOwner.get(s.by);
      if (iv && pl && pl.feed <= 0) this.feed(pl, iv);
    }
  }

  /** Where a lifesteal line starts / ends on a wizard: its body, `lift` above the feet. */
  private drainEnd(pid: string): Pt | null {
    const f = this.feetOf(pid);
    return f ? { x: f.x, y: f.y - VINE_FX.drain.lift } : null;
  }

  /**
   * The lifesteal lines: one from every bitten wizard to every caster whose awake vines bite them, kept up while the bites
   * go on and faded out after; drawn as a dim stem with swellings creeping to the caster.
   */
  private updateDrains(dt: number): void {
    const D = VINE_FX.drain;
    for (const d of this.drains) d.on = false;
    for (const p of this.players) {
      const i = this.islands[p.islandId];
      if (!i || !p.alive || vineLayersBiting(i, p.id, this.isAwake) <= 0) continue;
      for (const s of i.vines) {
        if (s.by === p.id || s.layers <= 0 || !this.awake.has(s.by)) continue;
        let d = this.drainOf(p.id, s.by);
        if (!d) {
          const a = this.drainEnd(p.id);
          const b = this.drainEnd(s.by);
          if (!a || !b) continue;
          const side = this.sideOf(s.by);
          const glow = this.drainGlowPool.take(DRAIN[side].glow);
          const line = this.drainLinePool.take(DRAIN[side].stem);
          this.drains.push((d = { victim: p.id, by: s.by, side, shown: 0, on: true, t: Math.random() * D.flowMs, bites: [], a, b, glow, line }));
        }
        d.on = true;
      }
    }
    for (const b of this.drainBlobs) this.drainBlobPool.give(b);
    this.drainBlobs.length = 0;
    for (let k = this.drains.length - 1; k >= 0; k--) {
      const d = this.drains[k]!;
      d.side = this.sideOf(d.by);
      d.shown = Math.max(0, Math.min(1, d.shown + (d.on ? 1 : -1) * (dt / D.fadeMs)));
      if (!d.on && d.shown <= 0) {
        this.dropDrain(d);
        this.drains.splice(k, 1);
        continue;
      }
      d.t += dt;
      for (let j = d.bites.length - 1; j >= 0; j--) if ((d.bites[j]! += dt) >= D.biteMs) d.bites.splice(j, 1);
      d.a = this.drainEnd(d.victim) ?? d.a;
      d.b = this.drainEnd(d.by) ?? d.b;
      this.drawDrain(d);
    }
  }

  /** One lifesteal line: a curve arching between the two, a dim stem, swellings creeping along it to the caster. */
  private drawDrain(d: Drain): void {
    const D = VINE_FX.drain;
    const C = DRAIN[d.side];
    const { a, b } = d;
    const c = { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) - D.arch };
    const at = (u: number): Pt => ({
      x: (1 - u) * (1 - u) * a.x + 2 * (1 - u) * u * c.x + u * u * b.x,
      y: (1 - u) * (1 - u) * a.y + 2 * (1 - u) * u * c.y + u * u * b.y,
    });
    const breath = 1 + D.breath * Math.sin((d.t / D.breathMs) * Math.PI * 2);
    // The stem and the glow under it: one strip each along the same `steps` + 1 points.
    const n = D.steps;
    const gp = d.glow.geometry.points;
    const lp = d.line.geometry.points;
    let len = 0;
    let prev = at(0);
    for (let k = 0; k <= n; k++) {
      const p = k ? at(k / n) : prev;
      len += Math.hypot(p.x - prev.x, p.y - prev.y);
      gp[k]!.x = lp[k]!.x = p.x;
      gp[k]!.y = lp[k]!.y = p.y;
      prev = p;
    }
    d.glow.tint = C.glow;
    d.line.tint = C.stem;
    shapeRope(d.glow, D.glowW * breath);
    shapeRope(d.line, D.width * breath);
    d.glow.alpha = D.glowAlpha * d.shown;
    d.line.alpha = D.alpha * d.shown;
    // The swellings (0 at the victim, 1 at the caster): the steady flow, then the bites' extra ones; faded in and out at the ends.
    const heads: number[] = [];
    for (let k = 0; k < D.pulses; k++) heads.push(((d.t / D.flowMs + k / D.pulses) % 1 + 1) % 1);
    for (const t of d.bites) heads.push(easeInOut(t / D.biteMs));
    const tex = vineArt().glow;
    for (const h of heads) {
      const fade = Math.sin(Math.min(1, h * 6, (1 - h) * 6) * (Math.PI / 2));
      if (fade <= 0.02) continue;
      const p = at(h);
      const q = at(Math.min(1, h + 0.01));
      const o = at(Math.max(0, h - 0.01));
      const s = this.drainBlobPool.take(tex);
      s.tint = C.pulse;
      s.position.set(p.x, p.y);
      s.rotation = Math.atan2(q.y - o.y, q.x - o.x);
      s.scale.set((D.pulseLen * len * 1.3) / tex.width, ((D.width * breath + D.pulseW) * 1.9) / tex.height);
      s.alpha = Math.min(1, D.alpha * 1.25) * d.shown * fade;
      this.drainBlobs.push(s);
    }
  }

  private drainOf(victim: string, by: string): Drain | undefined {
    for (const d of this.drains) if (d.victim === victim && d.by === by) return d;
    return undefined;
  }

  private dropDrain(d: Drain): void {
    this.drainGlowPool.give(d.glow);
    this.drainLinePool.give(d.line);
  }

  /** A room ended or changed: drop everything. */
  clearAll(): void {
    for (const v of this.isl.values()) v.root.destroy({ children: true });
    this.isl.clear();
    this.warm = false;
    for (const v of this.rootViews.values()) v.root.destroy({ children: true });
    this.rootViews.clear();
    for (const [pid, v] of this.wraps) this.dropWrap(pid, v);
    for (const b of this.burns) b.loop.destroy();
    this.burns = [];
    for (const d of this.drops) this.dropPool.give(d.s);
    this.drops = [];
    for (const d of this.drains) this.dropDrain(d);
    this.drains = [];
    for (const b of this.drainBlobs) this.drainBlobPool.give(b);
    this.drainBlobs = [];
    for (const r of this.rings) if (r.m) this.ringPool.give(r.m);
    this.rings = [];
    this.prev.clear();
    this.leaves.clearAll();
    this.lights.clearAll();
  }
}

/** An owner's beat phase (ms): the same for all their plants, different between owners. */
function beatPhase(by: string): number {
  let h = 0;
  for (let k = 0; k < by.length; k++) h = (h * 31 + by.charCodeAt(k)) >>> 0;
  return h % VINE_FX.life.beatMs;
}

/** Slow in, slow out (0..1). */
function easeInOut(u: number): number {
  const v = Math.min(1, Math.max(0, u));
  return v < 0.5 ? 2 * v * v : 1 - 2 * (1 - v) * (1 - v);
}

/** 0 → 1 overshooting by about `o` before settling (a little bounce). */
function backOut(u: number, o: number): number {
  const s = o * 10;
  const t = u - 1;
  return 1 + t * t * ((s + 1) * t + s);
}

/** Mix two colours (u = 0: a, 1: b). */
function mixColor(a: number, b: number, u: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - u) + ((b >> s) & 255) * u);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
