import { CanvasSource, ColorMatrixFilter, Container, MeshPlane, Sprite, Texture, type ColorMatrix, type PointData, type Renderer } from 'pixi.js';
import { WEAPON_IDS, WIZARD_COLORS, type ColorSlot, type WeaponId } from '@typewizard/shared';
import { SPRITE_DIR } from '../assets/manifest.js';
import { assetUrl, loader } from '../assets/loader.js';
import { RIG_FILE, RIG_FRONTS, RIG_H, RIG_ORDER, RIG_PARENT, RIG_PARTS, STAFF as STAFF_FIT, type RigPart } from './wizardRigData.js';
import { STAFF_CANVAS, STAFF_FILES, STAFF_SKIN_CORES, STAFF_SKIN_FILES } from './staffArt.js';
import { NO_OUTFIT, OUTFIT_ART, outfitKey, staffKey, type Outfit, type OutfitArt } from './outfits/index.js';
import { swayOf, type CapeFlow, type Sway } from './outfits/sway.js';
import { StarSky } from './starFlow.js';
import { CORE_FRAMES, CORE_RES, paintCore } from './starCore.js';
import { ORB_FRAMES, ORB_PERIOD, paintOrb } from './orbCore.js';

/**
 * v2.28.3: the painted wizard in six layers (scripts/build-wizard-rig.py → `sprites/wizard_rig.png`):
 * robe, cape, hat, head (over the hat, cape and robe; its top is trimmed at build time where the band and
 * crown cover it and the cape's collar is in front of its neck), eyes and the staff hand (a mitten, no fingers), back to front, plus the staff
 * (`sprites/wizard_staff.png`) held behind the hand and moving with it. Proportions after the owner's concept
 * picture; fixed 3/4 front view; the robe hides the feet. Animated in code with plain moves, turns and scales
 * (two small meshes bend the hat tip and the cape's tail):
 *  - idle: the whole wizard floats up and down, the hat tip and the cape's tail sway (the head, hat and
 *    collar move as one so the trimmed edges stay hidden);
 *  - cast (`cast`, 0–1 envelope): the hand raises the staff upright over the hat;
 *  - attack (`attack`, 0–1 progress): a short wind-up, then the hand swings the staff forward;
 *  - eyes: their own brightness (`eyes`, 1 = as painted, 0 = dark, up to 2 = glowing), raised by casts.
 * Teleport (raise, lift, fly, land) is the cast pose plus PlayerView moving the whole figure.
 * The same rig draws the wizard in the scene and on the page (scene/figureRenderer.ts, docs/SPEC-pacing-blend-figures.md §3).
 */

/**
 * Figure pixels → art pixels: fixed (the concept-fit figure, 295.5 figure px tall, is 20 art px), so a part made
 * larger or smaller in scripts/build-wizard-rig.py (v2.28.3: a bigger hat, a smaller body) is larger or smaller on
 * screen too instead of the whole wizard being rescaled to one height.
 */
export const RIG_K = 20 / 295.5;
/** Height of the figure in art pixels (hem to hat tip). */
export const WIZARD_H = RIG_H * RIG_K;

/**
 * v2.28.6: the staff in the hand. One painted staff per weapon (scripts/build-staffs.py, no recolouring), each fitted
 * onto the old staff's place: the rig's numbers (wizardRigData.ts) stay — the hand, the turn at rest, the texture
 * resolution — and the grip and tip move with the larger canvas (STAFF_CANVAS: the old texture's origin in it).
 */
const STAFF = {
  ...STAFF_FIT,
  w: STAFF_CANVAS.w,
  h: STAFF_CANVAS.h,
  gx: STAFF_FIT.gx + STAFF_CANVAS.ox,
  gy: STAFF_FIT.gy + STAFF_CANVAS.oy,
  tx: STAFF_FIT.tx + STAFF_CANVAS.ox,
  ty: STAFF_FIT.ty + STAFF_CANVAS.oy,
} as const;

/**
 * docs/SPEC-starry-staff.md §7 a skin staff's floating core (its own picture on the staff's canvas, its middle on the tip): it bobs
 * up and down along the staff (CORE_BOB texture px, CORE_BOB_MS a beat), and an added copy of it breathes (CORE_GLOW_A0–A1) so it
 * glows. §9 it is a solid faceted gem turning about its own long axis (starCore.ts; CORE_SPIN_MS a turn), turned to the staff's lean.
 */
const CORE_BOB = 7;
const CORE_BOB_MS = 2200;
const CORE_GLOW_A0 = 0.1;
const CORE_GLOW_A1 = 0.3;
const CORE_SPIN_MS = 3600;

/** docs/SPEC-starry-staff.md §7–9: the core's bob (texture px, along the staff), its turn about its axis and its glow at time `t`. */
function corePose(t: number): { dy: number; spin: number; glow: number } {
  const a = (t / CORE_BOB_MS) * Math.PI * 2;
  return { dy: -CORE_BOB * (0.5 + 0.5 * Math.sin(a)), spin: (t / CORE_SPIN_MS) * Math.PI * 2, glow: CORE_GLOW_A0 + (CORE_GLOW_A1 - CORE_GLOW_A0) * (0.5 + 0.5 * Math.sin(a + 1.2)) };
}

/** Idle timings (ms). */
export const FLOAT_MS = 2000;
const TILT_MS = 2600;
const BLINK_EVERY_MS = 3400;
const BLINK_MS = 150;
const CAPE_MS = 1100;
/** Idle float (figure px, up and down) and how far behind it the cape's slight turn runs (radians of the float's beat). */
export const FLOAT = 4;
const FOLLOW = 0.6;
/** Bent parts: vertex grid of their meshes. */
const MESH_N = 9;
/** docs/SPEC-cape-flow.md: a flowing cape's shoulders move this share of its hem; the gusts' two slow periods (ms). */
const DOWN_MIN = 0.45;
const GUST_MS = 3700;
const GUST_MS2 = 5900;
/*
 * Hat tip sway and cape tail flutter: docs/SPEC-outfit-sway.md moved their regions and sizes into scene/outfits/sway.ts (per outfit
 * set). The hat's crown above `hatBendY` bends, and its drooping tip; the band and brim stay put — the head's trimmed top lines up
 * with the band. The cape left of `capeX` waves.
 */
/** Cast: the hand lifts the staff this far (figure px) and turns it this much nearer upright. */
const CAST_LIFT = 62;
const CAST_STAFF = 0.2;

export interface PartPose {
  dx: number;
  dy: number;
  rot: number;
  sx: number;
  sy: number;
}
export interface RigPose {
  parts: Record<RigPart, PartPose>;
  /** The staff's turn in the hand, on top of its rest turn. */
  staffRot: number;
  /** Eye brightness: 0 dark, 1 as painted, 2 glowing. */
  eyes: number;
  /** v2.28.3: the whole figure's lean about the hem (radians, + = forward in its own frame). */
  lean: number;
}

/** What drives a pose: time (ms, stops while frozen), a per-wizard phase, and the actions. */
export interface RigInput {
  t: number;
  phase: number;
  /** Hit, 0–1 envelope. */
  hurt: number;
  /** Staff raised (spell, shield, teleport), 0–1 envelope. */
  cast: number;
  /** Staff swing (firing): progress 0 → 1 through the swing; 0 = not swinging. */
  attack?: number;
  /** Eye brightness before the actions add to it (default 1). */
  eyes?: number;
  /** v2.28.3 cast: the whole figure leans about the hem (radians, + = forward); the cape and hat get extra turns
   * (the caller lags them behind the lean, so they swing a moment late and spring back). */
  lean?: number;
  capeKick?: number;
  hatKick?: number;
  /** v2.28.4 death: the hand (and the staff in it) sags, 0–1. */
  droop?: number;
  /** v2.28.4 death: how much of the hat tip's idle sway is left (1 = all, 0 = still), and an extra push of the tip (figure px, + = forward). */
  hatSway?: number;
  hatFlop?: number;
}

/** v2.28.4 death: the pieces that stay behind and fall to the ground (the rest of the wizard fades away). */
export type DropPart = 'hat' | 'staff';

/**
 * v2.28.4 death: a dropped piece placed in the figure's own frame (figure px, origin at the hem, before the figure's
 * lean): its pivot (the hat's joint, the staff's grip) at (x, y), turned `rot`, scaled (sx, sy) about the pivot.
 */
