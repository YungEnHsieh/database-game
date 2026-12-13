import { Application, Container, Graphics } from 'pixi.js';
import {
  FROST_STACKS_TO_FREEZE,
  INTENT_LOCK_MS,
  ISLAND_RADIUS,
  RAGE_MAX,
  SCORCH_WAVE_SPEED,
  WEAPONS,
  classifyTarget,
  isAllCaps,
  isScorched,
  matchPrefix,
  caseKey,
  scorchEnd,
  scorchHurts,
  vineLayersBiting,
  rootAwake,
  WORLD_H,
  WORLD_W,
  type Island,
  type PlayerState,
  type RoomState,
  type ScorchItem,
  type WeaponId,
} from '@typewizard/shared';
import type { ClientState, FxEvent } from '../state.js';
import { i18n } from '../i18n/index.js';
import { COLORS, SIZES, WEAPON_COLOR } from '../theme.js';
import { screenPx, setWorldScale } from './art.js';
import { PixelFx } from './pixelFx.js';
import { wipe } from './fxKit.js';
import { MissFx } from './missFx.js';
import { FloatingText } from './FloatingText.js';
import { ISLAND_PX, IslandView, islandBob, plateDrop, type IslandFrame } from './IslandView.js';
import { Vines } from './vineFx.js';
import { Ocean } from './Ocean.js';
import { Particles } from './Particles.js';
import { PlayerView } from './PlayerView.js';
import { ARCANE_FX } from './arcaneFx.js';
import { FROST_FX } from './frostFx.js';
import { FIRE_DENSITY, FIRE_FX } from './fireFx.js';
import { STAR_GOLD, StarFx, starLanding } from './starFx.js';
import type { WindFx } from './windFx.js';
import { END_DIR_T, Projectiles, SHOT_Y, arcPoint } from './Projectiles.js';
import { SelfBars } from './SelfBars.js';
import { SelfInput } from './SelfInput.js';
import { Vignette, type VignetteChannel } from './Vignette.js';
import { ThunderFx, type UltScene } from './thunderFx.js';
import { skinFxOf } from './staffSkinFx.js';
import { setStarRenderer } from './starFlow.js';
import { guideCue } from '../guideCue.js';
import { IDENTITY_MAP, ISLAND_BOUNDS, type Bounds, type LabelBox, type StageMap, isIdentity, islandBounds, phoneStageMap, spreadLabels } from './stageMap.js';

/** Screen space kept free for the DOM HUD (timer on top, small help text at the bottom). */
const HUD_TOP = 46;
const HUD_BOTTOM = 34;

/**
 * docs/SPEC-mobile-playable.md §1.4: the phone's stage — the canvas px kept free above it (the top bar) and below it (the
 * on-screen keyboard; both measured by phone/PhoneMatch.tsx), and the labels' counter-scale cap. Null on the desktop.
 */
export interface PhoneStage {
  top: number;
  bottom: number;
  labelMax: number;
}
/** §1.4: the labels' counter-scale cap on the desktop (the phone's comes in PhoneStage). */
const LABEL_MAX = 1.7;
/** §1.4 (phone): an island centre's least distance from the stage's left / right edge (the server's BODY_RX + EDGE_GAP). */
const PHONE_SIDE = 165;
/** §1.4 (phone): the plates and name tags keep this many screen px from the stage's edges and from each other. */
const LABEL_EDGE_PX = 4;
const LABEL_GAP_PX = 3;
/** §1.4 (phone): a plate moved aside keeps at least this many px of itself over its island's middle. */
const LABEL_HOLD_PX = 14;
const SHAKE_MS = 200;
const HIT_STOP_MS = 60;
/** Action colours for the unique-target preview (what the submit would do). */
const ACTION_COLOR = { enemy: COLORS.self, empty: COLORS.self, own: COLORS.self } as const;

/** Rename shatter: particles per old letter. */
const SHATTER_PER_LETTER = 4;

/**
 * v2.34.5 /tutorial: the spotlight's darkness (SPOT_LAYERS dark sheets, each with holes SPOT_RIM_STEP bigger than the
 * last, add up to about 0.6 outside and step down to clear at the edge: the soft rim), its hole's half-width, and the
 * height of the strips the sheets are drawn in (world units).
 */
const SPOT_DARK = 0x02070f;
const SPOT_LAYERS = 3;
const SPOT_LAYER_ALPHA = 0.26;
const SPOT_RIM_STEP = 7;
const SPOT_RX = 170;
const SPOT_ROW = 2;
/** docs/SPEC-tutorial-split.md §1.16: the bolts' alpha while the tutorial's clock is stopped. */
const SHOTS_FAINT = 0.35;

/** v2.34.5 /tutorial: an island being shown fades in this long while it rises SHOW_RISE world units into place. */
const SHOW_MS = 400;
const SHOW_RISE = 20;

/** v2.9 capsule avoidance: glide time between spots, clearance kept around obstacles, sideways search step. */
const CAPSULE_MOVE_MS = 150;
/** docs/SPEC-rage-ready-cue.md §1.2: the rage-ready ring's run over the screen and its starting flash (ms), and how far
 *  above my wizard's feet it starts (world units: the body's middle) */
const READY_RING_MS = 750;
const READY_RING_FLASH_MS = 200;
const READY_RING_BODY = 24;
/** docs/SPEC-wind-staff.md §2: a gust leaves from (and aims at) this far above a wizard's feet — where the aim line does. */
const WIND_BODY = 24;
const AVOID_MARGIN = 6;
const PUSH_STEP = 24;
const PUSH_MAX = 360;

type Rect = { x0: number; y0: number; x1: number; y1: number };

function rectsOverlap(a: Rect, b: Rect, m = 0): boolean {
  return a.x0 < b.x1 + m && a.x1 > b.x0 - m && a.y0 < b.y1 + m && a.y1 > b.y0 - m;
}

function rectHitsCircle(r: Rect, cx: number, cy: number, rad: number): boolean {
  const nx = Math.max(r.x0, Math.min(cx, r.x1));
  const ny = Math.max(r.y0, Math.min(cy, r.y1));
  return (nx - cx) ** 2 + (ny - cy) ** 2 < rad * rad;
}

/** Where my capsule sits: a spot relative to the wizard / island, plus whether it is flipped. */
interface CapsuleSpot {
  key: string;
  x: number;
  y: number;
  flip: boolean;
}

/** A fire-ultimate scorch ring spreading from where it landed (v2.7). */
interface Wave {
  x: number;
  y: number;
  /** Server time it landed (radius 0). */
  at: number;
  /** Radius at which the ring has passed every island and fades out. */
  maxR: number;
  /** Islands still waiting for the ring (ignite at `from`). */
  pending: ScorchItem[];
  /** Islands the ring sweeps without igniting (the caster's): flash white-blue when reached. */
  spared: { id: number; at: number }[];
}

/** Decorative islands drifting behind the lobby panel. */
const DECO = [
  { x: 210, y: 190, s: 1.1 },
  { x: 1370, y: 230, s: 0.9 },
  { x: 300, y: 700, s: 0.8 },
  { x: 1290, y: 690, s: 1.15 },
  { x: 800, y: 110, s: 0.6 },
  { x: 820, y: 800, s: 0.7 },
];

/** Floating damage number size: grows steeply with the damage (about 21 at 3, 32 at 10, 48 at 20, 72 at 35). */
const dmgSize = (amount: number): number => Math.round(Math.max(16, Math.min(76, 16 + amount * 0.16))); // scale-x10: per HP ÷10

/**
 * Assembles the vector scene: screen-space ocean, then a letterboxed world
 * (islands → players → projectiles → particles → island names → floating text).
 * Island names sit above every effect so they are always readable.
 */
export class GameScene {
  readonly app = new Application();
  private readonly ocean = new Ocean();
  private readonly world = new Container();
  private readonly decoLayer = new Container();
  private readonly islandLayer = new Container();
  private readonly playerLayer = new Container();
  private readonly labelLayer = new Container();
  /** Target lines (my unique match, enemies typing my island). Redrawn each frame. */
  private readonly lines = new Graphics();
  /** v2.38.2: the vine staff's effects (vineFx.ts); `vines.front` goes in front of the wizards. */
  private readonly vines = new Vines();
  /** Fire-ultimate scorch rings (v2.7). */
  private readonly waveG = new Graphics();
  private waves: Wave[] = [];
  private readonly selfInput = new SelfInput();
  private capsLock = false;
  /** SPEC-stale-client-ime §1.2: my last key went to an input method. */
  private ime = false;
  private readonly selfBars = new SelfBars();
  private readonly vignette = new Vignette();
  /** docs/SPEC-rage-ready-cue.md §1.2: the gold ring from my wizard over the whole screen when my rage fills (screen
   *  space, over the world and under the vignette); its start (render clock; -1 = none), centre and reach (screen px);
   *  my rage was full last frame (null = not seen yet this match: a rage already full then plays nothing) */
  private readonly readyRing = new Graphics();
  private ringAt = -1;
  private ringX = 0;
  private ringY = 0;
  private ringR = 0;
  private rageWasFull: boolean | null = null;
  /** SPEC-rage-skill §1.7: my rage last frame while playing (null: not playing / not seen), for the rage floats. */
  private rageSeen: number | null = null;
  /** §1.10: see setTypeTarget. */
  private typeTarget: string | null = null;
  /** docs/SPEC-tutorial-split.md §1.7: see setCaret. */
  private caretOn = false;
  /** v2.11: full-rage frame in the weapon's style. */
  /** v2.11 rage-full shake: ms left. */
  private particles!: Particles;
  private readonly pixelFx = new PixelFx();
  /** v2.30.3: the violet puff where a shot lands on an empty island (missFx.ts). */
  private readonly missFx = new MissFx();
  private projectiles!: Projectiles;
  /** docs/SPEC-star-staff.md: the star staff's clusters (over the bolts). */
  private readonly stars = new StarFx();
  /**
   * docs/SPEC-wind-staff.md: the wind staff's gusts (over the bolts), in `windLayer`. Its code is its own chunk, fetched once a
   * match has a wind staff in it (`needWind`), so the match's code (asset tier 3) stays the same size without it.
   */
  private winds: WindFx | null = null;
  private windLoad: Promise<void> | null = null;
  private readonly windLayer = new Container();
  /** docs/SPEC-star-staff.md: words (shooter:submit time) whose MISS was shown — one per word, not one per star. */
  private readonly starMissShown = new Set<string>();
  /** docs/SPEC-star-staff.md: words whose hit stop / shake / vignette played — once per word, not once per star. */
  private readonly starHitShown = new Set<string>();
  /** v2.36.2: the thunder staff's chain; v2.38 its tracking ultimate (thunderFx.ts). */
  private readonly thunder = new ThunderFx({
    shake: (px, ms) => this.shakeScreen(px, ms),
    hitStop: (ms) => (this.hitStop = Math.max(this.hitStop, ms)),
    zoom: (x, y, amount, ms) => {
      this.zoomAt = { x, y };
      this.zoomAmount = amount;
      this.zoomMs = ms;
      this.zoomT = 0;
    },
    // v2.39.1: the shop trail as an afterglow along the thunder's bolt (it has no bolt in flight to trail).
    afterglow: (l, color, ult, width, branchK, branchAlpha) => this.projectiles.trails.streak(l, color, ult, width, branchK, branchAlpha),
  });
  /** v2.38: a short zoom on a world point that springs back (the thunder strike). */
  private zoomAt = { x: 0, y: 0 };
  private zoomAmount = 0;
  private zoomMs = 1;
  private zoomT = -1;
  private worldScale = 1;
  /** v2.38: the ocean / sky clock, which stops while a thunder ultimate holds the background still. */
  private oceanT = 0;
  private lastT = 0;
  private readonly floaters = new FloatingText();
  /** Each player's hp as of the last frame (to spot burn damage). */
  private readonly lastHp = new Map<string, number>();
  private readonly islands = new Map<number, IslandView>();
  private readonly players = new Map<string, PlayerView>();
  private readonly deco: IslandView[] = [];
  /** v2.32.11: draw each island's next-name tag (the /settings switch, pushed in by the client; off by default). */
  private nextNameOn = false;
  /** v2.34.5 /tutorial: the islands lit by the spotlight (null: no spotlight) and the islands shown at all (null: every one). */
  private spot: number[] | null = null;
  private readonly spotG = new Graphics();
  private shown: Set<number> | null = null;
  /** v2.34.5: islands fading in (ms since they were shown). */
  private readonly showing = new Map<number, number>();
  private selfId: string | null = null;
  private islandsRef: Island[] | null = null;
  private roomKey = '';
  private worldX = 0;
  private worldY = 0;
  private shake = 0;
  private shakeAmp = 4;
  private hitStop = 0;
  /** Cached per frame: world y above which the self capsule must not go (timer zone). */
  private worldTopLimit = -40;
  private scorchAcc = new Map<number, number>();
  /** Counter-scale for island names / player labels (keeps them ~18 px on screen). */
  private labelScale = 1;
  private lastW = 0;
  private lastH = 0;
  /** World y below which nothing should be placed (bottom HUD strip). */
  private worldBottomLimit = 900;
  /** World x of the stage's left / right edges (the bubbles and my capsule keep inside; the world's on the desktop). */
  private worldLeftLimit = 0;
  private worldRightLimit = WORLD_W;
  /** v2.9 capsule avoidance: chosen spot and the 150 ms glide toward it. */
  private capSpot: CapsuleSpot | null = null;
  private capPos = { x: 0, y: 0 };
  private capFrom = { x: 0, y: 0 };
  private capMoveT = CAPSULE_MOVE_MS;
  private capFlip = false;
  /** docs/SPEC-mobile-playable.md §1.4: the phone's stage (null: the desktop's). */
  private phone: PhoneStage | null = null;
  /**
   * §1.4: where things are drawn — island positions as drawn = (x0 + x·kx, y0 + y·ky) in a stage of map.w × map.h world
   * units (scene/stageMap.ts); the identity on the desktop. Every island the scene reads goes through `view()`.
   */
  private map: StageMap = IDENTITY_MAP;
  /** §1.4: the island box the phone's map spreads (ISLAND_BOUNDS, widened to the room's islands) and the islands it was read from. */
  private bounds: Bounds = ISLAND_BOUNDS;
  private boundsSrc: Island[] | null = null;
  private viewSrc: Island[] | null = null;
  private viewMap: StageMap | null = null;
  private viewIslands: Island[] = [];
  private readonly viewRoom = {} as RoomState;
  /** This frame's room as drawn (`view()` of the state's). */
  private cur: RoomState | null = null;