export interface DropPlace {
  x: number;
  y: number;
  rot: number;
  sx: number;
  sy: number;
}

const still = (): PartPose => ({ dx: 0, dy: 0, rot: 0, sx: 1, sy: 1 });
const smooth = (x: number) => x * x * (3 - 2 * x);

/** Attack keys: progress → hand move (figure px), hand turn and staff turn (radians). Wind-up, swing, settle. */
const SWING: readonly (readonly [number, number, number, number, number])[] = [
  [0, 0, 0, 0, 0],
  [0.18, -6, -12, -0.05, -0.2],
  [0.42, 22, -6, 0.1, 0.62],
  [0.6, 18, -4, 0.08, 0.52],
  [1, 0, 0, 0, 0],
];

function swing(p: number): [number, number, number, number] {
  for (let i = 1; i < SWING.length; i++) {
    const b = SWING[i]!;
    if (p <= b[0]) {
      const a = SWING[i - 1]!;
      const k = smooth((p - a[0]) / (b[0] - a[0]));
      return [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k, a[4] + (b[4] - a[4]) * k];
    }
  }
  return [0, 0, 0, 0];
}

/** The pose of every part (relative to rest, about its joint; the eyes' relative to the head). */
export function rigPose({ t, phase, hurt, cast, attack = 0, eyes = 1, lean = 0, capeKick = 0, hatKick = 0, droop = 0 }: RigInput): RigPose {
  const p = Object.fromEntries(RIG_ORDER.map((k) => [k, still()])) as Record<RigPart, PartPose>;
  const a = (t / FLOAT_MS) * Math.PI * 2 + phase;
  const float = -FLOAT * Math.sin(a);
  const tilt = Math.sin((t / TILT_MS) * Math.PI * 2 + phase * 1.7);
  // Idle: everything floats; the robe breathes a little about its hem.
  p.robe.dy = float;
  p.robe.sy = 1 + 0.012 * Math.sin(a + 0.4);
  p.robe.sx = 1 - 0.006 * Math.sin(a + 0.4);
  // The head is trimmed at build time to sit inside the clothes (under the brim's front edge, behind the
  // collar), so the head, the cape's collar and the hat move together: the cape only turns a hair about
  // its collar, the head only tilts a little about its neck (which sits on the collar), the hat follows the
  // head exactly. Their sway is in the hat tip and the cape's tail (the meshes), away from those edges.
  p.cape.dy = float + 2 * hurt;
  p.cape.rot = 0.008 * Math.sin(a - FOLLOW - 0.5) + 0.02 * hurt + capeKick;
  p.head.dy = float + 2 * hurt;
  p.head.rot = 0.02 * tilt - 0.08 * hurt - 0.05 * cast;
  const hx = RIG_PARTS.hat.px - RIG_PARTS.head.px;
  const hy = RIG_PARTS.hat.py - RIG_PARTS.head.py;
  const c = Math.cos(p.head.rot);
  const s = Math.sin(p.head.rot);
  p.hat.dx = p.head.dx + hx * c - hy * s - hx;
  p.hat.dy = p.head.dy + hx * s + hy * c - hy;
  p.hat.rot = p.head.rot + hatKick;
  // The hand: idle sway, raised by a cast, swinging on an attack, thrown up by a hit.
  const [sx, sy, sr, st] = attack > 0 && attack < 1 ? swing(attack) : [0, 0, 0, 0];
  p.hand.dy = float - CAST_LIFT * cast + sy - 8 * hurt + 10 * droop;
  p.hand.dx = 8 * cast + sx;
  p.hand.rot = 0.04 * Math.sin(a + 1.1) + sr - 0.15 * hurt + 0.2 * droop;
  // Blink: a short close every BLINK_EVERY_MS (offset per wizard); a hit squints.
  const bt = (t + phase * 1000) % BLINK_EVERY_MS;
  const blink = bt < BLINK_MS ? Math.sin((bt / BLINK_MS) * Math.PI) : 0;
  p.eyes.sy = Math.min(1 - 0.9 * blink, 1 - 0.65 * hurt);
  const swingGlow = attack > 0 && attack < 1 ? Math.sin(attack * Math.PI) : 0;
  return {
    parts: p,
    lean,
    staffRot: CAST_STAFF * cast + st,
    eyes: Math.max(0, Math.min(2, eyes + 0.6 * cast + 0.5 * swingGlow - 0.4 * hurt)),
  };
}

/** How far a point of a bent part moves (figure px, part at rest): the hat tip sways, the cape's tail waves. */
/** docs/SPEC-cape-flow.md: the wind's swell for a flowing cape (1 ± `gust`, over a few seconds, per wizard). */
function gustOf(f: CapeFlow, input: RigInput): number {
  const tau = Math.PI * 2;
  return 1 + f.gust * (0.6 * Math.sin((input.t / GUST_MS) * tau + input.phase) + 0.4 * Math.sin((input.t / GUST_MS2) * tau + 1.7 + input.phase * 0.5));
}

/**
 * docs/SPEC-cape-curl.md: how far a point of the cape's curl layer moves on top of the cape's own bend (figure px): nothing within
 * `feather` of the root, the most at `reach`; a side-to-side rock whose phase falls with the distance from the root (the tips follow
 * late), swelling with the cape's gusts.
 */
function curlSway(x: number, y: number, input: RigInput, f: CapeFlow, curl: CurlArt, out: { x: number; y: number }): void {
  out.x = 0;
  out.y = 0;
  const c = f.curl;
  if (!c) return;
  const r = curl.root;
  let h = Infinity;
  for (let i = 0; i + 3 < r.length; i += 2) {
    const ax = r[i]!;
    const ay = r[i + 1]!;
    const dx = r[i + 2]! - ax;
    const dy = r[i + 3]! - ay;
    const k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    h = Math.min(h, Math.hypot(x - ax - k * dx, y - ay - k * dy));
  }
  let w: number;
  if (curl.tip && curl.tipRoot) {
    // docs/SPEC-cape-curl.md §4: the most at the tip — still at the root, fading away from the tip over the curls' reach
    const fromRoot = Math.max(0, Math.min(1, (h - curl.feather) / (curl.tipRoot - curl.feather)));
    const nearTip = Math.max(0, 1 - Math.hypot(x - curl.tip[0], y - curl.tip[1]) / curl.reach) ** 1.2;
    w = fromRoot * nearTip;
  } else w = Math.max(0, Math.min(1, (h - curl.feather) / (curl.reach - curl.feather))) ** 1.2;
  if (w === 0) return;
  const a = (input.t / c.period) * Math.PI * 2 + input.phase * 0.7 - h * c.travel + 0.9;
  const size = c.wave * gustOf(f, input) * w;
  out.x = size * Math.sin(a);
  out.y = size * c.lift * Math.cos(a);
}

function bend(part: RigPart, x: number, y: number, input: RigInput, sw: Sway, out: { x: number; y: number }): void {
  out.x = 0;
  out.y = 0;
  if (part === 'hat') {
    const up = Math.max(0, Math.min(1, (sw.hatBendY - y) / (sw.hatBendY + RIG_H)));
    const side = Math.max(0, Math.min(1, (sw.hatTipX - x) / (sw.hatTipX - sw.hatTipEnd))) ** 1.5 * Math.max(0, Math.min(1, (sw.hatTipY - y) / sw.hatTipFade));
    const w = Math.min(1, up * up + side);
    if (w === 0) return;
    const sway = input.hatSway ?? 1;
    const s = sway * Math.sin((input.t / TILT_MS) * Math.PI * 2 + input.phase * 1.7 - 1.4) - 1.5 * input.hurt;
    out.x += sw.hatSway * w * s + w * (input.hatFlop ?? 0);
    out.y += sway * sw.hatSway * 0.4 * w * Math.cos((input.t / TILT_MS) * Math.PI * 2 + input.phase * 1.7 - 1.4);
  } else if (part === 'cape' && x < sw.capeX && sw.capeFlow) {
    // docs/SPEC-cape-flow.md: the flowing cape
    const f = sw.capeFlow;
    const side = Math.min(1, (sw.capeX - x) / (sw.capeX - sw.capeEnd)) ** 1.4;
    const down = Math.max(0, Math.min(1, (y - f.top) / (f.bottom - f.top)));
    const dm = f.downMin ?? DOWN_MIN;
    const w = side * (dm + (1 - dm) * down);
    const d = Math.hypot(x - RIG_PARTS.cape.px, y - RIG_PARTS.cape.py);
    const tau = Math.PI * 2;
    const t = input.t;
    const gust = gustOf(f, input);
    const a1 = (t / f.period) * tau + input.phase - d * f.travel;
    const a2 = (t / f.ripplePeriod) * tau + input.phase * 1.3 - d * f.rippleTravel + 1.3;
    const size = f.wave * gust * w;
    out.y += size * (Math.sin(a1) + f.ripple * Math.sin(a2)) + f.flutter * w * w * w * Math.sin((t / f.flutterPeriod) * tau - d * 0.12);
    out.x += size * (f.lift ?? 0.4) * Math.cos(a1) - 4 * w * input.hurt;
  } else if (part === 'cape' && x < sw.capeX) {
    const w = Math.min(1, (sw.capeX - x) / (sw.capeX - sw.capeEnd)) ** 1.5;
    const a = (input.t / CAPE_MS) * Math.PI * 2 + input.phase + x * 0.04;
    out.y += sw.capeWave * w * Math.sin(a);
    out.x += sw.capeWave * 0.35 * w * Math.cos(a) - 4 * w * input.hurt;
  }
}

/** Parts bent with a mesh in the scene (the others are plain sprites). */
const BENT: ReadonlySet<RigPart> = new Set(['hat', 'cape']);

/** A part's picture size and its top-left in figure px (the joint it turns about is always RIG_PARTS'). */
export interface PartBox {
  ox: number;
  oy: number;
  w: number;
  h: number;
}

export interface WizardLook {
  /** One canvas per part (recoloured from; the dropped hat's painted points): the art's own colours for every weapon — only the staff changes. */
  canvases: Record<RigPart, HTMLCanvasElement>;
  textures: Record<RigPart, Texture>;
  /** docs/SPEC-outfit-art.md: where each part's picture sits (an outfit piece has its own size and place). */
  boxes: Record<RigPart, PartBox>;
  /**
   * docs/SPEC-outfit-art.md §3, §9: layers drawn again over what is in front of their part, moving with it — `robe`: the robe seen
   * through the cape's open front (over the cape, under the head); `hat`: an outfit hat's part in front of the head (over the head
   * and eyes, under the hand). null: none.
   */
  fronts: Record<FrontPart, Cut | null>;
  /** docs/SPEC-outfit-academy-cape.md: the body's whole cape under the robe (moving and bending with the cape); null: none. */
  capeBack: Cut | null;
  /** docs/SPEC-cape-curl.md: the body's cape curls (drawn right over the cape, moving with it) and where they grow from; null: none. */
  curl: (Cut & { art: CurlArt }) | null;
  /** docs/SPEC-hat-charm.md: the hat's charm (drawn right over the hat, swinging about `pivot`, figure px); null: none. */
  charm: (Cut & { pivot: [number, number] }) | null;
  /** docs/SPEC-star-flow.md: where the starry sky shows on the cape, its curls and inside the hat (masks); null: none. */
  stars: Record<StarPart, Cut | null>;
  /** The weapon's own painted staff. */
  staffCanvas: HTMLCanvasElement;
  staff: Texture;
  /** docs/SPEC-starry-staff.md §7: the staff skin's floating core (same canvas as the staff), or null. */
  staffCore: { canvas: HTMLCanvasElement; texture: Texture; tx: number; ty: number; axis: number; gem: HTMLCanvasElement; paint: CorePainter; behind: boolean } | null;
}

/** docs/SPEC-amethyst-staff.md: how a floating core is drawn each frame — the starry staff's solid gem (starCore.ts) or a turning orb (orbCore.ts). */
type CorePainter = (gem: HTMLCanvasElement, spin: number, out: HTMLCanvasElement) => void;

/** An image on its own canvas. */
/** A picture: a decoded image or a canvas. */
type Pic = HTMLImageElement | HTMLCanvasElement;

function canvasOf(img: Pic): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
  c.height = img instanceof HTMLImageElement ? img.naturalHeight : img.height;
  c.getContext('2d')!.drawImage(img, 0, 0);
  return c;
}

const textureOf = (c: HTMLCanvasElement) => new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear', autoGenerateMipmaps: true }) });

/**
 * docs/SPEC-star-flow-gpu.md: the starry staff's gem turned `spin`, as a texture. The gem looks the same every quarter turn (four
 * sides, each carrying the same painting), so that quarter is cut into CORE_FRAMES pictures, each painted and uploaded the first time
 * it is shown and kept: after the first quarter turn nothing is painted or uploaded any more.
 * docs/SPEC-amethyst-staff.md: the same for the amethyst orb — its facets come back after a whole turn (ORB_PERIOD of `spin`), cut
 * into ORB_FRAMES pictures.
 */
const gemFrames = new WeakMap<HTMLCanvasElement, (Texture | undefined)[]>();
function gemTexture(core: { gem: HTMLCanvasElement; paint: CorePainter; behind: boolean }, spin: number): Texture {
  const q = core.behind ? ORB_PERIOD : Math.PI / 2;
  const n = core.behind ? ORB_FRAMES : CORE_FRAMES;
  const i = Math.floor(((((spin % q) + q) % q) / q) * n) % n;
  let list = gemFrames.get(core.gem);
  if (!list) gemFrames.set(core.gem, (list = []));
  let tex = list[i];
  if (!tex) {
    const c = document.createElement('canvas');
    core.paint(core.gem, (i * q) / n, c);
    list[i] = tex = textureOf(c);
  }
  return tex;
}

/** The parts that can have a front layer, and the part each front is drawn just before (docs/SPEC-outfit-art.md §3). */
export type FrontPart = 'robe' | 'hat';
const FRONT_BEFORE: Readonly<Record<FrontPart, RigPart>> = { robe: 'head', hat: 'hand' };
/**
 * docs/SPEC-hat-under-clothes.md: the parts back to front as drawn — the hat under the clothes (the robe, the cape over it), then the
 * head, the eyes, the hand. (RIG_ORDER, from the rig's build, lists the hat after the cape.) The hat's front (over the head) stays
 * over the head and eyes.
 */
const DRAW_ORDER: readonly RigPart[] = ['hat', 'robe', 'cape', 'head', 'eyes', 'hand'];
const FRONT_PARTS = Object.keys(FRONT_BEFORE) as FrontPart[];

/** docs/SPEC-star-flow.md: the parts that can carry the starry sky. */
type StarPart = 'cape' | 'curl' | 'hat';

/** docs/SPEC-cape-curl.md: a set's curl data (root, feather, reach). */
type CurlArt = NonNullable<OutfitArt['curl']>;

/** One picture of an atlas rect, on its own canvas and as a texture, with its place in figure px. */
export interface Cut {
  canvas: HTMLCanvasElement;
  texture: Texture;
  box: PartBox;
}

function cutRect(img: Pic, r: { x: number; y: number; w: number; h: number; ox: number; oy: number }): Cut {
  const c = document.createElement('canvas');
  c.width = r.w;
  c.height = r.h;
  c.getContext('2d')!.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return { canvas: c, texture: textureOf(c), box: { ox: r.ox, oy: r.oy, w: r.w, h: r.h } };
}

/**
 * The pictures cut at load: the body as painted (loadWizardRig), and — docs/SPEC-asset-tiers.md §1.5, §1.8 — each outfit set's
 * layers, each weapon's own staff and each staff skin as it comes in (ensureWizardArt). Until a piece is in, the wizard wears
 * the default in its place (the default staff; for a missing default staff, an empty hand), and swaps when it arrives.
 */
let loaded: {
  body: Record<RigPart, Cut>;
  /** The default robe's front (over the default cape's inside). */
  robeFront: Cut;
  outfits: Record<string, Partial<Record<keyof OutfitArt['parts'], Cut>> & Record<'hat' | 'robe' | 'cape' | 'head', Cut>>;
  staffs: Partial<Record<WeaponId, { canvas: HTMLCanvasElement; texture: Texture }>>;
  /** docs/SPEC-starry-staff.md: the staffs of weapon skins, by skin id. */
  skinStaffs: Record<string, { canvas: HTMLCanvasElement; texture: Texture }>;
  skinCores: Record<string, { canvas: HTMLCanvasElement; texture: Texture; tx: number; ty: number; axis: number; gem: HTMLCanvasElement; paint: CorePainter; behind: boolean }>;
} | null = null;
const looks = new Map<string, WizardLook>();
let emptyStaff: { canvas: HTMLCanvasElement; texture: Texture } | null = null;