  async init(host: HTMLElement): Promise<void> {
    await this.app.init({
      resizeTo: host, // v2.26: the host is the whole window except on /demo, which keeps a side column
      background: COLORS.seaOuter,
      // Pixel art: no MSAA. v2.23.12: no global pixel snapping — it made every slow movement (the sky's drift, the
      // clouds, the islands' and wizards' bob) step one whole pixel at a time. Layouts still land on whole pixels via
      // px(); only the pixel-art sprites (sheets not in SMOOTH_SHEETS) snap, set where they are made (art.ts).
      antialias: false,
      roundPixels: false,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      // docs/SPEC-pacing-blend-figures.md §1: no ticker loop of its own and no maxFPS — client.ts steps the ticker from
      // ui/frameClock.ts on every N-th screen refresh. Movement is time-based (deltaMS), so nothing changes speed.
      autoStart: false,
    });
    setStarRenderer(this.app.renderer);
    host.appendChild(this.app.canvas);
    this.app.canvas.style.imageRendering = 'pixelated';
    // Pixi's event system sets touch-action: none on the canvas, which blocks pinch-zoom on a phone; the scene takes no touch input.
    this.app.canvas.style.touchAction = 'auto';
    this.ocean.init();
    this.particles = new Particles(this.app.renderer);
    this.projectiles = new Projectiles(this.particles);
    this.labelLayer.addChild(this.selfBars);
    this.selfBars.visible = false;
    this.selfInput.visible = false;
    this.world.addChild(
      this.decoLayer,
      this.islandLayer,
      this.vines,
      this.lines,
      this.playerLayer,
      this.vines.front,
      this.projectiles,
      this.stars,
      this.windLayer,
      this.waveG,
      this.pixelFx,
      this.missFx,
      this.thunder,
      this.particles,
      this.labelLayer,
      this.spotG,
      this.selfInput,
      this.floaters,
    );
    this.app.stage.addChild(this.ocean, this.world, this.readyRing, this.vignette);
    DECO.forEach((d, i) => {
      const v = new IslandView(100 + i, `deco${i}`, '', false);
      v.position.set(d.x, d.y);
      v.scale.set(d.s);
      v.alpha = 0.9;
      this.decoLayer.addChild(v);
      this.deco.push(v);
    });
    this.fit();
    // After Pixi has resized the renderer (it queues window resizes to the next frame), not before.
    this.app.renderer.on('resize', () => this.fit());
  }

  /** docs/SPEC-mobile-playable.md §1.4: the phone's stage (null: back to the desktop's). */
  setPhoneStage(p: PhoneStage | null): void {
    const o = this.phone;
    if (o === p || (o && p && o.top === p.top && o.bottom === p.bottom && o.labelMax === p.labelMax)) return;
    this.phone = p;
    if (!p) {
      for (const v of this.islands.values()) v.setTagShift(0);
      for (const v of this.players.values()) v.setTagShift(0);
    }
    this.fit();
  }

  /**
   * §1.4: the room as drawn — the same object but for the islands, whose x / y are mapped (each one a thin layer over the
   * state's island, so names, scorches and vines stay live). The state's room itself when nothing is mapped (the desktop).
   */
  private view(room: RoomState | null): RoomState | null {
    if (!room) return room;
    // a new room's islands may reach past the strict box (a relaxed layout): the phone's map takes them in
    if (this.phone && room.islands !== this.boundsSrc) {
      this.boundsSrc = room.islands;
      const b = islandBounds(room.islands);
      const o = this.bounds;
      if (b.x0 !== o.x0 || b.x1 !== o.x1 || b.y0 !== o.y0 || b.y1 !== o.y1) {
        this.bounds = b;
        this.fit();
      }
    }
    const m = this.map;
    if (isIdentity(m)) return room;
    if (room.islands !== this.viewSrc || m !== this.viewMap) {
      this.viewSrc = room.islands;
      this.viewMap = m;
      this.viewIslands = room.islands.map(
        (i) =>
          Object.create(i, {
            x: { value: m.x0 + i.x * m.kx, enumerable: true },
            y: { value: m.y0 + i.y * m.ky, enumerable: true },
          }) as Island,
      );
    }
    return Object.assign(this.viewRoom, room, { islands: this.viewIslands });
  }

  /** An island as drawn (see `view`). */
  private isl(id: number): Island | undefined {
    return this.cur?.islands[id];
  }

  /** Letterbox the fixed logical world into the window, leaving room for the HUD. */
  private fit(): void {
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    const top = this.phone ? this.phone.top : HUD_TOP;
    // §1.6 (phone): a stage this short only happens under /tutorial's step bar; it shrinks rather than reach under the keyboard
    const availH = Math.max(this.phone ? 100 : 200, h - top - (this.phone ? this.phone.bottom : HUD_BOTTOM));
    let s = Math.min(w / WORLD_W, availH / WORLD_H);
    if (this.phone) {
      // docs/SPEC-mobile-playable.md §1.6: the islands' box and the room its labels need must fit the stage's height (the
      // map never closes in). A match always has the room; /tutorial's step bar can leave a short phone too little — then
      // everything is drawn smaller instead of islands sliding under the keyboard.
      const L0 = Math.max(1, Math.min(this.phone.labelMax, 0.95 / s));
      const need = this.bounds.y1 - this.bounds.y0 + PlayerView.headroom(L0) + plateDrop(L0, this.nextNameOn);
      s = Math.min(s, Math.max(0.05, (availH - 4 * LABEL_EDGE_PX) / need));
    }
    // Pixel-art sprites snap their scale so one art pixel = whole screen pixels.
    setWorldScale(s);
    this.ocean.resize(w, h, screenPx(ISLAND_PX)); // the sea's pixel = the islands' pixel
    for (const v of this.deco) v.layoutArt();
    this.world.scale.set(s);
    this.worldScale = s;
    this.labelScale = Math.max(1, Math.min(this.phone?.labelMax ?? LABEL_MAX, 0.95 / s));
    // §1.4: the phone spreads the island positions over the whole stage (the art keeps the scale s); the desktop does not.
    const L = this.labelScale;
    this.map = this.phone
      ? phoneStageMap({ aw: w / s, ah: availH / s, above: PlayerView.headroom(L) + LABEL_EDGE_PX / s, below: plateDrop(L, this.nextNameOn) + LABEL_EDGE_PX / s, side: PHONE_SIDE, bounds: this.bounds })
      : IDENTITY_MAP;
    this.thunder.setWorldSize(this.map.w, this.map.h);
    this.worldX = (w - this.map.w * s) / 2;
    this.worldY = top + (availH - this.map.h * s) / 2;
    this.world.position.set(this.worldX, this.worldY);
    this.floaters.textScale = this.labelScale;
    this.selfInput.scale.set(this.labelScale);
    this.selfBars.scale.set(this.labelScale);
    this.worldTopLimit = ((this.phone ? top + 4 : 6) - this.worldY) / s;
    this.worldBottomLimit = (h - (this.phone ? this.phone.bottom + 4 : 6) - this.worldY) / s;
    this.worldLeftLimit = this.phone ? -this.worldX / s : 0;
    this.worldRightLimit = this.phone ? (w - this.worldX) / s : WORLD_W;
    this.vignette.resize(w, h);
    for (const v of this.islands.values()) v.setLabelScale(this.labelScale);
    for (const v of this.players.values()) v.setLabelScale(this.labelScale);
  }

  /**
   * §1.4 (phone): the plates and the wizards' names + bars stay inside the stage's left / right edges, and of two plates
   * that cover each other the one farther from my typing (my capsule) moves aside (scene/stageMap.ts `spreadLabels`). Run
   * before the islands' and wizards' update, which place them; the plate rects the capsule and the bubbles avoid include it.
   */
  private spreadLabels(room: RoomState): void {
    if (!this.phone) return;
    const s = this.worldScale;
    const left = -this.worldX / s + LABEL_EDGE_PX / s;
    const right = (this.app.screen.width - this.worldX) / s - LABEL_EDGE_PX / s;
    const views: IslandView[] = [];
    const boxes: LabelBox[] = [];
    const me = room.players.find((p) => p.id === this.selfId);
    // my typing: the capsule over my wizard (where it was last frame), else my island
    const mine = me ? this.islands.get(me.islandId) : undefined;
    const at = this.selfInput.visible ? this.capPos : mine ? { x: mine.x, y: mine.y } : null;
    for (const v of this.islands.values()) {
      if (!v.visible) continue;
      const r = v.restPlateRect();
      const rank = v === mine ? -1 : at ? Math.hypot((r.x0 + r.x1) / 2 - at.x, (r.y0 + r.y1) / 2 - at.y) : v.islandId;
      views.push(v);
      boxes.push({ ...r, rank });
    }
    const dx = spreadLabels(boxes, left, right, LABEL_GAP_PX / s, LABEL_HOLD_PX / s);
    views.forEach((v, i) => v.setTagShift(dx[i]!));
    for (const v of this.players.values()) {
      const { l, r } = v.tagReach();
      v.setTagShift(Math.min(right - (v.x + r), Math.max(left - (v.x - l), 0)));
    }
  }