/**
 * The wizard's parts with a weapon's staff and an outfit (docs/SPEC-outfit-art.md: a worn set's piece in place of the default part;
 * call after `await loadWizardRig()`). The same object for the same weapon and outfit while no new piece arrives.
 */
export function wizardLook(weapon: WeaponId, outfit: Outfit = NO_OUTFIT): WizardLook {
  if (!loaded) throw new Error('wizard rig not loaded: await loadWizardRig() first');
  const key = `${weapon}|${outfitKey(outfit)}`;
  let look = looks.get(key);
  if (look) return look;
  const canvases = {} as Record<RigPart, HTMLCanvasElement>;
  const textures = {} as Record<RigPart, Texture>;
  const boxes = {} as Record<RigPart, PartBox>;
  for (const k of RIG_ORDER) {
    // docs/SPEC-outfit-art.md: a worn set's piece in place of the default part; under an outfit hat, that hat's own head;
    // docs/SPEC-outfit-slots.md: a body set brings its robe and its cape
    const set = k === 'hat' || k === 'head' ? outfit.hat : k === 'robe' || k === 'cape' ? outfit.body : undefined;
    const c = (set && loaded.outfits[set]?.[k as 'hat' | 'head' | 'robe' | 'cape']) || loaded.body[k];
    canvases[k] = c.canvas;
    textures[k] = c.texture;
    boxes[k] = c.box;
  }
  // the robe's front comes with its own cape: the default's with the default body, a set's with that set's body
  // docs/SPEC-wizard-colors.md: the head and hands in the tone worn, the eyes in their colour (whichever head the hat brings)
  for (const [k, slot] of [['head', 'tone'], ['hand', 'tone'], ['eyes', 'eyes']] as const) {
    const id = outfit[slot];
    if (!id) continue;
    const c = recoloured({ canvas: canvases[k], texture: textures[k], box: boxes[k] }, slot, id);
    canvases[k] = c.canvas;
    textures[k] = c.texture;
  }
  const bodySet = outfit.body ? loaded.outfits[outfit.body] : undefined;
  const hatSet = outfit.hat ? loaded.outfits[outfit.hat] : undefined;
  // a body set not in yet: the default body, with its own robe front
  const robeFront = bodySet ? (bodySet.robeFront ?? null) : loaded.robeFront;
  const hatFront = hatSet?.hatFront ?? null;
  // docs/SPEC-starry-staff.md: the skin's staff when one is worn on this weapon (and in), else the weapon's own
  const skinId = outfit[staffKey(weapon)];
  const skinStaff = skinId ? loaded.skinStaffs[skinId] : undefined;
  const staff = skinStaff ?? loaded.staffs[weapon] ?? (emptyStaff ??= blankStaff());
  const staffCore = (skinStaff && skinId && loaded.skinCores[skinId]) || null;
  const curlArt = bodySet && outfit.body ? OUTFIT_ART[outfit.body]?.curl : undefined;
  const curlCut = bodySet?.capeCurl;
  const curl = curlArt && curlCut ? { ...curlCut, art: curlArt } : null;
  const charmArt = hatSet && outfit.hat ? OUTFIT_ART[outfit.hat]?.charm : undefined;
  const charmCut = hatSet?.hatCharm;
  const charm = charmArt && charmCut ? { ...charmCut, pivot: charmArt.pivot } : null;
  const stars = { cape: bodySet?.capeStars ?? null, curl: bodySet?.curlStars ?? null, hat: hatSet?.hatStars ?? null };
  const capeBack = bodySet?.capeBack ?? null;
  look = { canvases, textures, boxes, fronts: { robe: robeFront, hat: hatFront }, capeBack, curl, charm, stars, staffCanvas: staff.canvas, staff: staff.texture, staffCore };
  looks.set(key, look);
  return look;
}

function blankStaff(): { canvas: HTMLCanvasElement; texture: Texture } {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  return { canvas, texture: textureOf(canvas) };
}

/**
 * docs/SPEC-wizard-colors.md: the brightness of the painted part that becomes the colour picked (Rec. 601 luma, 0–255): the default
 * head's middle tone for the head and hands (the hand, painted lighter, stays lighter), the eyes' middle tone for the eyes.
 */
const COLOR_REF_LUMA: Readonly<Record<ColorSlot, number>> = { tone: 74, eyes: 232 };
const recolours = new WeakMap<HTMLCanvasElement, Map<string, Cut>>();

/** A part in another colour: each pixel the colour times its brightness over COLOR_REF_LUMA, so the shading stays. Cached. */
function recoloured(src: Cut, slot: ColorSlot, id: string): Cut {
  let byColour = recolours.get(src.canvas);
  if (!byColour) recolours.set(src.canvas, (byColour = new Map()));
  const key = `${slot}:${id}`;
  const hit = byColour.get(key);
  if (hit) return hit;
  const rgb = WIZARD_COLORS[slot][id]!;
  const tr = (rgb >> 16) & 255;
  const tg = (rgb >> 8) & 255;
  const tb = rgb & 255;
  const c = document.createElement('canvas');
  c.width = src.canvas.width;
  c.height = src.canvas.height;
  const g = c.getContext('2d')!;
  g.drawImage(src.canvas, 0, 0);
  const data = g.getImageData(0, 0, c.width, c.height);
  const d = data.data;
  const ref = COLOR_REF_LUMA[slot];
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const k = (0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!) / ref;
    d[i] = Math.min(255, tr * k);
    d[i + 1] = Math.min(255, tg * k);
    d[i + 2] = Math.min(255, tb * k);
  }
  g.putImageData(data, 0, 0);
  const out = { canvas: c, texture: textureOf(c), box: src.box };
  byColour.set(key, out);
  return out;
}

/** One sprite file as a decoded image, through the tier scheduler (once; one retry). */
function fetchPic(f: string): Promise<HTMLImageElement> {
  return loader.get(
    SPRITE_DIR + f,
    async (attempt) => {
      const i = new Image();
      i.src = assetUrl(SPRITE_DIR + f, attempt);
      await i.decode();
      return i;
    },
    { kind: 'rig' },
  );
}

let rigLoad: Promise<void> | null = null;

/**
 * Load the body atlas (every wizard's, tier 2). docs/SPEC-asset-tiers.md §1.8: the outfits and staffs come separately
 * (ensureWizardArt). The only rig file whose failure is fatal.
 */
export function loadWizardRig(): Promise<void> {
  return (rigLoad ??= fetchPic(RIG_FILE).then((img) => {
    loaded = {
      body: Object.fromEntries(RIG_ORDER.map((k) => [k, cutRect(img, RIG_PARTS[k])])) as Record<RigPart, Cut>,
      robeFront: cutRect(img, RIG_FRONTS.robe),
      outfits: {},
      staffs: {},
      skinStaffs: {},
      skinCores: {},
    };
  }));
}

/** The pieces a look needs, each a file and what to do with it once cut: `staff:<weapon>`, `skin:<id>`, `set:<id>`. */
function piecesOf(weapon: WeaponId, outfit: Outfit): string[] {
  const out = [`staff:${weapon}`];
  const skin = outfit[staffKey(weapon)];
  if (skin && Object.hasOwn(STAFF_SKIN_FILES, skin)) out.push(`skin:${skin}`);
  for (const set of [outfit.hat, outfit.body]) if (set && Object.hasOwn(OUTFIT_ART, set)) out.push(`set:${set}`);
  return out;
}

/** The files of a piece (paths relative to dist/). */
function pieceFiles(piece: string): string[] {
  const [kind, id] = piece.split(':') as [string, string];
  if (kind === 'staff') return [SPRITE_DIR + STAFF_FILES[id as WeaponId]];
  if (kind === 'set') return [SPRITE_DIR + OUTFIT_ART[id]!.file];
  const core = STAFF_SKIN_CORES[id];
  return [STAFF_SKIN_FILES[id]!, ...(core ? [core.file, core.gem.file] : [])].map((f) => SPRITE_DIR + f);
}

/** docs/SPEC-asset-tiers.md §1.1: the files a weapon and outfit are drawn with beyond the body (the player's own: tier 2). */
export function wizardArtFiles(weapon: WeaponId, outfit: Outfit = NO_OUTFIT): string[] {
  return piecesOf(weapon, outfit).flatMap(pieceFiles);
}

/** Every piece that came in (or failed for good: then the default stays). */
const settled = new Set<string>();
const pieceLoads = new Map<string, Promise<void>>();
/** The rigs alive now, dressed again when a piece they wear arrives (§1.5: no flash, no new rig). */
const liveRigs = new Set<WizardRig>();
const artListeners = new Set<() => void>();

/** Called whenever a piece arrives (a still figure redraws). Returns the unsubscribe. */
export function onWizardArt(fn: () => void): () => void {
  artListeners.add(fn);
  return () => artListeners.delete(fn);
}

function loadPiece(piece: string): Promise<void> {
  let p = pieceLoads.get(piece);
  if (p) return p;
  const [kind, id] = piece.split(':') as [string, string];
  const files = pieceFiles(piece).map((f) => f.slice(SPRITE_DIR.length));
  p = Promise.all([loadWizardRig(), ...files.map(fetchPic)])
    .then(([, ...imgs]) => {
      const t = loaded!;
      if (kind === 'staff') {
        const canvas = canvasOf(imgs[0]!);
        t.staffs[id as WeaponId] = { canvas, texture: textureOf(canvas) };
      } else if (kind === 'set') {
        t.outfits[id] = Object.fromEntries(Object.entries(OUTFIT_ART[id]!.parts).map(([k, r]) => [k, cutRect(imgs[0]!, r)])) as (typeof t.outfits)[string];
      } else {
        const canvas = canvasOf(imgs[0]!);
        t.skinStaffs[id] = { canvas, texture: textureOf(canvas) };
        const core = STAFF_SKIN_CORES[id];
        if (core) {
          const cc = canvasOf(imgs[1]!);
          t.skinCores[id] = { canvas: cc, texture: textureOf(cc), tx: core.tx, ty: core.ty, axis: core.axis, gem: canvasOf(imgs[2]!), paint: core.orb ? paintOrb : paintCore, behind: !!core.orb };
        }
      }
    })
    .catch(() => {
      // reported by the loader; the default stays in its place
    })
    .finally(() => {
      settled.add(piece);
      if (!loaded) return;
      looks.clear();
      for (const r of liveRigs) r.redress();
      for (const fn of artListeners) fn();
    });
  pieceLoads.set(piece, p);
  return p;
}

/**
 * docs/SPEC-asset-tiers.md §1.5, §1.6: load what drawing `weapon` in `outfit` takes (once each). Safe to call any time; until
 * a piece is in, the default is drawn in its place and swapped when it arrives. Never rejects.
 */
export function ensureWizardArt(weapon: WeaponId, outfit: Outfit = NO_OUTFIT): Promise<void> {
  return Promise.all(piecesOf(weapon, outfit).map(loadPiece)).then(() => undefined);
}

/** Whether everything `weapon` in `outfit` is drawn with is in (or failed for good). */
export function wizardArtReady(weapon: WeaponId, outfit: Outfit = NO_OUTFIT): boolean {
  return !!loaded && piecesOf(weapon, outfit).every((p) => settled.has(p));
}

/** §1.1 tier 3: every weapon's default staff (the stand-in for a skin that is not in yet). */
export function loadDefaultStaffs(): Promise<void> {
  return Promise.all(WEAPON_IDS.map((w) => loadPiece(`staff:${w}`))).then(() => undefined);
}

/** v2.28.4: each dropped piece's painted points (every few px, figure px from its pivot), read once per picture. */
const dropPoints = new WeakMap<HTMLCanvasElement, { x: number; y: number }[]>();
const POINT_STEP = 3;
const POINT_ALPHA = 128;

/** Painted points of a picture: texture px (x, y) → figure px `((x - ax) / res, (y - ay) / res)` from the pivot. */
function opaquePoints(c: HTMLCanvasElement, ax: number, ay: number, res: number): { x: number; y: number }[] {
  const px = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data;
  const out: { x: number; y: number }[] = [];
  const step = Math.max(1, Math.round(POINT_STEP * res));
  for (let y = 0; y < c.height; y += step) {
    for (let x = 0; x < c.width; x += step) {
      if (px[(y * c.width + x) * 4 + 3]! >= POINT_ALPHA) out.push({ x: (x - ax) / res, y: (y - ay) / res });
    }
  }
  return out;
}

/** The eyes' glow copy (added on top above brightness 1) is this much larger than the eyes. */
const GLOW_SCALE = 1.18;

/** Colour matrix that fades a picture to white by k (alpha kept). */
function toWhite(k: number): ColorMatrix {
  const a = 1 - k;
  return [a, 0, 0, 0, k, 0, a, 0, 0, k, 0, 0, a, 0, k, 0, 0, 0, 1, 0];
}

/**
 * The wizard in the scene: one display object per part (meshes for the bent ones), placed at
 * its joint in figure pixels. `tint` / `alpha` on the rig colour the whole figure; `white(k)`
 * fades it to a white silhouette (hit flash).
 */
export class WizardRig extends Container {
  private readonly parts = {} as Record<RigPart, Container>;
  /** Each part's own picture (its holder may also carry child parts or the staff). */
  private readonly art = {} as Record<RigPart, Sprite | MeshPlane>;
  private readonly meshes = new Map<RigPart, { mesh: MeshPlane; rest: Float32Array }>();
  /** docs/SPEC-cape-curl.md: the cape's curl layer (a mesh in the cape's holder, right over the cape), or null. */
  private curl: { mesh: MeshPlane; rest: Float32Array; box: PartBox; art: CurlArt } | null = null;
  /** docs/SPEC-hat-charm.md: the hat's charm (a sprite in the hat's holder, right over the hat), or null. */
  private charm: { sprite: Sprite; pivot: [number, number] } | null = null;
  /** docs/SPEC-star-flow.md, SPEC-star-flow-gpu.md: the starry sky meshes over the cape, its curls and the hat, and each one's sky. */
  private starLayers: Partial<Record<StarPart, { mesh: MeshPlane; sky: StarSky }>> = {};
  /** v2.30.3: at the screen's own resolution — frost keeps it on for seconds, so the default (1×) would blur the wizard. */
  private readonly whiteFilter = new ColorMatrixFilter({ resolution: 'inherit', antialias: 'inherit' });
  private readonly staff: Sprite;
  /** docs/SPEC-starry-staff.md §7: the staff skin's floating core and its glow (children of the staff, pivoting on the tip). */
  private readonly core = new Sprite();
  private readonly coreGlow = new Sprite();
  /** §9: `coreAxis` (on the staff, at the core's middle) turns to the staff's lean; the gem inside is a solid, turning one
   *  (starCore.ts; its pictures: gemTexture). */
  private readonly coreAxis = new Container();
  /** docs/SPEC-amethyst-staff.md: the staff drawn again over a core that floats behind it (a child cannot go under its parent's picture). */
  private readonly staffFront = new Sprite();
  /** The eyes' additive glow copy (shown above brightness 1). */
  private readonly eyeGlow: Sprite;
  /** v2.28.3: a point on the staff's orb (cast effects follow it). */
  private readonly tipMark = new Container();
  private weapon: WeaponId;
  private readonly d = { x: 0, y: 0 };
  /** docs/SPEC-cape-curl.md: scratch for the curls' own sway. */
  private readonly e = { x: 0, y: 0 };
  /** v2.28.4 death: opacity of every part but the hat and the staff (the eyes' glow too). */
  bodyAlpha = 1;
  /** v2.30.3: per part, a layer over its picture for things that stick to it (frost); made on first use. */
  private readonly overlays = new Map<RigPart, Container>();
  /** v2.28.4 death: the hat off the head and the staff out of the hand (figure frame), or null where they belong. */
  readonly drops: Record<DropPart, DropPlace | null> = { hat: null, staff: null };