  /**
   * SPEC-rage-ready-cue §1.2: start the ring at my wizard's middle (screen px), reaching the farthest screen corner, and
   * have every plate but my island's glint when the ring gets to it (the ring's radius eases out: r = R(1 − (1 − u)²)).
   */
  private startReadyRing(room: RoomState, v: PlayerView, myIsland: number): void {
    // docs/SPEC-tutorial-headline.md §7: the ring and the glints run on the wall clock, so they play out even while the
    // tutorial's game clock is stopped (it stops the moment the bar fills)
    const now = performance.now();
    const o = this.world.toGlobal({ x: v.x, y: v.y - READY_RING_BODY });
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    this.ringX = o.x;
    this.ringY = o.y;
    this.ringR = Math.max(Math.hypot(o.x, o.y), Math.hypot(w - o.x, o.y), Math.hypot(o.x, h - o.y), Math.hypot(w - o.x, h - o.y));
    this.ringAt = now;
    for (const isl of room.islands) {
      if (isl.id === myIsland) continue;
      const iv = this.islands.get(isl.id);
      if (!iv) continue;
      const r = iv.plateRect();
      const c = this.world.toGlobal({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
      const d = Math.min(1, Math.hypot(c.x - o.x, c.y - o.y) / this.ringR);
      iv.glint(now + (1 - Math.sqrt(1 - d)) * READY_RING_MS);
    }
  }

  /** SPEC-rage-ready-cue §1.2: the ring, a soft band round a bright core, fading as it spreads; a flash at its start. */
  private drawReadyRing(now: number): void {
    const g = wipe(this.readyRing);
    if (this.ringAt < 0) return;
    const u = (now - this.ringAt) / READY_RING_MS;
    if (u >= 1 || u < 0) {
      if (u >= 1) this.ringAt = -1;
      return;
    }
    const r = this.ringR * (1 - (1 - u) ** 2);
    const a = 1 - u;
    const { ringX: x, ringY: y } = this;
    const flash = 1 - (now - this.ringAt) / READY_RING_FLASH_MS;
    if (flash > 0) {
      g.circle(x, y, 90).fill({ color: COLORS.gold, alpha: 0.25 * flash });
      g.circle(x, y, 45).fill({ color: 0xfff6dc, alpha: 0.45 * flash });
    }
    g.circle(x, y, r).stroke({ width: 46, color: COLORS.gold, alpha: 0.16 * a });
    g.circle(x, y, r).stroke({ width: 18, color: COLORS.gold, alpha: 0.38 * a });
    g.circle(x, y, r).stroke({ width: 5, color: 0xfff6dc, alpha: 0.9 * a });
  }

  /** v2.9 avoidance: my capsule is currently drawn under my island (read by scripts/screenshot.mjs). */
  get capsuleFlipped(): boolean {
    return this.capFlip && this.selfInput.visible;
  }

  /**
   * Called every frame. `dt` in ms; `selfInput` is the local (unacknowledged) buffer;
   * `inputStartedAt` its first letter's server time (v2.11 intent lock preview); `capsLock` from my last keydown.
   */
  render(state: ClientState, serverNow: number, dt: number, selfInput: string, inputStartedAt = 0, capsLock = false, ime = false): void {
    this.capsLock = capsLock;
    this.ime = ime;
    this.selfStartedAt = inputStartedAt;
    this.selfId = state.selfId;
    const t = performance.now();
    if (this.app.screen.width !== this.lastW || this.app.screen.height !== this.lastH) {
      this.lastW = this.app.screen.width;
      this.lastH = this.app.screen.height;
      this.fit();
    }
    // v2.38: the sea and sky hold still while a thunder ultimate's final lock / strike plays.
    const frameMs = this.lastT ? Math.min(100, t - this.lastT) : 0;
    this.lastT = t;
    if (!this.thunder.freeze) this.oceanT += frameMs;
    this.ocean.update(this.oceanT);
    // docs/SPEC-mobile-playable.md §1.4: everything below draws the islands where `view` puts them (the phone's map).
    const room = (this.cur = this.view(state.room));
    this.syncRoom(room, state.room);
    this.decoLayer.visible = !room;
    this.selfBars.visible = false;
    wipe(this.lines);
    wipe(this.spotG);
    if (!room) {
      this.selfInput.visible = false;
      this.vignette.update([], 0, dt, this.app.stage);
      this.deco.forEach((v, i) => {
        const d = DECO[i]!;
        v.x = d.x + Math.sin(t / 4000 + i) * 14;
        v.y = d.y + Math.cos(t / 5200 + i * 1.7) * 8;
        v.rotation = Math.sin(t / 7000 + i) * 0.03;
      });
      this.particles.update(dt);
      this.pixelFx.update(dt);
      this.missFx.update(dt);
      this.floaters.update(dt);
      return;
    }
    for (const e of state.fx) this.spawn(e, state, serverNow);
    state.fx.length = 0;

    // Hit-stop: scene animation holds for 60 ms (state / network keep running).
    const stopped = this.hitStop > 0;
    if (stopped) this.hitStop = Math.max(0, this.hitStop - dt);
    else {
      this.spreadLabels(room);
      this.updateIslands(room, state, serverNow, dt, selfInput);
      this.vines.update(
        dt,
        serverNow,
        room.islands,
        room.players,
        state.selfId ?? '',
        (pid) => {
          const v = this.players.get(pid);
          const p = state.player(pid);
          return v && p ? { x: v.x, y: v.y + islandBob(p.islandId, serverNow) } : null;
        },
        (id) => islandBob(id, serverNow),
      );
      this.updatePlayers(room, state, serverNow, dt, selfInput);
      // docs/SPEC-starry-staff.md: the trail renderer (trailFx.ts) draws a staff skin's trail (the old trail cosmetics stay
      // soft-deleted, docs/SPEC-wizard-locker.md)
      // docs/SPEC-star-staff.md: the stars still waiting in a dead caster's clusters went out with them (as on the server)
      for (const list of new Set([room.shots, state.room?.shots ?? []])) {
        for (let i = list.length - 1; i >= 0; i--) {
          const sh = list[i]!;
          if (sh.burst && sh.launchAt > serverNow && state.player(sh.pid)?.alive === false) list.splice(i, 1);
        }
      }
      this.stars.update(room.shots, serverNow, (s) => {
        const v = this.players.get(s.pid);
        if (!v) return null;
        return { letters: v.typedLetters(s.word, serverNow), tip: v.tipWorld({ x: 0, y: 0 }) };
      });
      this.projectiles.update(
        room.shots,
        (id) => this.isl(id),
        serverNow,
        dt,
        (s) => skinFxOf(state.player(s.pid)?.cosmetics, s.weapon)?.trail ?? null,
        // v2.28.3: a bolt leaves from its caster's staff tip.
        // docs/SPEC-star-staff.md: a star from where it waited in its cluster
        (s, out) => this.stars.originOf(s, out) ?? this.players.get(s.pid)?.tipWorld(out) ?? null,
        (s) => {
          const p = s.markPid ? state.player(s.markPid) : undefined;
          return p?.alive ? this.isl(p.islandId) : undefined;
        },
      );
      // docs/SPEC-wind-staff.md §2: a gust and the typing preview run from the caster's wizard to the wizard on the typed
      // island (the aim line's ends), so the fan is centred on them
      const body = (pid: string | null | undefined): { x: number; y: number } | null => {
        const v = pid ? this.players.get(pid) : undefined;
        return v ? { x: v.x, y: v.y - WIND_BODY } : null;
      };
      const towards = (isl: Island): { x: number; y: number } => body(isl.ownerId) ?? { x: isl.x, y: isl.y - 20 };
      if (!this.windLoad && room.players.some((p) => WEAPONS[p.weapon]?.gust)) this.needWind();
      this.winds?.update(room.shots, (id) => this.isl(id), serverNow, (s) => {
        const from = body(s.pid);
        const to = this.isl(s.to);
        return from && to ? { from, to: towards(to) } : null;
      });
      // docs/SPEC-wind-staff.md §2: a whirlwind at the feet of whoever the wind staff's ultimate pinned
      this.winds?.pinned(
        room.players.flatMap((p) => {
          const left = (p.pinnedUntil ?? 0) - serverNow;
          const v = this.players.get(p.id);
          return p.alive && left > 0 && v ? [{ pid: p.id, x: v.x, y: v.y, left }] : [];
        }),
        serverNow,
      );
      {
        const me = state.self;
        const gust = me ? WEAPONS[me.weapon]?.gust : undefined;
        const u = me && gust && me.teleportTo === null ? this.uniqueTarget(room, state, selfInput, serverNow) : null;
        const from = me ? body(me.id) : null;
        const enemy = u && me && u.isl.ownerId && u.isl.ownerId !== me.id;
        this.winds?.preview(
          enemy && from && gust && me
            ? { from, to: towards(u.isl), deg: isAllCaps(selfInput) && me.rage >= RAGE_MAX ? gust.ultDeg : gust.deg, k: Math.min(1, selfInput.length / Math.max(1, u.isl.name.length)) }
            : null,
          dt,
        );
      }
      this.updateWaves(serverNow);
      // v2.38: the background's particles hold still too while the thunder ultimate freezes it.
      const still = this.thunder.freeze;
      this.thunder.update(dt, serverNow, this.ultScene(state));
      for (const [pid, v] of this.players) v.setStorm(this.thunder.chargeOf(pid), this.thunder.darkOf(pid));
      if (!still) {
        this.particles.update(dt);
        this.pixelFx.update(dt);
        this.missFx.update(dt);
      }
      this.floaters.update(dt);
    }
    this.drawLines(room, state, serverNow, selfInput);
    this.updateSelf(room, state, serverNow, dt, selfInput);
    this.drawReadyRing(performance.now());
    this.avoidBubbles(room);
    this.drawSpotlight(room);

    // v2.38: the strike's zoom — in fast, springing back — keeps its world point still on screen.
    let zx = 0;
    let zy = 0;
    let zs = this.worldScale;
    if (this.zoomT >= 0) {
      if (!stopped) this.zoomT += dt;
      const u = this.zoomT / this.zoomMs;
      if (u >= 1) this.zoomT = -1;
      else {
        const k = u < 0.25 ? 1 - (1 - u / 0.25) ** 2 : (1 - (u - 0.25) / 0.75) ** 2;
        zs = this.worldScale * (1 + this.zoomAmount * k);
        zx = -(zs - this.worldScale) * this.zoomAt.x;
        zy = -(zs - this.worldScale) * this.zoomAt.y;
      }
    }
    this.world.scale.set(zs);
    if (this.shake > 0 && !stopped) {
      this.shake = Math.max(0, this.shake - dt);
      const k = (this.shake / SHAKE_MS) * this.shakeAmp;
      this.world.position.set(this.worldX + zx + (Math.random() * 2 - 1) * k, this.worldY + zy + (Math.random() * 2 - 1) * k);
    } else if (this.shake <= 0 || stopped) {
      this.world.position.set(this.worldX + zx, this.worldY + zy);
    }
  }

  private selfStartedAt = 0;

  /** docs/SPEC-wind-staff.md: fetch the wind staff's effects (once). */
  private needWind(): void {
    this.windLoad = import('./windFx.js').then(
      (m) => {
        this.winds = new m.WindFx();
        this.windLayer.addChild(this.winds);
      },
      () => {
        this.windLoad = null; // try again on a later frame
      },
    );
  }

  private shakeScreen(px: number, ms = SHAKE_MS): void {
    if (this.shake > 0 && this.shakeAmp > px) return;
    this.shakeAmp = px;
    this.shake = ms;
  }

  /** The island my buffer uniquely matches (and what a submit would do), or null. */
  private uniqueTarget(room: RoomState, state: ClientState, selfInput: string, now: number): { isl: Island; color: number } | null {
    const me = state.self;
    if (!me || !me.alive || !selfInput || room.phase !== 'playing') return null;
    let hit: Island | null = null;
    for (const isl of room.islands) {
      // Current name or the old name still in grace (v2.7).
      if (!matchPrefix(isl, selfInput, now)) continue;
      if (hit) return null;
      hit = isl;
    }
    if (!hit) return null;
    const kind = classifyTarget(hit, { ...me, inputStartedAt: this.selfStartedAt }, (pid) => !!state.player(pid)?.alive, now);
    // An ultimate aims in gold: red already means a typo.
    return { isl: hit, color: kind === 'enemy' && isAllCaps(selfInput) ? COLORS.gold : ACTION_COLOR[kind] };
  }

  /**
   * v2.28.3: how far a player's word is towards casting (letters typed / the name's length), when it uniquely names an
   * island — any island, mine included: every submit is a spell (shot, teleport or shield); else undefined.
   */
  private aimOf(room: RoomState, p: PlayerState, input: string, now: number): number | undefined {
    if (!input || !p.alive || room.phase !== 'playing') return undefined;
    let m: ReturnType<typeof matchPrefix> = null;
    for (const o of room.islands) {
      const mm = matchPrefix(o, input, now);
      if (!mm) continue;
      if (m) return undefined;
      m = mm;
    }
    return m ? Math.min(1, m.len / m.total) : undefined;
  }

  /** Enemies whose buffer is a prefix of MY island's name → dashed red line to me. */
  private threats(room: RoomState, state: ClientState, now: number): { pid: string; len: number }[] {
    const me = state.self;
    if (!me || !me.alive || me.teleportTo !== null || room.phase !== 'playing') return [];
    const mine = this.isl(me.islandId);
    if (!mine) return [];
    const out: { pid: string; len: number }[] = [];
    for (const p of room.players) {
      if (p.id === me.id || !p.alive || !p.input) continue;
      if (matchPrefix(mine, p.input, now)) out.push({ pid: p.id, len: p.input.length });
    }
    return out;
  }

  private drawLines(room: RoomState, state: ClientState, now: number, selfInput: string): void {
    const g = this.lines;
    if (room.phase !== 'playing') return;
    const me = state.self;
    // v2.38.1: every aim line is a butt-capped dashed line, dashes flowing toward the target island; fixed alpha 0.8,
    // only the width grows with the letters typed (of the name's length).
    const flow = (now / 20) % 23; // 50 px/s
    // Where a line to an island ends: the wizard standing on it, else the island itself.
    const endOf = (isl: Island): { x: number; y: number } => {
      const p = room.players.find((o) => o.alive && o.islandId === isl.id);
      const v = p ? this.players.get(p.id) : undefined;
      return v ? { x: v.x, y: v.y - 24 } : { x: isl.x, y: isl.y - 20 };
    };
    // My unique target, in the action colour. Drawn first, so a red line aimed at me stays on top of mine.
    const mv = me ? this.players.get(me.id) : undefined;
    const u = me && mv && me.alive ? this.uniqueTarget(room, state, selfInput, now) : null;
    if (me && mv && u && u.isl.id !== me.islandId) {
      const mx = mv.x;
      const my = mv.y - 24;
      const tx = u.isl.x;
      const ty = u.isl.y - 20;
      const d = Math.hypot(tx - mx, ty - my) || 1;
      const sx = mx + ((tx - mx) / d) * 26;
      const sy = my + ((ty - my) / d) * 26;
      const kk = Math.min(1, selfInput.length / Math.max(1, u.isl.name.length));
      dashed(g, sx, sy, tx, ty, 14, 9, flow);
      g.stroke({ width: 2.5 + 3.5 * kk, color: u.color, alpha: 0.8, cap: 'butt' });
    }
    // Enemies: a red line to whatever island they uniquely aim at (not only mine), also while I'm dead.
    for (const p of room.players) {
      if (p.id === me?.id || !p.alive || !p.input) continue;
      const ev = this.players.get(p.id);
      if (!ev) continue;
      let hit: Island | null = null;
      let k = 0;
      for (const isl of room.islands) {
        const m = matchPrefix(isl, p.input, now);
        if (!m) continue;
        if (hit) { hit = null; break; }
        hit = isl;
        k = Math.min(1, m.len / m.total);
      }
      if (!hit || hit.id === p.islandId) continue;
      const e = endOf(hit);
      dashed(g, ev.x, ev.y - 24, e.x, e.y, 14, 9, flow);
      g.stroke({ width: (2 + 4 * k) * (isAllCaps(p.input) ? 1.5 : 1), color: COLORS.enemy, alpha: 0.8, cap: 'butt' });
    }
  }

  /** docs/SPEC-newcomer-path.md §1.10 (/tutorial): the word the step asks for (null: none, and in a match) — my bubble marks the letters that do not fit it. */
  setTypeTarget(word: string | null): void {
    this.typeTarget = word;
  }

  /** docs/SPEC-tutorial-split.md §1.7: a blinking caret in my typing bubble (the tutorial: it shows, empty, before I type). */
  setCaret(on: boolean): void {
    this.caretOn = on;
  }

  /**
   * docs/SPEC-tutorial-split.md §1.16: the bolts in the air drawn see-through (the tutorial, while its clock is stopped on
   * a bolt that would otherwise hide the name to type). The layer's alpha only: nothing is redrawn.
   */
  setShotsFaint(on: boolean): void {
    this.projectiles.alpha = on ? SHOTS_FAINT : 1;
  }

  /** docs/SPEC-tutorial-split.md §1.9: CapsLock was on at my last key (the tutorial words its capitals hint by it). */
  get capsLockOn(): boolean {
    return this.capsLock;
  }

  /**
   * docs/SPEC-newcomer-path.md §1.10: how many letters of my word are right so far. /tutorial: against the word the step
   * asks for. A match: the longest start of it that begins some island's name (a name in grace too; mixed case fits
   * nothing, as on the plates). Outside play nothing is wrong.
   */
  private goodLetters(room: RoomState, input: string, now: number): number {
    if (this.typeTarget !== null) {
      let n = 0;
      while (n < input.length && input[n] === this.typeTarget[n]) n++;
      return n;
    }
    if (room.phase !== 'playing') return input.length;
    for (let n = input.length; n > 0; n--) {
      const part = input.slice(0, n);
      // Mixed case is wrong as a whole word, whatever its start fits.
      if (n < input.length && caseKey(input) === null) return 0;
      for (const isl of room.islands) if (matchPrefix(isl, part, now)) return n;
    }
    return 0;
  }

  /** My hints above my wizard, bars under my island, and the full-screen vignette. */
  private updateSelf(room: RoomState, state: ClientState, now: number, dt: number, selfInput: string): void {
    const me = state.self;
    const channels: VignetteChannel[] = [];
    let frost = 0;
    const v = me ? this.players.get(me.id) : undefined;
    const isl = me ? this.islands.get(me.islandId) : undefined;
    if (me && v && isl && me.alive && room.phase !== 'ended') {
      const playing = room.phase === 'playing';
      // SPEC-rage-ready-cue §1.2: my rage just filled → the ring, and the plates glint as it reaches them
      const full = me.rage >= RAGE_MAX;
      if (playing && full && this.rageWasFull === false) this.startReadyRing(room, v, me.islandId);
      this.rageWasFull = playing ? full : null;
      // SPEC-rage-skill §1.7: why my bar moved — the change (+17, +11, +8, +19, −6), or RESONANCE FADED when the hold ran out.
      // Back to 0 (an ultimate, a death) says nothing.
      const prevRage = this.rageSeen;
      this.rageSeen = playing ? me.rage : null;
      if (prevRage !== null && playing && me.rage !== prevRage && me.rage > 0) this.rageFloat(v, prevRage, me.rage);
      const frozen = now < me.frozenUntil;
      // Frost stacks: 1 = time to move (ice frame), 2 = the next frost hit freezes me (red, MOVE!).
      const frostLevel = playing && !frozen ? Math.min(FROST_STACKS_TO_FREEZE - 1, me.frostStacks) : 0;
      const frostWarn = frostLevel >= FROST_STACKS_TO_FREEZE - 1;
      // Bars first: the flipped capsule hangs under them.
      this.selfBars.visible = false; // the bars are drawn over my wizard now; this only keeps the geometry the hints hang from
      this.selfBars.update(me, isl.x, isl.labelBottom + 7, now, dt);
      const spot = this.capsuleSpot(room, v, isl);
      this.moveCapsule(spot, dt);
      this.selfInput.visible = true;
      this.selfInput.update({ x: this.capPos.x, y: this.capPos.y, flip: this.capFlip, text: selfInput, frostLevel, capsLock: this.capsLock, ime: this.ime, rageFull: full, now, dt });

      if (playing) {
        // v2.30.3: no full-screen sign of a ready ultimate any more (the gold flash, the wobble and the v2.11 border
        // are gone): the rage bar and the star behind the wizard show it (bars.ts, ultStar.ts; the staff orb's glow is
        // gone too, spec logo §7). The ultReady sound still plays (audio/wire).
        // v2.11: an enemy is typing my island in CAPS (an ultimate is coming): short red edge pulses.
        for (const t of this.threats(room, state, now)) {
          if (!isAllCaps(state.player(t.pid)?.input ?? '')) continue;
          channels.push({ color: COLORS.enemy, strength: 0.35 * Math.abs(Math.sin((now / 500) * Math.PI)) });
          break;
        }
        if (frozen) {
          const k = Math.min(1, (me.frozenUntil - now) / 250);
          channels.push({ color: COLORS.frost, strength: 0.55 * k });
          frost = k;
        } else if (frostWarn) {
          channels.push({ color: COLORS.frost, strength: 0.3 });
        }
        const here = this.isl(me.islandId);
        if (here && scorchHurts(here, now, me.id)) {
          channels.push({ color: COLORS.scorch, strength: 0.28 + 0.2 * Math.abs(Math.sin(now / 160)) });
        }
      }
      // Set once a frame: a visibility flip makes Pixi rebuild the whole stage's draw list (docs/SPEC-frontend-perf.md).
    } else this.selfInput.visible = false;
    this.vignette.update(channels, frost, dt, this.app.stage);
  }

  /** SPEC-rage-skill §1.7: a small float beside my rage bar (English in every locale, SPEC-caps-lock-hud). */
  private rageFloat(v: PlayerView, prev: number, rage: number): void {
    const at = this.floaters.toLocal(v.anchorPoint('rage'));
    const x = at.x + (SIZES.selfBarW / 2 + 18) * this.labelScale;
    if (prev >= RAGE_MAX && rage < RAGE_MAX) {
      this.floaters.spawn(x, at.y, 'RESONANCE FADED', { color: COLORS.rage, size: 18, life: 1200, rise: 20 });
      return;
    }
    const d = Math.round(rage - prev);
    // docs/SPEC-tutorial-headline.md §9: a gain floats up like an hp gain (its size, rise and ease); a loss stays small
    if (d > 0) this.floaters.spawn(x, at.y, `+${d}`, { color: COLORS.rage, size: dmgSize(d), life: 700, rise: 45, smooth: true });
    else if (d < 0) this.floaters.spawn(x, at.y, `\u2212${-d}`, { color: COLORS.muted, size: 15, life: 800, rise: 30 });
  }

  /**
   * v2.9 capsule avoidance. Candidates in priority order: over my wizard (default);
   * under my island's status bars (flipped, pointer up); flipped and pushed sideways
   * (toward the screen centre first); finally over the wizard pushed sideways. The
   * first one clear of every other island's name plate and body circle
   * (`ISLAND_RADIUS`) and inside the screen wins; the spot in use only needs to be
   * clear, others need an extra AVOID_MARGIN (no flicker at the edge). If none is
   * clear the default stays.
   */
  private capsuleSpot(room: RoomState, v: PlayerView, isl: IslandView): CapsuleSpot {
    const capH = 56 * this.labelScale;
    const above: CapsuleSpot = { key: 'above', x: v.x, y: Math.max(v.capsuleY - 6, this.worldTopLimit + capH), flip: false };
    const belowY = this.selfBars.y + this.selfBars.worldHeight + 6;
    const below: CapsuleSpot = { key: 'below', x: isl.x, y: belowY, flip: true };
    const obstacles: { plate: Rect; x: number; y: number }[] = [];
    for (const i of room.islands) {
      if (i.id === isl.islandId) continue;
      const ov = this.islands.get(i.id);
      if (ov) obstacles.push({ plate: ov.plateRect(), x: ov.x, y: ov.y });
    }
    const clear = (c: CapsuleSpot): boolean => {
      const m = this.capSpot && this.capSpot.key === c.key ? 0 : AVOID_MARGIN;
      const r = this.selfInput.rectAt(c.x, c.y, c.flip);
      if (r.x0 < this.worldLeftLimit + m || r.x1 > this.worldRightLimit - m || r.y0 < this.worldTopLimit || r.y1 > this.worldBottomLimit) return false;
      for (const o of obstacles) {
        if (rectsOverlap(r, o.plate, m)) return false;
        if (rectHitsCircle(r, o.x, o.y, ISLAND_RADIUS + m)) return false;
      }
      return true;
    };
    if (clear(above)) return above;
    if (clear(below)) return below;
    const toward = isl.x < this.map.w / 2 ? 1 : -1;
    for (const base of [below, above]) {
      for (let d = PUSH_STEP; d <= PUSH_MAX; d += PUSH_STEP) {
        for (const sgn of [toward, -toward]) {
          const c: CapsuleSpot = { key: `${base.key}${sgn * d}`, x: base.x + sgn * d, y: base.y, flip: base.flip };
          if (clear(c)) return c;
        }
      }
    }
    return above;
  }

  /** Glide the capsule to `spot` over 150 ms when the spot changes; otherwise follow it exactly. */
  private moveCapsule(spot: CapsuleSpot, dt: number): void {
    const prev = this.capSpot;
    if (!prev) {
      this.capPos = { x: spot.x, y: spot.y };
      this.capMoveT = CAPSULE_MOVE_MS;
    } else if (prev.key !== spot.key) {
      this.capFrom = { ...this.capPos };
      this.capMoveT = 0;
    }
    this.capSpot = spot;
    this.capFlip = spot.flip;
    if (this.capMoveT < CAPSULE_MOVE_MS) {
      this.capMoveT = Math.min(CAPSULE_MOVE_MS, this.capMoveT + dt);
      const k = 1 - (1 - this.capMoveT / CAPSULE_MOVE_MS) ** 3;
      this.capPos = { x: this.capFrom.x + (spot.x - this.capFrom.x) * k, y: this.capFrom.y + (spot.y - this.capFrom.y) * k };
    } else {
      this.capPos = { x: spot.x, y: spot.y };
    }
  }

  /**
   * v2.9: a typing bubble (mine too, v2.24) keeps clear of other islands' name plates and the screen's edges.
   * v2.28.3: it sits beside the head, behind the wizard by default; if that side would cover another island's name
   * plate or leave the world, it goes in front instead (if both would, it stays behind).
   */
  private avoidBubbles(room: RoomState): void {
    for (const p of room.players) {
      const v = this.players.get(p.id);
      const own = this.islands.get(p.islandId);
      if (!v || !own) continue;
      const blocked = (r: { x0: number; y0: number; x1: number; y1: number } | null): boolean => {
        if (!r) return false;
        if (r.y0 < this.worldTopLimit || r.x0 < this.worldLeftLimit || r.x1 > this.worldRightLimit) return true;
        for (const ov of this.islands.values()) if (ov !== own && rectsOverlap(r, ov.plateRect(), 2)) return true;
        return false;
      };
      v.setBubbleSide(blocked(v.bubbleRect(-1)) && !blocked(v.bubbleRect(1)) ? 1 : -1);
    }
  }

  /**
   * (Re)build island views when a new room arrives; tear everything down when it goes away. `room` is as drawn, `src` the
   * state's (docs/SPEC-mobile-playable.md §1.4: a new map on the phone — the window resized — only moves the views).
   */
  private syncRoom(room: RoomState | null, src: RoomState | null): void {
    if (!room || !src) {
      if (this.roomKey) this.clearRoom();
      return;
    }
    if (room.islands === this.islandsRef) return;
    this.islandsRef = room.islands;
    // Names change during a match (v2.7 renames): the layout key is ids + the server's positions only.
    const key = src.islands.map((i) => `${i.id}:${i.x},${i.y}`).join(',');
    if (key === this.roomKey) {
      for (const isl of room.islands) this.islands.get(isl.id)?.position.set(isl.x, isl.y);
      return;
    }
    this.clearRoom();
    this.roomKey = key;
    for (const isl of room.islands) {
      const v = new IslandView(isl.id, isl.name, isl.nextName);
      v.setNextVisible(this.nextNameOn);
      v.position.set(isl.x, isl.y);
      // Names live in their own layer above every effect.
      this.labelLayer.addChildAt(v.nameTag, 0);
      v.setLabelScale(this.labelScale);
      this.islandLayer.addChild(v);
      this.islands.set(isl.id, v);
    }
  }

  /** v2.32.11: show or hide the next-name tags (current islands now, new ones as they are built). */
  setNextNameVisible(on: boolean): void {
    this.nextNameOn = on;
    for (const v of this.islands.values()) v.setNextVisible(on);
    // docs/SPEC-mobile-playable.md §1.4: the phone's map keeps room under the lowest island for the tag
    if (this.phone) this.fit();
  }

  private clearRoom(): void {
    for (const v of this.islands.values()) {
      v.nameTag.destroy({ children: true });
      v.destroy({ children: true });
    }
    for (const v of this.players.values()) v.destroy({ children: true });
    this.islands.clear();
    this.showing.clear();
    this.players.clear();
    this.scorchAcc.clear();
    this.waves = [];
    this.waveG.clear();
    this.projectiles.clearAll();
    this.stars.clearAll();
    this.winds?.clearAll();
    this.pixelFx.clearAll();
    this.missFx.clearAll();
    this.thunder.clearAll();
    this.vines.clearAll();
    this.particles.clearAll();
    this.floaters.clearAll();
    this.lastHp.clear();
    this.roomKey = '';
    this.islandsRef = null;
    this.selfBars.snap();
    this.capSpot = null;
    this.vignette.clear();
    this.hitStop = 0;
    this.shake = 0;
    this.ringAt = -1;
    this.readyRing.clear();
    this.rageWasFull = null;
    this.rageSeen = null;
  }

  private updateIslands(room: RoomState, state: ClientState, now: number, dt: number, selfInput: string): void {
    const me = state.self;
    const mine = selfInput; // v2.14: case-sensitive (mixed case matches nothing → typo red)
    const playing = room.phase === 'playing';
    const focus = this.uniqueTarget(room, state, selfInput, now);
    let threat = 0;
    for (const t of this.threats(room, state, now)) threat = Math.max(threat, t.len);
    // docs/SPEC-first-match-teaches.md §1.7, docs/SPEC-game-guide.md §1.6: a game-guide match's danger mark on my island while its cue says to jump away;
    // §1.6: while it says to cast the ultimate, the opponent's plate in capitals (IslandView lays the name out again only when that flips)
    const cue = playing && room.guide && me && !state.spectating ? guideCue(room, me.id, now) : null;
    const danger = cue?.mode === 'dodge';
    const ultAt = cue?.mode === 'ult' ? cue.island : null;
    // v2.17 Monkeytype-style typing: compare my buffer with every current name letter by letter.
    // The plate(s) closest to it (most right letters; a tie shows on all of them) get one mark per
    // typed letter — right = green, wrong = red; the rest stay plain. A buffer that fits a name in
    // grace (v2.7) shows no marks: the old name is never shown, only its progress bar.
    const marksFor = new Map<number, (0 | 1 | 2)[]>();
    if (playing && mine) {
      let oldFit = false;
      for (const isl of room.islands) if (matchPrefix(isl, mine, now)?.old) oldFit = true;
      if (!oldFit) {
        const key = caseKey(mine); // null: mixed case matches nothing → every letter wrong
        const typedLower = (key ?? mine.toLowerCase()) as string;
        const rows: { id: number; marks: (0 | 1 | 2)[]; right: number }[] = [];
        for (const isl of room.islands) {
          const marks: (0 | 1 | 2)[] = [];
          let right = 0;
          for (let i = 0; i < isl.name.length; i++) {
            if (i >= typedLower.length) marks.push(0);
            else if (key !== null && typedLower[i] === isl.name[i]) {
              marks.push(1);
              right++;
            } else marks.push(2);
          }
          // docs/SPEC-typing-overflow.md: typed past the name = one extra wrong cell (the plate draws its letter outside).
          if (typedLower.length > isl.name.length) marks.push(2);
          rows.push({ id: isl.id, marks, right });
        }
        // A buffer whose first letter fits no island counts as not typed at all: no marks anywhere.
        const cands = rows.filter((r) => r.marks[0] === 1);
        const best = Math.max(0, ...cands.map((r) => r.right));
        for (const r of cands) if (r.right === best) marksFor.set(r.id, r.marks);
      }
    }
    for (const isl of room.islands) {
      const v = this.islands.get(isl.id);
      if (!v) continue;
      // A snapshot can carry a name the rename event did not (reconnect): sync it.
      if (v.name !== isl.name) this.renameView(v, isl.name, isl.nextName);
      // My prefix matches against the current name light the letters; matches against an old
      // name in grace (v2.7) light the capsule edge + a progress bar (the old name is not shown).
      // v2.11: enemy buffers no longer colour the plates (the red threat line stays).
      const sm = matchPrefix(isl, mine, now);
      const selfLen = sm && !sm.old ? sm.len : 0;
      const selfOld = sm && sm.old ? sm.len / sm.total : 0;
      const f: IslandFrame = {
        selfLen,
        occupant: isl.ownerId ? (isl.ownerId === state.selfId ? 'self' : 'enemy') : null,
        scorch: 0,
        ghost: 0,
        incoming: -1,
        incomingMine: !!me && me.islandId === isl.id,
        focus: focus && focus.isl.id === isl.id ? focus.color : null,
        dim: !!focus && focus.isl.id !== isl.id,
        threat: me && me.islandId === isl.id ? threat : 0,
        ...(danger && me && me.islandId === isl.id ? { danger: true } : {}),
        iced: 0,
        frozen: false,
        selfOld,
        marks: marksFor.get(isl.id) ?? null,
        over: mine.charAt(isl.name.length),
        typed: playing ? mine.length : 0,
        caps: mine.length > 0 && isAllCaps(mine),
        // docs/SPEC-tutorial-split.md §1.7: the plate whose name the tutorial asks for — its next letter blinks
        ...(this.typeTarget && isl.name === this.typeTarget.toLowerCase() ? { cueAt: rightLetters(mine, this.typeTarget), upper: isAllCaps(this.typeTarget) } : {}),
        ...(ultAt === isl.id ? { upper: true } : {}),
      };
      const owner = isl.ownerId ? state.player(isl.ownerId) : undefined;
      f.frozen = playing && !!owner && owner.alive && now < owner.frozenUntil;
      if (f.frozen && owner) f.thawInMs = owner.frozenUntil - now;
      if (playing && isl.ownerId && isl.ownerId !== state.selfId) {
        const o = state.player(isl.ownerId);
        f.iced = !!o && o.alive && now >= o.frozenUntil ? Math.min(FROST_STACKS_TO_FREEZE - 1, o.frostStacks) : 0;
      }
      // Burning only from the island's own start (the fire-ultimate ring reaches it, v2.7).
      if (isScorched(isl, now)) {
        f.scorch = Math.min(1, (scorchEnd(isl, now) - now) / 400);
        // Burning: a few painted sparks drifting up from the island (v2.23.4; the ground flames are drawn by IslandView).
        const every = 1000 / (FIRE_FX.burn.embers * FIRE_DENSITY);
        let a = (this.scorchAcc.get(isl.id) ?? 0) + dt;
        while (a >= every) {
          a -= every;
          // Fewer as the fire dies down (the scorch value fades over its last 400 ms).
          if (Math.random() > f.scorch) continue;
          const e = v.randomPoint();
          this.particles.spawn({
            x: e.x,
            y: e.y - 8,
            vx: (Math.random() - 0.5) * 14,
            vy: -22 - Math.random() * 16,
            drag: 0.3,
            color: 0xffffff,
            life: 1300 + Math.random() * 400,
            size: 14 + Math.random() * 4,
            endScale: 0.2,
            shape: 'ember',
            spin: (Math.random() - 0.5) * 4,
          });
        }
        this.scorchAcc.set(isl.id, a);
      }
      // v2.25.1: the intent lock's countdown, shown only while it really holds for me (shared/rules classifyTarget):
      // someone else left this island less than INTENT_LOCK_MS ago, I started my word before they left, and my word is
      // still on its way to this island's name (a prefix of it, or of an old name in grace). Switching to another
      // island, clearing the word or sending it ends it at once. Linear, so the ring runs out exactly when finishing
      // the name would teleport instead of shoot.
      if (
        me &&
        me.alive &&
        playing &&
        mine &&
        !isl.ownerId &&
        isl.vacatedBy !== null &&
        isl.vacatedBy !== me.id &&
        now - isl.vacatedAt < INTENT_LOCK_MS &&
        this.selfStartedAt <= isl.vacatedAt &&
        matchPrefix(isl, mine, now)
      ) {
        f.ghost = Math.max(0, 1 - (now - isl.vacatedAt) / INTENT_LOCK_MS);
      }
      // v2.11: every island shows enemy shots flying at it (an empty one you might teleport to too).
      if (me && me.alive) {
        for (const s of room.shots) {
          if (s.to !== isl.id || s.pid === me.id) continue;
          const k = Math.min(1, Math.max(0, (now - s.launchAt) / Math.max(1, s.arriveAt - s.launchAt)));
          f.incoming = Math.max(f.incoming, k);
        }
      }
      // v2.34.5 /tutorial: an island not shown yet is hidden (plate and tag too); a newly shown one fades in and rises.
      const shown = !this.shown || this.shown.has(isl.id);
      v.visible = v.nameTag.visible = shown;
      const age = this.showing.get(isl.id);
      const k = age === undefined ? 1 : 1 - (1 - Math.min(1, (age + dt) / SHOW_MS)) ** 3;
      v.y = isl.y + SHOW_RISE * (1 - k);
      v.alpha = k;
      if (age !== undefined) {
        if (k >= 1) this.showing.delete(isl.id);
        else this.showing.set(isl.id, age + dt);
      }
      v.update(f, now, dt);
      v.nameTag.alpha *= k;
    }
  }

  /**
   * v2.34.5 /tutorial: light only these islands (with whoever stands on them) and the one I stand on; null: no spotlight.
   * v2.34.7 §2: while it is on, the names and the dark sheet sit right over the wizards, so every shot effect (bolts,
   * trails, waves, bursts, particles) plays over the sheet, lit; off, both go back over the particles (constructor order).
   */
  setSpotlight(ids: number[] | null): void {
    this.spot = ids;
    // Pixi's setChildIndex takes the final index (the child is spliced out first), so "right after `anchor`" is the
    // anchor's index when the child sits before it, else one past it; already in place → no-op.
    const after = (child: Container, anchor: Container) => {
      const i = this.world.getChildIndex(anchor);
      this.world.setChildIndex(child, this.world.getChildIndex(child) < i ? i : i + 1);
    };
    after(this.labelLayer, ids ? this.playerLayer : this.particles);
    after(this.spotG, this.labelLayer);
  }

  /** v2.34.5 /tutorial: show only these islands (null: all); one that comes back fades in. */
  setShownIslands(ids: number[] | null): void {
    const next = ids ? new Set(ids) : null;
    for (const id of this.islands.keys()) if (this.shown && !this.shown.has(id) && (!next || next.has(id))) this.showing.set(id, 0);
    this.shown = next;
  }

  /**
   * v2.34.5 /tutorial: the screen goes dark except an ellipse round each lit island — its plate and tag, the wizard on
   * it and the bars / bubble over the head — with a soft rim at the edge. Redrawn every frame (islands rename,
   * wizards teleport).
   */
  private drawSpotlight(room: RoomState): void {
    if (!this.spot) return;
    const s = this.world.scale.x;
    const holes: { x: number; y: number; rx: number; ry: number }[] = [];
    const mine = room.players.find((p) => p.id === this.selfId)?.islandId;
    for (const id of new Set(mine === undefined ? this.spot : [...this.spot, mine])) {
      const v = this.islands.get(id);
      if (!v || !v.visible) continue;
      const owner = room.islands[id]?.ownerId;
      const pv = owner ? this.players.get(owner) : undefined;
      const top = pv?.visible ? pv.labelTop - 24 : v.y - 90;
      const bottom = v.labelBottom + 14;
      holes.push({ x: v.x, y: (top + bottom) / 2, rx: SPOT_RX, ry: ((bottom - top) / 2) * 1.2 });
    }
    // Each sheet is the screen minus the (possibly overlapping) ellipses, drawn as strips of rects: no holes to cut, so
    // it looks the same on WebGL and on the Canvas2D fallback (which has neither inverse masks nor reliable cut()).
    // ponytail: ~3 × 2 × (hole height / SPOT_ROW) rects rebuilt per frame; fine for one tutorial screen.
    const g = this.spotG;
    const x0 = -this.worldX / s - 40;
    const y0 = -this.worldY / s - 40;
    const x1 = x0 + this.app.screen.width / s + 80;
    const y1 = y0 + this.app.screen.height / s + 80;
    for (let i = 0; i < SPOT_LAYERS; i++) {
      const hs = holes.map((h) => ({ x: h.x, y: h.y, rx: h.rx + i * SPOT_RIM_STEP, ry: h.ry + i * SPOT_RIM_STEP }));
      const top = Math.max(y0, Math.min(y1, ...hs.map((h) => h.y - h.ry)));
      const bottom = Math.min(y1, Math.max(top, ...hs.map((h) => h.y + h.ry)));
      g.rect(x0, y0, x1 - x0, top - y0);
      g.rect(x0, bottom, x1 - x0, y1 - bottom);
      for (let y = top; y < bottom; y += SPOT_ROW) {
        const h = Math.min(SPOT_ROW, bottom - y);
        const mid = y + h / 2;
        const lit: [number, number][] = [];
        for (const e of hs) {
          const k = 1 - ((mid - e.y) / e.ry) ** 2;
          if (k > 0) lit.push([e.x - e.rx * Math.sqrt(k), e.x + e.rx * Math.sqrt(k)]);
        }
        lit.sort((a, b) => a[0] - b[0]);
        let x = x0;
        for (const [a, b] of lit) {
          if (a > x) g.rect(x, y, a - x, h);
          x = Math.max(x, b);
        }
        if (x < x1) g.rect(x, y, x1 - x, h);
      }
      g.fill({ color: SPOT_DARK, alpha: SPOT_LAYER_ALPHA });
    }
  }

  /** v2.34.5 /tutorial: where an intro card's arrow points — CSS px on the page (null: that wizard is not on screen). */
  /** docs/SPEC-tutorial-split.md §1.5: island `id`'s name plate in window px (the tutorial frames it); null when not drawn. */
  plateBox(id: number): { x0: number; y0: number; x1: number; y1: number } | null {
    const isl = this.islands.get(id);
    if (!isl || !isl.visible) return null;
    const pr = isl.plateRect();
    const a = this.world.toGlobal({ x: pr.x0, y: pr.y0 });
    const b = this.world.toGlobal({ x: pr.x1, y: pr.y1 });
    const r = this.app.canvas.getBoundingClientRect();
    return { x0: r.left + a.x, y0: r.top + a.y, x1: r.left + b.x, y1: r.top + b.y };
  }

  anchor(kind: 'selfHp' | 'foeHp' | 'selfRage' | 'selfBubble' | 'foeBubble' | 'foeIsland'): { x: number; y: number } | null {
    if (kind === 'foeIsland') {
      // docs/SPEC-first-match-path.md §1.1: just left of the name plate of the island the opponent stands on.
      let foe: PlayerView | undefined;
      for (const [id, pv] of this.players) if (id !== this.selfId) foe = pv;
      if (!foe || !foe.visible) return null;
      let isl: IslandView | undefined;
      for (const v of this.islands.values()) if (!isl || Math.hypot(v.x - foe.x, v.y - foe.y) < Math.hypot(isl.x - foe.x, isl.y - foe.y)) isl = v;
      if (!isl) return null;
      const pr = isl.plateRect();
      const g = this.world.toGlobal({ x: pr.x0 - 8, y: (pr.y0 + pr.y1) / 2 });
      const rect = this.app.canvas.getBoundingClientRect();
      return { x: rect.left + g.x, y: rect.top + g.y };
    }
    // docs/SPEC-tutorial-split.md §1.5: `foeHp` — the opponent's hp bar (the tutorial's labels sit over the wizards' names)
    const self = kind !== 'foeBubble' && kind !== 'foeHp';
    let v: PlayerView | undefined;
    for (const [id, pv] of this.players) if ((id === this.selfId) === self) v = pv;
    if (!v || !v.visible) return null;
    const p = v.anchorPoint(kind === 'selfHp' || kind === 'foeHp' ? 'hp' : kind === 'selfRage' ? 'rage' : 'bubble');
    const r = this.app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }

  private updatePlayers(room: RoomState, state: ClientState, now: number, dt: number, selfInput: string): void {
    const seen = new Set<string>();
    for (const p of room.players) {
      const isl = this.isl(p.islandId);
      if (!isl) continue;
      seen.add(p.id);
      let v = this.players.get(p.id);
      if (!v) {
        v = new PlayerView();
        v.setLabelScale(this.labelScale);
        v.position.set(isl.x, isl.y + SIZES.wizardFeetY);
        this.playerLayer.addChild(v);
        this.players.set(p.id, v);
      }
      if (p.teleportTo === null) v.position.set(isl.x, isl.y + SIZES.wizardFeetY);
      // Face the island being typed at (a unique match of the player's buffer); before the first
      // turn, face the middle of the sea.
      v.faceDefault(isl.x < this.map.w / 2 ? 1 : -1);
      const isSelf = p.id === state.selfId;
      // v2.28.3: my own wizard turns on my local buffer (the server's mirror of it comes a beat late).
      const input = isSelf ? selfInput : p.input;
      if (input) {
        let tgt: Island | null = null;
        let n = 0;
        for (const o of room.islands) {
          if (o.id !== p.islandId && matchPrefix(o, input, now)) {
            tgt = o;
            n++;
          }
        }
        if (n === 1 && tgt) v.turnToward(tgt.x - isl.x, tgt.y - isl.y);
      }
      // v2.28.3 cast: typing any island's name (mine too) charges the spell (the staff rises, the tip gathers).
      const aim = this.aimOf(room, p, input, now);
      // Burn damage: hp lost while standing on an island somebody else lit (hits reset lastHp in spawn()).
      const before = this.lastHp.get(p.id);
      this.lastHp.set(p.id, p.hp);
      if (before !== undefined && p.alive && p.hp < before && scorchHurts(isl, now, p.id)) {
        this.damageNumber(isl.x + 62, isl.y + 8, before - p.hp, 0.25);
      } else if (before !== undefined && p.alive && p.hp < before && vineLayersBiting(isl, p.id, (by) => rootAwake(state.player(by), now)) > 0) {
        // v2.31: vine damage, the scorch numbers in green.
        this.damageNumber(isl.x + 62, isl.y + 8, before - p.hp, 0.25, COLORS.vineDmg);
        // v2.38.2: the wrap squeezes, lifesteal motes fly to the vines' owners.
        this.vines.bitten(p.id, isl);
      } else if (before !== undefined && before > 0 && p.alive && p.hp > before) {
        // v2.31: the only heal is a vine owner's lifesteal.
        this.floaters.spawn(isl.x - 56, isl.y + 8, `+${p.hp - before}`, { color: COLORS.vineDmg, size: dmgSize(p.hp - before), life: 700, rise: 45, smooth: true });
      }
      v.update({ p, isSelf, input: isSelf ? selfInput : p.input, now, dt, bob: islandBob(p.islandId, now), ...(aim !== undefined ? { aim } : {}), ...(isSelf ? { good: this.goodLetters(room, selfInput, now), caret: this.caretOn && room.phase === 'playing' } : {}) });

      // Teleport channel: weapon-coloured trail.
      if (p.alive && p.teleportTo !== null && Math.random() < dt / 30) {
        this.particles.spawn({
          x: v.x + (Math.random() - 0.5) * 16,
          y: v.y - 14 + v.fig.y,
          vy: 30 + Math.random() * 30,
          vx: (Math.random() - 0.5) * 20,
          color: WEAPON_COLOR[p.weapon],
          life: 420,
          size: 5,
        });
      }
      // Thaw: the ice shatters.
      const frozen = now < p.frozenUntil;
      if (v.wasFrozen && !frozen && p.alive) {
        v.thawFlash(); // the island's frost fades (IslandView)
        this.iceChips(v.x, v.y - 20, FROST_FX.freeze.chips, 140);
      }
      v.wasFrozen = frozen;
      v.wasAlive = p.alive;
    }
    for (const [id, v] of this.players) {
      if (seen.has(id)) continue;
      v.destroy({ children: true });
      this.players.delete(id);
    }
  }

  // ---------------------------------------------------------------- one-shot effects

  /** A red damage number: size by amount, position jittered so a run of hits does not stack. */
  private damageNumber(x: number, y: number, amount: number, pop: number, color: number = COLORS.damage): void {
    const jx = (Math.random() - 0.5) * 36;
    const jy = (Math.random() - 0.5) * 24;
    this.floaters.spawn(x + jx, y + jy, String(amount), { color, size: dmgSize(amount), pop, life: 600 + Math.min(300, amount * 0.9), rise: 45, smooth: true });
  }

  private spawn(e: FxEvent, state: ClientState, now: number): void {
    const isl = (id: number) => this.isl(id);
    const selfId = state.selfId;
    switch (e.kind) {
      case 'launch': {
        const a = isl(e.from);
        const b = isl(e.to);
        const v = this.players.get(e.pid);
        if (a && b && v) v.fire(b.x - a.x, b.y - a.y, e.weapon, e.ult);
        break;
      }
      case 'hit': {
        const i = isl(e.islandId);
        if (!i) break;
        if (e.weapon === 'thunder') this.thunderLands(state, i, e.ult, e.shooterId, e.from, e.victimId);
        this.impact(i, e.weapon, e.ult, now, e.from === undefined ? undefined : isl(e.from), e.burst);
        // The wand's ultimate also turns the island violet and sends arcane pieces out along its ground (v2.23.5).
        if (e.weapon === 'wand' && e.ult) {
          this.islands.get(e.islandId)?.arcane();
          this.arcaneRing(i);
        }
        const v = e.victimId ? this.players.get(e.victimId) : undefined;
        // docs/SPEC-starry-staff.md: the shooter's staff skin brings its own hit
        v?.hurt(e.weapon, e.shooterId ? skinFxOf(state.player(e.shooterId)?.cosmetics, e.weapon)?.hit : undefined);
        // Big damage number beside the victim, clear of its labels.
        const x = i.x + 62;
        const y = i.y - 22;
        // The number's size follows the damage; each lands a little off the last.
        this.damageNumber(x, y, e.amount, e.ult ? 0.7 : 0.45);
        // Already applied to the state: do not count this drop as burn damage in updatePlayers.
        if (e.victimId) this.lastHp.set(e.victimId, state.player(e.victimId)?.hp ?? 0);
        if (e.shatter) {
          // Shatter the ice (v2.20: any projectile; the third stack has no shatter any more): its own
          // "+8" under the bolt's number in the colour of whoever froze the victim (their weapon's),
          // ice shards, plus the ice block bursting below.
          const thawer = state.player(e.thawBy ?? e.shooterId ?? '');
          this.damageNumber(x + 18, y + 34, e.shatter, 0.6, thawer ? WEAPON_COLOR[thawer.weapon] : COLORS.ice);
          for (let n = 0; n < 16; n++) {
            const a = (n / 16) * Math.PI * 2 + Math.random() * 0.4;
            const sp = 120 + Math.random() * 140;
            this.particles.spawn({
              x: i.x + Math.cos(a) * 14,
              y: i.y - 24 + Math.sin(a) * 14,
              vx: Math.cos(a) * sp,
              vy: Math.sin(a) * sp - 60,
              gravity: 360,
              color: n % 3 ? COLORS.ice : COLORS.white,
              life: 620,
              size: 6,
              shape: 'diamond',
              spin: 10,
            });
          }
        }
        if (e.thawed && v) {
          // v2.14 shatter the ice (v2.20: any weapon): the block breaks early — v2.23.6: painted ice chips fly off the wizard.
          this.iceChips(v.x, v.y - 30, FROST_FX.freeze.chips + 4, 200);
        }
        // v2.28.4: a struck wizard shows the purple shock ring instead of the island's white outline (PlayerView.hurt).
        if (!v) this.flash(e.islandId, 0.6);
        // docs/SPEC-star-staff.md: a word's stars hit 100 ms apart (the ultimate's 50): the hit stop, the shake and the red
        // vignette come once per word (its first star that hits) — per star they froze the scene over and over
        if (e.burst) {
          const key = `${e.shooterId}:${e.burst.at}`;
          if (this.starHitShown.has(key)) break;
          this.starHitShown.add(key);
          if (this.starHitShown.size > 50) this.starHitShown.clear();
        }
        this.hitStop = Math.max(this.hitStop, HIT_STOP_MS); // v2.38: never shortens the thunder strike's longer hold
        // Shake by weight: 90 dmg → 2 px, 220 dmg → 4 px, ultimate → 6 px (scale-x10).
        this.shakeScreen(e.ult ? 6 : Math.max(2, Math.min(4, 2 + ((e.amount + (e.shatter ?? 0) - 90) / 130) * 2)));
        if (e.victimId && e.victimId === selfId) {
          this.vignette.flash(COLORS.enemy, e.ult ? 0.85 : Math.min(0.75, 0.3 + e.amount / 450), 250);
        }
        break;
      }
      case 'blocked': {
        const i = isl(e.islandId);
        if (!i) break;
        if (e.weapon === 'thunder') this.thunderLands(state, i, e.ult, e.shooterId, e.from, e.victimId);
        const v = e.victimId ? this.players.get(e.victimId) : undefined;
        const from = e.from !== undefined ? isl(e.from) : undefined;
        // docs/SPEC-impact-on-block.md: the shot's own explosion where it struck, as on a hit
        this.impact(i, e.weapon, e.ult, now, from);
        // v2.28.5: the dome breaks (its painted flash where the shot struck, the pieces spreading and fading) — no
        // white flash, shower of shards or shake. Later shots inside the invulnerability window find no dome to break.
        if (v && e.broken) v.shieldBlock(from ? Math.sign(from.x - i.x) || 1 : 1);
        // Ricochet: sparks bounce back toward the shooter.
        if (from) {
          const base = Math.atan2(from.y - i.y, from.x - i.x);
          for (let n = 0; n < 10; n++) {
            const a = base + (Math.random() - 0.5) * 1.1;
            const sp = 180 + Math.random() * 160;
            this.particles.spawn({ x: i.x, y: i.y - 21, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: n % 3 ? WEAPON_COLOR[e.weapon] : COLORS.white, life: 380, size: 5, shape: 'spark', drag: 3 });
          }
        }
        this.floaters.spawn(i.x + 40, i.y - 40, 'BLOCKED', { color: COLORS.shield, size: 24, pop: 0.3 });
        break;
      }
      case 'dodged': {
        const i = isl(e.islandId);
        if (!i) break;
        if (e.weapon === 'thunder') this.thunderLands(state, i, e.ult, e.shooterId, e.from);
        // A shot that hits nothing: v2.30.3 a violet puff of smoke where it lands (was pixel smoke).
        // docs/SPEC-impact-on-block.md: an ultimate explodes there as on a hit instead
        // docs/SPEC-star-staff.md: a star that misses still bursts at its spot on the island; one MISS for the word
        if (e.burst) {
          this.impact(i, e.weapon, e.ult, now, undefined, e.burst);
          const key = `${e.shooterId}:${e.burst.at}`;
          if (this.starMissShown.has(key)) break;
          this.starMissShown.add(key);
          if (this.starMissShown.size > 50) this.starMissShown.clear();
        } else if (e.ult) this.impact(i, e.weapon, true, now, e.from === undefined ? undefined : isl(e.from));
        else this.missFx.play(i.x, i.y + SHOT_Y + 6);
        this.floaters.spawn(i.x, i.y - 46, 'MISS', { color: COLORS.muted, size: 22 });
        // docs/SPEC-first-match-teaches.md §1.7, docs/SPEC-game-guide.md §1.6: a game-guide match — a bolt aimed at me landed where I no longer stand
        const dodger = e.aimedAt && e.aimedAt === selfId && state.room?.guide ? this.players.get(e.aimedAt) : undefined;
        if (dodger) this.floaters.spawn(dodger.x, dodger.labelTop - 14, 'DODGE!', { color: COLORS.self, size: 32, pop: 0.5, life: 1100, rise: 30 });
        if (e.ult) this.shakeScreen(3);
        break;
      }
      case 'shield': {
        const i = isl(e.islandId);
        if (i) this.particles.burst(i.x, i.y - 21, 8, COLORS.shield, 120, { life: 350, size: 4 });
        this.players.get(e.pid)?.castSpell(); // v2.28.3: the staff goes up
        break;
      }
      // v2.28.3: teleportBegin needs nothing here — PlayerView plays the channel's effect (scene/teleportFx.ts).
      case 'teleport': {
        const to = isl(e.to);
        const v = this.players.get(e.pid);
        if (to && v) {
          // v2.28.3: the arrival effect plays on the new island; the origin's effect and ghost finish on the old one.
          const fromX = v.x;
          const fromY = v.y;
          v.position.set(to.x, to.y + SIZES.wizardFeetY);
          v.landed(fromX - v.x, fromY - v.y);
        }
        break;
      }
      case 'respawn': {
        this.players.get(e.pid)?.landed();
        if (e.pid === selfId) {
          this.selfBars.snap();
          this.vignette.holdGrey(false);
        }
        break;
      }
      case 'teleportCancel': {
        // v2.13: a freeze broke the channel — the bar shatters, the wizard stays (frozen) on its island.
        const v = this.players.get(e.pid);
        const i = isl(e.islandId);
        if (v) {
          v.channelCancelled();
          this.particles.burst(v.x, v.y + 8, 12, COLORS.ice, 150, { shape: 'diamond', life: 420, size: 5, spin: 8 });
        }
        if (i) this.floaters.spawn(i.x - 40, i.y - 46, 'INTERRUPTED', { color: COLORS.frost, size: 20, pop: 0.35, life: 800 });
        break;
      }
      case 'teleportFail': {
        const i = isl(e.islandId);
        if (i) this.floaters.spawn(i.x, i.y - 40, 'OCCUPIED', { color: COLORS.muted, size: 18 });
        break;
      }
      case 'death': {
        const i = isl(e.islandId);
        if (i) {
          // v2.28.4: the wizard's own death animation (PlayerView: magic fades, the hat falls) replaces the burst of
          // sparks, the white explosion and the particles.
          const label = e.cause === 'scorch' ? 'BURNED' : 'K.O.';
          this.floaters.spawn(i.x, i.y - 80, label, { color: COLORS.white, size: 26, life: 900 });
        }
        this.shakeScreen(6, 260);
        const kv = e.killerId ? this.players.get(e.killerId) : undefined;
        if (kv && e.killerId !== e.pid) this.floaters.spawn(kv.x, kv.labelTop - 14, 'KO', { color: COLORS.gold, size: 34, pop: 0.6, life: 1100, rise: 30 });
        if (e.pid === selfId) this.vignette.holdGrey(true); // grey until I respawn
        break;
      }
      case 'scorch': {
        const origin = isl(e.originIslandId);
        if (e.items.length <= 1 || !origin) {
          // Normal fire hit: the landing island catches fire at once.
          for (const it of e.items) this.ignite(it.islandId);
          break;
        }
        // Fire ultimate: a ring of fire spreads from the landing island; each island ignites
        // when it reaches it (= its `from`), the caster's island flashes as spared.
        const at = Math.min(...e.items.map((it) => it.from));
        const hit = new Set(e.items.map((it) => it.islandId));
        // docs/SPEC-mobile-playable.md §1.4: the ring runs in the server's world (its timing is the server's); drawn mapped (updateWaves).
        const room = state.room;
        const o = state.island(e.originIslandId) ?? origin;
        let maxR = 0;
        const spared: Wave['spared'] = [];
        for (const i of room?.islands ?? []) {
          const d = Math.hypot(i.x - o.x, i.y - o.y);
          maxR = Math.max(maxR, d);
          if (!hit.has(i.id)) spared.push({ id: i.id, at: at + (d / SCORCH_WAVE_SPEED) * 1000 });
        }
        this.waves.push({ x: origin.x, y: origin.y, at, maxR: maxR + 220, pending: e.items.slice(), spared });
        this.updateWaves(now);
        break;
      }
      case 'rename': {
        const v = this.islands.get(e.islandId);
        if (v) this.renameView(v, e.name, e.nextName);
        break;
      }
      case 'frost': {
        const v = this.players.get(e.pid);
        if (!v) break;
        // v2.30.3: no frost gems over the head any more (nor their shatter on the freeze); a stack tints the wizard.
        if (e.cause === 'hit' && e.stacks > e.prev) v.frostGain();
        break;
      }
      case 'stun': {
        // v2.31: STUN over the victim until the stun ends (battle floaters are English in every locale, SPEC-caps-lock-hud).
        const v = this.players.get(e.pid);
        if (v) this.floaters.spawn(v.x, v.labelTop - 8, 'STUN', { color: COLORS.thunder, size: 22, life: Math.max(200, e.until - now), rise: 0 });
        break;
      }
      case 'freeze':
        for (const pid of e.pids) {
          const v = this.players.get(pid);
          if (!v) continue;
          // v2.39.1: painted ice chips (the frost staff's own pieces) instead of the old pixel sparks and diamonds; the
          // burst itself is the bolt's painted impact (the ultimate's, bigger, on an ultimate freeze).
          this.iceChips(v.x, v.y - 24, FROST_FX.freeze.chips + 6, 220);
          this.floaters.spawn(v.x, v.labelTop - 8, 'FROZEN', { color: COLORS.frost, size: 22, life: 800 });
        }
        break;
      case 'ult': {
        const i = isl(e.islandId);
        if (i) {
          const owner = i.ownerId ? this.players.get(i.ownerId) : undefined;
          this.floaters.spawn(i.x, (owner?.labelTop ?? i.y - 90) - 8, 'ULTIMATE!', { color: COLORS.rage, size: 26, pop: 0.4, life: 900 });
          // v2.23.5: the wand's pieces from its painted sheet; the other staffs keep their plain dots.
          if (e.weapon === 'wand') {
            const n = Math.round(ARCANE_FX.ult.burst * FIRE_DENSITY);
            for (let k = 0; k < n; k++) {
              const a = (k / n) * Math.PI * 2 + Math.random() * 0.4;
              const sp = ARCANE_FX.ult.burstSpeed * (0.6 + Math.random() * 0.6);
              this.particles.spawn({ x: i.x, y: i.y - 21, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, drag: 2.2, color: 0xffffff, life: 420, size: k % 3 ? ARCANE_FX.ult.shardSize : ARCANE_FX.ult.moteSize, endScale: 0.2, shape: k % 3 ? 'shard' : 'twinkle', spin: (Math.random() - 0.5) * 3 });
            }
          } else this.particles.burst(i.x, i.y - 21, 16, WEAPON_COLOR[e.weapon], 200, { life: 450, size: 5 });
        }
        this.flash(e.islandId);
        break;
      }
      case 'miss':
        this.players.get(e.pid)?.stun();
        if (e.pid === selfId) {
          this.selfInput.miss(now);
          this.vignette.flash(COLORS.enemy, 0.5, 150);
          const w = this.selfInput.worldWidth;
          const cr = this.selfInput.rectAt(this.selfInput.x, this.selfInput.y, this.capFlip);
          for (let n = 0; n < 10; n++) {
            this.particles.spawn({
              x: this.selfInput.x + (Math.random() - 0.5) * w,
              y: (cr.y0 + cr.y1) / 2,
              vx: (Math.random() - 0.5) * 160,
              vy: -60 - Math.random() * 90,
              gravity: 400,
              color: COLORS.enemy,
              life: 480,
              size: 4,
            });
          }
        }
        break;
      case 'feedback':
        if (e.pid === selfId) this.selfInput.feedback(e.reason, e.target);
        break;
    }
  }

  /** Landing burst per weapon; ultimates are bigger and shake the screen. */
  private impact(i: Island, weapon: WeaponId, ult: boolean, now: number, from?: Island, burst?: { i: number; n: number; at: number }): void {
    // v2.23.4: a painted shot (scene/bolt.ts) swells or plays its impact loop where it lands, turned the
    // way it flew in (from the arc's end); staffs without one keep the pixel burst.
    // v2.28.3: the same tangent the bolt flew its last stretch on (Projectiles END_DIR_T), so the landing keeps its turn.
    const p0 = from ? arcPoint(from, i, END_DIR_T) : { x: i.x - 1, y: i.y + SHOT_Y };
    const q = from ? arcPoint(from, i, END_DIR_T + 0.02) : { x: i.x, y: i.y + SHOT_Y };
    // v2.28.3: the direction the bolt itself flew in at its end (its arc starts at the staff tip).
    const dir = (from && this.projectiles.endDir(from.id, i.id)) ?? Math.atan2(q.y - p0.y, q.x - p0.x);
    if (this.projectiles.flare(weapon, i.x, i.y + SHOT_Y, dir, ult, now)) return;
    // docs/SPEC-star-staff.md: a star bursts into little stars (no pixel burst)
    if (weapon === 'star') {
      // (the ultimate's homing stars strike the wizard, a normal word's are sprinkled over the island)
      const land = burst && !ult ? starLanding(burst) : { dx: 0, dy: SHOT_Y };
      const x = i.x + land.dx;
      const y = i.y + land.dy;
      this.particles.burst(x, y, ult ? 7 : 5, STAR_GOLD, ult ? 170 : 130, { shape: 'star', size: ult ? 16 : 12, life: 380, endScale: 0.1, spin: 6 });
      this.particles.burst(x, y, 4, 0xffffff, 90, { shape: 'twinkle', size: 10, life: 260 });
      return;
    }
    // v2.36.2: the thunder's landing is its chain / storm (thunderLands), no pixel burst.
    if (weapon === 'thunder') return;
    // docs/SPEC-wind-staff.md: a gust hitting: wind shreds blown on the way it blew, a pale puff (the hit ring is PlayerView's)
    if (weapon === 'wind') {
      const a = from ? Math.atan2(i.y - from.y, i.x - from.x) : 0;
      const x = i.x;
      const y = i.y + SHOT_Y;
      for (let n = 0; n < (ult ? 18 : 11); n++) {
        const d = a + (Math.random() - 0.5) * 1.3;
        const sp = 160 + Math.random() * 220;
        this.particles.spawn({ x, y, vx: Math.cos(d) * sp, vy: Math.sin(d) * sp, color: n % 3 ? 0xd8f3ee : 0xffffff, life: 360, size: 7, shape: 'spark', drag: 3.5, alpha: 0.9 });
      }
      this.particles.burst(x, y, ult ? 8 : 5, 0xeefbf8, 90, { shape: 'mote', size: ult ? 22 : 16, life: 340, endScale: 1.6, alpha: 0.5 });
      return;
    }
    // Pixel-art burst at the island's pixel size (a small one for a normal shot, a big one for an ultimate).
    this.pixelFx.boom(weapon, ult, i.x, i.y + SHOT_Y);
  }

  /**
   * v2.36.2: a thunder shot landed on `i` (hit, blocked or dodged): the ultimate's strike from its storm, or the chain
   * from the caster's staff tip (followed while it flickers; the caster's island when their wizard is not shown).
   */
  private thunderLands(state: ClientState, i: Island, ult: boolean, shooterId?: string, from?: number, victimId?: string): void {
    if (ult) {
      this.thunder.strike(shooterId ?? `island${i.id}`, i, this.ultScene(state), victimId, null);
      return;
    }
    const to = { x: i.x, y: i.y + SHOT_Y };
    const sv = shooterId ? this.players.get(shooterId) : undefined;
    const a = from !== undefined ? this.isl(from) : undefined;
    const start = sv?.tipWorld({ x: 0, y: 0 }) ?? (a ? { x: a.x, y: a.y + SHOT_Y } : null);
    if (!start) return;
    // Other living wizards a chain could jump to (only used when THUNDER_FX.chain.jumps > 0).
    const others: { x: number; y: number }[] = [];
    for (const [pid, v] of this.players) {
      if (pid === shooterId || pid === victimId || !state.player(pid)?.alive) continue;
      others.push({ x: v.x, y: v.y + SHOT_Y });
    }
    this.thunder.chain(start, to, sv ? (out) => sv.tipWorld(out) : null, others, null);
  }

  /** v2.38: what the thunder ultimate reads each frame: the shots, the wizards as drawn, the islands. */
  private ultScene(state: ClientState): UltScene {
    const tip = { x: 0, y: 0 };
    return {
      shots: state.room?.shots ?? [],
      wizard: (pid) => {
        const v = this.players.get(pid);
        if (!v || !state.player(pid)?.alive) return null;
        const t = v.tipWorld(tip);
        // v2.38: where the wizard is drawn, bob included (the strike circle sits on the feet seen on screen).
        const bob = v.bobY;
        return { x: v.x, feet: v.y + bob, head: v.headY + bob, tip: { x: t.x, y: t.y } };
      },
      island: (id) => this.isl(id),
    };
  }

  /**
   * v2.23.5 wand ultimate landing: a ring of arcane pieces (shards, motes, little stars from the painted sheet) pushed
   * out along the island's ground and fading — a low, flat spread, not a burst into the sky. Few pieces, short-lived.
   */
  private arcaneRing(i: Island): void {
    const n = Math.round(ARCANE_FX.ult.ring * FIRE_DENSITY);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.3;
      const sp = ARCANE_FX.ult.ringSpeed * (0.75 + Math.random() * 0.5);
      const shape = k % 3 === 0 ? 'mote' : k % 3 === 1 ? 'shard' : 'twinkle';
      this.particles.spawn({
        x: i.x + Math.cos(a) * 10,
        y: i.y + Math.sin(a) * 4,
        // flattened to the ground's ellipse, drifting up a little as they fade
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp * 0.4 - 12,
        drag: 2,
        color: 0xffffff,
        life: 520 + Math.random() * 200,
        size: shape === 'shard' ? ARCANE_FX.ult.shardSize : ARCANE_FX.ult.moteSize,
        endScale: 0.15,
        shape,
        spin: shape === 'shard' ? (Math.random() - 0.5) * 3 : 0,
      });
    }
  }

  /** v2.23.6: `n` painted ice chips (the frost sheet's loose crystals) thrown up and out from (x, y), falling and fading. */
  private iceChips(x: number, y: number, n: number, speed: number): void {
    const count = Math.round(n * FIRE_DENSITY);
    for (let k = 0; k < count; k++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.5;
      const sp = speed * (0.5 + Math.random() * 0.6);
      this.particles.spawn({
        x: x + (Math.random() - 0.5) * 24,
        y: y + (Math.random() - 0.5) * 24,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        gravity: 420,
        color: 0xffffff,
        life: 520 + Math.random() * 160,
        size: 12 + Math.random() * 4,
        endScale: 0.3,
        shape: 'chip',
        spin: (Math.random() - 0.5) * 6,
      });
    }
  }

  /** v2.7 rename: label flashes and types the new name in; the old letters shatter. */
  private renameView(v: IslandView, name: string, nextName: string): void {
    const old = v.setName(name, nextName);
    for (const l of old) {
      for (let n = 0; n < SHATTER_PER_LETTER; n++) {
        const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.6;
        const sp = 70 + Math.random() * 110;
        this.particles.spawn({
          x: l.x + (Math.random() - 0.5) * 8,
          y: l.y + (Math.random() - 0.5) * 10,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          gravity: 380,
          color: n % 2 ? COLORS.text : COLORS.gold,
          life: 420 + Math.random() * 160,
          size: 3 + Math.random() * 2,
          shape: n % 2 ? 'dot' : 'diamond',
          spin: 8,
        });
      }
    }
  }

  /** An island catches fire: flash + spark burst (its flames come from its scorch windows in updateIslands). */
  private ignite(islandId: number): void {
    this.flash(islandId, 0.8);
    const i = this.islandsRef?.[islandId];
    if (!i) return;
    // v2.23.4: painted flame fragments and sparks instead of plain dots.
    this.particles.burst(i.x, i.y, Math.round(8 * FIRE_DENSITY), 0xffffff, 140, { life: 500, size: 16, shape: 'flame', gravity: -60 });
    this.particles.burst(i.x, i.y - 10, Math.round(5 * FIRE_DENSITY), 0xffffff, 110, { life: 450, size: 10, shape: 'ember', gravity: -90, spin: 4 });
  }

  /** Fire-ultimate rings: radius from server time; ignite islands / flash the spared one as it passes. */
  private updateWaves(now: number): void {
    const g = wipe(this.waveG);
    if (!this.waves.length) return;
    const speed = SCORCH_WAVE_SPEED / 1000;
    this.waves = this.waves.filter((w) => {
      const r = Math.max(0, (now - w.at) * speed);
      for (let k = w.pending.length - 1; k >= 0; k--) {
        if (now < w.pending[k]!.from) continue;
        this.ignite(w.pending[k]!.islandId);
        w.pending.splice(k, 1);
      }
      for (let k = w.spared.length - 1; k >= 0; k--) {
        if (now < w.spared[k]!.at) continue;
        const v = this.islands.get(w.spared[k]!.id);
        if (v) {
          this.flash(v.islandId, 1);
          this.particles.burst(v.x, v.y - 22, 6, COLORS.white, 70, { life: 520, size: 26, shape: 'star', endScale: 0.3 });
          this.particles.burst(v.x, v.y - 16, 12, n2(COLORS.white, COLORS.shield), 150, { life: 450, size: 5 });
          this.floaters.spawn(v.x, v.y - 60, 'SPARED', { color: COLORS.shield, size: 18, life: 700 });
        }
        w.spared.splice(k, 1);
      }
      if (r > w.maxR && !w.pending.length) return false;
      const k = Math.min(1, r / w.maxR);
      const alpha = Math.max(0, 1 - k * 0.85);
      if (r > 1) {
        // Soft heat band behind the front, the bright front, and a hot inner edge. docs/SPEC-mobile-playable.md §1.4: the
        // server's circle, mapped (an ellipse on the phone).
        const { kx, ky } = this.map;
        const ring = (rr: number) => (kx === 1 && ky === 1 ? g.circle(w.x, w.y, rr) : g.ellipse(w.x, w.y, rr * kx, rr * ky));
        ring(Math.max(1, r - 26)).stroke({ width: 40, color: COLORS.scorch, alpha: 0.12 * alpha });
        ring(r).stroke({ width: 12, color: COLORS.scorch, alpha: 0.75 * alpha });
        ring(Math.max(1, r - 5)).stroke({ width: 4, color: 0xffc061, alpha: 0.9 * alpha });
        // Sparks riding the front.
        const n = Math.round(4 + r / 120);
        for (let i = 0; i < n; i++) {
          if (Math.random() > 0.5) continue;
          const a = Math.random() * Math.PI * 2;
          this.particles.spawn({
            x: w.x + Math.cos(a) * r * kx,
            y: w.y + Math.sin(a) * r * ky,
            vx: Math.cos(a) * 60,
            vy: Math.sin(a) * 60 - 50,
            color: Math.random() < 0.5 ? COLORS.scorch : 0xffc061,
            life: 380,
            size: 4 + Math.random() * 3,
            alpha: alpha,
            endScale: 0.2,
          });
        }
      }
      return true;
    });
  }

  private flash(islandId: number, strength = 1): void {
    const v = this.islands.get(islandId);
    if (v) v.flash = Math.max(v.flash, strength);
  }
}

function n2(a: number, b: number): number {
  return Math.random() < 0.5 ? a : b;
}

/** Dashed path from (x0,y0) to (x1,y1); `offset` scrolls the dashes along the line. Caller strokes. */
function dashed(g: Graphics, x0: number, y0: number, x1: number, y1: number, dash: number, gap: number, offset: number): void {
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len < 1) return;
  const ux = (x1 - x0) / len;
  const uy = (y1 - y0) / len;
  const period = dash + gap;
  for (let d = (offset % period) - period; d < len; d += period) {
    const a = Math.max(0, d);
    const b = Math.min(len, d + dash);
    if (b <= a) continue;
    g.moveTo(x0 + ux * a, y0 + uy * a).lineTo(x0 + ux * b, y0 + uy * b);
  }
}

/** docs/SPEC-tutorial-split.md §1.7: how many letters of `typed` match `word` from the start (the next one to type is there). */
function rightLetters(typed: string, word: string): number {
  let n = 0;
  while (n < typed.length && n < word.length && typed[n] === word[n]) n++;
  return n;
}