  /**
   * docs/SPEC-pacing-blend-figures.md §3: false keeps the hat's tip, the cape's tail, its curls and the hat's charm at rest (a DOM
   * figure without `bend`); the rest of the pose (float, breath, blink, the staff) moves as ever.
   */
  bends = true;
  /** §3: the renderer that draws this wizard (a DOM figure's own, scene/figureRenderer.ts); undefined: the match's stage. */
  private readonly renderer: Renderer | undefined;
  /** docs/SPEC-outfit-art.md: what the rig wears now, and the hat's front (over the head, moving with the hat). */
  private outfit: Outfit;
  /** docs/SPEC-outfit-sway.md: where the hat's tip and the cape's tail bend, for what is worn. */
  private sway: Sway;
  private look: WizardLook;
  /** docs/SPEC-outfit-art.md §3, §9: per front layer, its holder (kept on its part by update()) and its picture. */
  private readonly fronts = Object.fromEntries(FRONT_PARTS.map((f) => [f, { holder: new Container(), art: new Sprite() }])) as Record<FrontPart, { holder: Container; art: Sprite }>;
  /** docs/SPEC-outfit-academy-cape.md: the whole cape under the robe — its holder (kept on the cape's by update()) and its bent mesh. */
  private readonly capeBack: { holder: Container; mesh: MeshPlane | null; rest: Float32Array | null; box: PartBox | null } = { holder: new Container(), mesh: null, rest: null, box: null };

  constructor(weapon: WeaponId, outfit: Outfit = NO_OUTFIT, renderer?: Renderer) {
    super();
    this.renderer = renderer;
    this.weapon = weapon;
    this.outfit = outfit;
    this.sway = swayOf(outfit);
    // docs/SPEC-asset-tiers.md §1.5: drawn with the defaults for what is not in yet; redress() when it comes
    liveRigs.add(this);
    void ensureWizardArt(weapon, outfit);
    const look = (this.look = wizardLook(weapon, outfit));
    for (const k of DRAW_ORDER) {
      const d = RIG_PARTS[k];
      const holder = new Container();
      this.parts[k] = holder;
      this.dressPart(k, look);
      const parent = RIG_PARENT[k];
      if (parent) {
        // Joint relative to the parent's joint.
        holder.position.set(d.px - RIG_PARTS[parent].px, d.py - RIG_PARTS[parent].py);
        this.parts[parent].addChild(holder);
      } else {
        holder.position.set(d.px, d.py);
        this.addChild(holder);
      }
    }
    // The staff: grip in the hand (relative to the hand's joint), behind the hand.
    const hd = RIG_PARTS.hand;
    this.staff = new Sprite(look.staff);
    this.staff.anchor.set(STAFF.gx / STAFF.w, STAFF.gy / STAFF.h);
    this.staff.scale.set(1 / STAFF.res);
    this.staff.rotation = STAFF.rot;
    this.staff.position.set(STAFF.hx - hd.px, STAFF.hy - hd.py);
    this.parts.hand.addChildAt(this.staff, 0);
    this.tipMark.position.set(STAFF.tx - STAFF.gx, STAFF.ty - STAFF.gy);
    this.staff.addChild(this.tipMark);
    // docs/SPEC-starry-staff.md §7: the core (its picture shares the staff's canvas; anchored at its own middle in dressCore)
    this.coreAxis.addChild(this.core, this.coreGlow);
    this.staff.addChild(this.coreAxis);
    this.staffFront.anchor.set(STAFF.gx / STAFF.w, STAFF.gy / STAFF.h);
    this.staff.addChild(this.staffFront);
    this.coreGlow.blendMode = 'add';
    this.dressCore(look);
    // The eyes' glow: the same picture, a little larger, added on top.
    const ed = RIG_PARTS.eyes;
    this.eyeGlow = new Sprite(look.textures.eyes);
    this.eyeGlow.anchor.set(0.5);
    this.eyeGlow.scale.set(GLOW_SCALE);
    this.eyeGlow.position.set(ed.ox + ed.w / 2 - ed.px, ed.oy + ed.h / 2 - ed.py);
    this.eyeGlow.blendMode = 'add';
    this.eyeGlow.visible = false;
    this.parts.eyes.addChild(this.eyeGlow);
    // The front layers: each its own holder just before the part it goes under (the robe's under the head, the hat's under the hand
    // and the staff in it); update() keeps each on its own part.
    for (const f of FRONT_PARTS) {
      const { holder, art } = this.fronts[f];
      holder.addChild(art);
      this.addChildAt(holder, this.getChildIndex(this.parts[FRONT_BEFORE[f]]));
    }
    this.dressFront(look);
    // docs/SPEC-outfit-academy-cape.md: the whole cape just under the robe
    this.addChildAt(this.capeBack.holder, this.getChildIndex(this.parts.robe));
    this.dressCapeBack(look);
  }

  /** docs/SPEC-outfit-academy-cape.md: the whole cape under the robe of the body worn (none: hidden), bent like the cape. */
  private dressCapeBack(look: WizardLook): void {
    const cb = this.capeBack;
    cb.mesh?.destroy();
    cb.mesh = cb.rest = cb.box = null;
    const c = look.capeBack;
    cb.holder.visible = !!c;
    if (!c) return;
    const n = this.sway.capeFlow?.mesh ?? MESH_N;
    const mesh = new MeshPlane({ texture: c.texture, verticesX: n, verticesY: n });
    const { buffer } = mesh.geometry.getAttribute('aPosition');
    const d = RIG_PARTS.cape;
    mesh.position.set(c.box.ox - d.px, c.box.oy - d.py);
    cb.holder.addChild(mesh);
    cb.mesh = mesh;
    cb.rest = Float32Array.from(buffer.data as Float32Array);
    cb.box = c.box;
  }

  /** (Re)make part `k`'s picture from `look` (a mesh for the bent parts), hung so that its holder's origin is the joint. */
  private dressPart(k: RigPart, look: WizardLook): void {
    const d = RIG_PARTS[k];
    const b = look.boxes[k];
    const holder = this.parts[k];
    const old = this.art[k];
    let gfx: Sprite | MeshPlane;
    if (BENT.has(k)) {
      // docs/SPEC-cape-flow.md: a flowing cape has a finer grid
      const n = k === 'cape' && this.sway.capeFlow ? this.sway.capeFlow.mesh : MESH_N;
      const mesh = new MeshPlane({ texture: look.textures[k], verticesX: n, verticesY: n });
      const { buffer } = mesh.geometry.getAttribute('aPosition');
      this.meshes.set(k, { mesh, rest: Float32Array.from(buffer.data as Float32Array) });
      gfx = mesh;
    } else gfx = new Sprite(look.textures[k]);
    gfx.position.set(b.ox - d.px, b.oy - d.py);
    gfx.alpha = old?.alpha ?? 1;
    if (old) {
      holder.addChildAt(gfx, holder.getChildIndex(old));
      old.destroy();
    } else holder.addChild(gfx);
    this.art[k] = gfx;
    const o = this.overlays.get(k);
    if (o) o.position.set(b.ox - d.px, b.oy - d.py);
    if (k === 'cape') {
      this.dressCurl(look);
      this.dressStars('cape', look);
      this.dressStars('curl', look);
    }
    if (k === 'hat') {
      this.dressCharm(look);
      this.dressStars('hat', look);
    }
  }

  /** docs/SPEC-starry-staff.md §7: the core of the staff worn (none: hidden). */
  private dressCore(look: WizardLook): void {
    const c = look.staffCore;
    this.coreAxis.visible = !!c;
    // docs/SPEC-amethyst-staff.md: the orb floats behind the staff's prongs
    this.staffFront.texture = look.staff;
    this.staffFront.visible = !!c?.behind;
    if (c) {
      this.coreAxis.rotation = c.axis;
    }
    for (const sp of [this.core, this.coreGlow]) {
      sp.visible = !!c;
      if (c) {
        sp.texture = gemTexture(c, 0);
        sp.anchor.set(0.5);
        sp.position.set(0, 0);
        sp.rotation = 0;
        sp.scale.set(1 / CORE_RES);
      }
    }
    // the effects leave from the core's middle (else from the staff's own tip)
    const tx = c ? c.tx : STAFF.tx;
    const ty = c ? c.ty : STAFF.ty;
    this.tipMark.position.set(tx - STAFF.gx, ty - STAFF.gy);
  }

  /** docs/SPEC-star-flow.md: the starry sky over a part (a mesh like the part's, right over it, added light); none: removed. */
  private dressStars(part: StarPart, look: WizardLook): void {
    this.starLayers[part]?.mesh.destroy();
    this.starLayers[part]?.sky.destroy();
    delete this.starLayers[part];
    const cut = look.stars[part];
    const f = part === 'hat' ? this.sway.hatStars : this.sway.capeStars;
    const base = part === 'curl' ? this.curl?.mesh : (this.art[part] as MeshPlane | undefined);
    if (!cut || !f || !base || !base.parent) return;
    const n = part === 'hat' ? MESH_N : (this.sway.capeFlow?.mesh ?? MESH_N);
    const sky = new StarSky(cut.canvas);
    const mesh = new MeshPlane({ texture: sky.texture, verticesX: n, verticesY: n });
    mesh.blendMode = 'add';
    mesh.position.copyFrom(base.position);
    const holder = base.parent;
    holder.addChildAt(mesh, holder.getChildIndex(base) + 1);
    this.starLayers[part] = { mesh, sky };
  }

  /** docs/SPEC-hat-charm.md: the charm of the hat worn (none: removed); anchored where it hangs. */
  private dressCharm(look: WizardLook): void {
    this.charm?.sprite.destroy();
    this.charm = null;
    const c = look.charm;
    if (!c) return;
    const sprite = new Sprite(c.texture);
    const [px, py] = c.pivot;
    sprite.anchor.set((px - c.box.ox) / c.box.w, (py - c.box.oy) / c.box.h);
    sprite.position.set(px - RIG_PARTS.hat.px, py - RIG_PARTS.hat.py);
    const holder = this.parts.hat;
    holder.addChildAt(sprite, holder.getChildIndex(this.art.hat) + 1);
    this.charm = { sprite, pivot: c.pivot };
  }

  /** docs/SPEC-cape-curl.md: the curl layer of the cape worn (none: removed). */
  private dressCurl(look: WizardLook): void {
    this.curl?.mesh.destroy();
    this.curl = null;
    const c = look.curl;
    if (!c) return;
    const n = this.sway.capeFlow?.mesh ?? MESH_N;
    const mesh = new MeshPlane({ texture: c.texture, verticesX: n, verticesY: n });
    const { buffer } = mesh.geometry.getAttribute('aPosition');
    const d = RIG_PARTS.cape;
    mesh.position.set(c.box.ox - d.px, c.box.oy - d.py);
    const holder = this.parts.cape;
    holder.addChildAt(mesh, holder.getChildIndex(this.art.cape) + 1);
    this.curl = { mesh, rest: Float32Array.from(buffer.data as Float32Array), box: c.box, art: c.art };
  }

  private dressFront(look: WizardLook): void {
    for (const f of FRONT_PARTS) {
      const fr = look.fronts[f];
      const { holder, art } = this.fronts[f];
      holder.visible = !!fr;
      if (!fr) continue;
      const d = RIG_PARTS[f];
      art.texture = fr.texture;
      art.position.set(fr.box.ox - d.px, fr.box.oy - d.py);
    }
  }

  /** Dress the rig in a weapon's colours (only the staff's orb changes). */
  setWeapon(weapon: WeaponId): void {
    if (weapon === this.weapon) return;
    this.weapon = weapon;
    void ensureWizardArt(weapon, this.outfit);
    this.look = wizardLook(weapon, this.outfit);
    this.staff.texture = this.look.staff;
    this.dressCore(this.look);
  }

  /** docs/SPEC-outfit-art.md: put on an outfit (the hat, robe and cape of the sets worn; the default parts elsewhere). */
  setOutfit(outfit: Outfit): void {
    if (outfitKey(outfit) === outfitKey(this.outfit)) return;
    this.outfit = outfit;
    this.sway = swayOf(outfit);
    void ensureWizardArt(this.weapon, outfit);
    this.dressAll();
  }

  /**
   * docs/SPEC-asset-tiers.md §1.5: a piece worn here came in (ensureWizardArt) — put it on in place of the default, on the same
   * rig (nothing is rebuilt, the pose goes on).
   */
  redress(): void {
    if (this.destroyed) return;
    if (wizardLook(this.weapon, this.outfit) !== this.look) this.dressAll();
  }

  private dressAll(): void {
    const look = (this.look = wizardLook(this.weapon, this.outfit));
    // docs/SPEC-starry-staff.md: a staff skin changes the staff
    this.staff.texture = look.staff;
    this.dressCore(look);
    // docs/SPEC-wizard-colors.md: the hand and eyes too (their colours)
    for (const k of RIG_ORDER) this.dressPart(k, look);
    this.dressFront(look);
    this.dressCapeBack(look);
  }

  /** docs/SPEC-room-spectate.md §1.7: empty hands (another player's weapon is not shown yet); the core goes with the staff. */
  showStaff(on: boolean): void {
    this.staff.visible = on;
  }

  /** v2.28.3: the staff tip (the orb's middle) in `space`'s coordinates, as posed now. */
  tip(space: Container, out?: PointData): PointData {
    return space.toLocal(this.tipMark.getGlobalPosition(undefined, false), undefined, out);
  }

  /** v2.28.3: how far the staff leans from its rest turn (radians, the wizard's own frame). */
  get staffTurn(): number {
    return this.staff.rotation - STAFF.rot + this.parts.hand.rotation + this.rotation;
  }

  override destroy(options?: Parameters<Container['destroy']>[0]): void {
    liveRigs.delete(this);
    for (const sl of Object.values(this.starLayers)) sl.sky.destroy();
    this.starLayers = {};
    super.destroy(options);
  }

  /** Pose every part and bend the meshes. */
  update(input: RigInput): void {
    const pose = rigPose(input);
    this.rotation = pose.lean;
    for (const k of RIG_ORDER) {
      const d = RIG_PARTS[k];
      const q = pose.parts[k];
      const h = this.parts[k];
      const parent = RIG_PARENT[k];
      const bx = parent ? d.px - RIG_PARTS[parent].px : d.px;
      const by = parent ? d.py - RIG_PARTS[parent].py : d.py;
      h.position.set(bx + q.dx, by + q.dy);
      h.rotation = q.rot;
      h.scale.set(q.sx, q.sy);
    }
    this.staff.rotation = STAFF.rot + pose.staffRot;
    if (this.core.visible) {
      // docs/SPEC-starry-staff.md §7: the core floats on the tip (texture px: the staff's own frame, the anchor is the tip)
      const cp = corePose(input.t);
      const sc = this.look.staffCore!;
      this.coreAxis.position.set(sc.tx - STAFF.gx, sc.ty - STAFF.gy + cp.dy);
      // §9 the solid gem (or the orb) turned for now
      const tex = gemTexture(sc, cp.spin);
      if (this.core.texture !== tex) this.core.texture = this.coreGlow.texture = tex;
      this.coreGlow.alpha = Math.min(1, cp.glow);
    }
    // v2.28.4 death: dropped pieces, from the figure's frame into the rig's (which is turned by the lean). The staff
    // leaves the hand for the rig itself (in front), and goes back into the hand when the drop is cleared.
    const hd = RIG_PARTS.hand;
    const sp = this.drops.staff;
    if (sp && this.staff.parent !== this) this.addChild(this.staff);
    else if (!sp && this.staff.parent !== this.parts.hand) {
      this.parts.hand.addChildAt(this.staff, 0);
      this.staff.position.set(STAFF.hx - hd.px, STAFF.hy - hd.py);
      this.staff.scale.set(1 / STAFF.res);
    }
    this.placeDrop(this.parts.hat, this.drops.hat, 1);
    this.placeDrop(this.staff, sp, 1 / STAFF.res);
    for (const f of FRONT_PARTS) {
      const { holder } = this.fronts[f];
      if (!holder.visible) continue;
      const h = this.parts[f];
      holder.position.copyFrom(h.position);
      holder.rotation = h.rotation;
      holder.scale.copyFrom(h.scale);
    }
    const a = this.bodyAlpha;
    // the robe's front fades with the robe (the hat's stays, like the hat)
    this.fronts.robe.art.alpha = a;
    for (const k of RIG_ORDER) if (k !== 'hat' && k !== 'eyes') this.art[k].alpha = a;
    this.art.eyes.alpha = Math.min(1, pose.eyes) * a;
    this.eyeGlow.visible = pose.eyes > 1 && a > 0;
    this.eyeGlow.alpha = Math.min(1, pose.eyes - 1) * a;
    for (const [k, { mesh, rest }] of this.meshes) {
      const d = this.look.boxes[k];
      const { buffer } = mesh.geometry.getAttribute('aPosition');
      const v = buffer.data as Float32Array;
      if (v.length !== rest.length) continue;
      for (let i = 0; i < v.length; i += 2) {
        this.bendAt(k, d.ox + rest[i]!, d.oy + rest[i + 1]!, input);
        v[i] = rest[i]! + this.d.x;
        v[i + 1] = rest[i + 1]! + this.d.y;
      }
      buffer.update();
    }
    // docs/SPEC-cape-curl.md: the curls bend with the cape under them, and rock on top of that
    const cu = this.curl;
    const flow = this.sway.capeFlow;
    if (cu && flow) {
      const { buffer } = cu.mesh.geometry.getAttribute('aPosition');
      const v = buffer.data as Float32Array;
      if (v.length === cu.rest.length) {
        for (let i = 0; i < v.length; i += 2) {
          const x = cu.box.ox + cu.rest[i]!;
          const y = cu.box.oy + cu.rest[i + 1]!;
          this.bendAt('cape', x, y, input);
          if (this.bends) curlSway(x, y, input, flow, cu.art, this.e);
          else this.e.x = this.e.y = 0;
          v[i] = cu.rest[i]! + this.d.x + this.e.x;
          v[i + 1] = cu.rest[i + 1]! + this.d.y + this.e.y;
        }
        buffer.update();
      }
    }
    if (cu) cu.mesh.alpha = this.art.cape.alpha;
    // docs/SPEC-outfit-academy-cape.md: the cape's back on the cape's place, bent the same, fading with it
    const cb = this.capeBack;
    if (cb.mesh && cb.rest && cb.box) {
      const h = this.parts.cape;
      cb.holder.position.copyFrom(h.position);
      cb.holder.rotation = h.rotation;
      cb.holder.scale.copyFrom(h.scale);
      const { buffer } = cb.mesh.geometry.getAttribute('aPosition');
      const v = buffer.data as Float32Array;
      if (v.length === cb.rest.length) {
        for (let i = 0; i < v.length; i += 2) {
          this.bendAt('cape', cb.box.ox + cb.rest[i]!, cb.box.oy + cb.rest[i + 1]!, input);
          v[i] = cb.rest[i]! + this.d.x;
          v[i + 1] = cb.rest[i + 1]! + this.d.y;
        }
        buffer.update();
      }
      cb.mesh.alpha = this.art.cape.alpha;
    }
    // docs/SPEC-star-flow.md, SPEC-star-flow-gpu.md: each sky drawn for now (by the GPU) and laid on its part's bent mesh
    for (const part of ['cape', 'curl', 'hat'] as const) {
      const sl = this.starLayers[part];
      const f = part === 'hat' ? this.sway.hatStars : this.sway.capeStars;
      const base = part === 'curl' ? this.curl?.mesh : this.meshes.get(part)?.mesh;
      if (!sl || !f || !base) continue;
      sl.sky.update(input.t, f, this.renderer);
      const from = base.geometry.getAttribute('aPosition').buffer;
      const to = sl.mesh.geometry.getAttribute('aPosition').buffer;
      if ((from.data as Float32Array).length === (to.data as Float32Array).length) {
        (to.data as Float32Array).set(from.data as Float32Array);
        to.update();
      }
      sl.mesh.alpha = f.opacity * base.alpha;
    }
    // docs/SPEC-hat-charm.md: the charm hangs from the bent tip, swinging on its own and lagging the tip
    const ch = this.charm;
    const cs = this.sway.hatCharm;
    if (ch && cs) {
      const [px, py] = ch.pivot;
      this.bendAt('hat', px, py, input);
      ch.sprite.position.set(px - RIG_PARTS.hat.px + this.d.x, py - RIG_PARTS.hat.py + this.d.y);
      ch.sprite.rotation = this.bends ? cs.swing * Math.sin((input.t / cs.period) * Math.PI * 2 + input.phase * 1.3) - cs.follow * this.d.x : 0;
    }
  }

  /** How far a point of a bent part moves now, into `this.d` (nothing when the rig does not bend). */
  private bendAt(part: RigPart, x: number, y: number, input: RigInput): void {
    if (this.bends) bend(part, x, y, input, this.sway, this.d);
    else this.d.x = this.d.y = 0;
  }

  private placeDrop(o: Container, d: DropPlace | null, k: number): void {
    if (!d) return;
    const c = Math.cos(-this.rotation);
    const s = Math.sin(-this.rotation);
    o.position.set(d.x * c - d.y * s, d.x * s + d.y * c);
    o.rotation = d.rot - this.rotation;
    o.scale.set(d.sx * k, d.sy * k);
  }

  /**
   * v2.30.3: a layer drawn right over `part`'s picture (under the parts in front of it) that moves, turns and scales
   * with the part. Its (0, 0) is the top left of the part's box and its units are figure px, so things placed at a share
   * of the box (`RIG_PARTS[part].w` / `.h`) stay on the part whatever its size. Returns it with that box size.
   */
  overlay(part: RigPart): { layer: Container; w: number; h: number } {
    const j = RIG_PARTS[part];
    const d = this.look.boxes[part];
    let o = this.overlays.get(part);
    if (!o) {
      o = new Container();
      o.position.set(d.ox - j.px, d.oy - j.py);
      const holder = this.parts[part];
      holder.addChildAt(o, holder.getChildIndex(this.art[part]) + 1);
      this.overlays.set(part, o);
    }
    return { layer: o, w: d.w, h: d.h };
  }

  /** v2.28.4: a piece's pivot, turn and size in the figure's own frame, as posed now (where a death's fall starts). */
  dropNow(part: DropPart): DropPlace {
    let x: number;
    let y: number;
    let rot: number;
    let sx = 1;
    let sy = 1;
    if (part === 'hat') {
      const h = this.parts.hat;
      [x, y, rot, sx, sy] = [h.x, h.y, h.rotation, h.scale.x, h.scale.y];
    } else {
      // The grip: the hand's joint plus the staff's place in the hand, turned and scaled with the hand.
      const h = this.parts.hand;
      const st = this.staff;
      const hc = Math.cos(h.rotation);
      const hs = Math.sin(h.rotation);
      const lx = st.x * h.scale.x;
      const ly = st.y * h.scale.y;
      [x, y, rot] = [h.x + lx * hc - ly * hs, h.y + lx * hs + ly * hc, h.rotation + st.rotation];
    }
    const c = Math.cos(this.rotation);
    const s = Math.sin(this.rotation);
    return { x: x * c - y * s, y: x * s + y * c, rot: rot + this.rotation, sx, sy };
  }

  /** v2.28.4: the piece's painted points (figure px from its pivot, unturned), read from its picture's alpha. */
  private points(part: DropPart): { x: number; y: number }[] {
    const look = this.look;
    const c = part === 'hat' ? look.canvases.hat : look.staffCanvas;
    let pts = dropPoints.get(c);
    if (!pts) {
      const d = RIG_PARTS.hat;
      const b = look.boxes.hat;
      pts = part === 'hat' ? opaquePoints(c, d.px - b.ox, d.py - b.oy, 1) : opaquePoints(c, STAFF.gx, STAFF.gy, STAFF.res);
      dropPoints.set(c, pts);
    }
    return pts;
  }

  /**
   * v2.28.4: the piece's lowest painted point when it is turned `rot` and scaled (sx, sy) — its offset from the pivot
   * (unturned, unscaled) and how far below the pivot it is. Read from the picture itself, so any hat or staff (size,
   * shape, pivot) lands on its paint.
   */
  dropFoot(part: DropPart, rot: number, sx = 1, sy = 1): { x: number; y: number; low: number } {
    const sn = Math.sin(rot);
    const cs = Math.cos(rot);
    let best = { x: 0, y: 0 };
    let low = -Infinity;
    for (const pt of this.points(part)) {
      const y = pt.x * sx * sn + pt.y * sy * cs;
      if (y > low) {
        low = y;
        best = pt;
      }
    }
    return { x: best.x, y: best.y, low };
  }

  /** v2.28.4: the middle of the piece's paint (figure px from its pivot, unturned), for its shadow. */
  dropMiddle(part: DropPart): { x: number; y: number } {
    const pts = this.points(part);
    let x = 0;
    let y = 0;
    for (const pt of pts) {
      x += pt.x;
      y += pt.y;
    }
    return { x: x / Math.max(1, pts.length), y: y / Math.max(1, pts.length) };
  }

  /** Fade to a white silhouette by k (0 = off). */
  white(k: number): void {
    if (k <= 0) {
      if (this.filters) this.filters = null;
      return;
    }
    this.whiteFilter.matrix = toWhite(Math.min(1, k));
    if (!this.filters) this.filters = [this.whiteFilter];
  }
}
