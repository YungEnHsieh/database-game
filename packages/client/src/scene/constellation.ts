import { Container, Graphics, Sprite, type Texture } from 'pixi.js';
import { GROUND_S } from './feetRing.js';

/**
 * docs/SPEC-teleport-starweaver.md §2: the starweaver teleport's constellation — seven stars with depth floating round the wizard,
 * turning about the upright axis, and the star chart ring on the ground under it. Made here, not painted. Body units, the anchor
 * is the feet (y down; z towards the viewer). The stars and line pieces behind the wizard (z < 0) go in `back`, the rest in `front`.
 */

/**
 * The constellation (fixed: the same one at the origin and the destination): the Big Dipper (owner 2026-11-13) — the bowl of four
 * stars low on one side, the handle of three rising across to the other, tilted, its middle at the middle of the body (not piled over
 * the hat). Laid round the wizard on a cylinder, some stars in front and some behind, so the turn shows its depth.
 */
const STARS: readonly (readonly [number, number, number])[] = [
  [-27, -24, -13],
  [-21, -11, 3],
  [-1, -19, 17],
  [-8, -30, 16],
  [6, -42, 16],
  [17, -51, 6],
  [31, -54, -25],
];
/** Lines between the stars (indices), drawn in this order: round the bowl, then out along the handle. */
const LINES: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [3, 4],
  [4, 5],
  [5, 6],
];
/** One turn (ms); the ground seen from above: a point z towards the viewer sits z × GROUND_S lower on screen. */
const TURN_MS = 1600;
/** Size and brightness with depth: × (1 + z × PERSP); brightness from DIM (farthest) to 1 (nearest). */
const PERSP = 0.012;
const DIM = 0.55;
const DEPTH = 30;
/** The stars' size (body units, nearest), the lines' width (near → far) and colours. */
const STAR_SIZE = 11;
const LINE_NEAR = 1.4;
const LINE_FAR = 0.6;
const GOLD = 0xf2d27a;
const GLOW_A = 0.35;
/** The star chart ring: radius, ticks (every TICK_LONG-th longer), dots on it. */
const RING_R = 30;
const TICKS = 24;
const TICK_LONG = 3;
const RING_DOTS = 6;
/** Where the constellation collapses to (and rises from), body units. */
const POINT: readonly [number, number] = [0, -40];
const POINT_RISE = 22;

/** One moment of the constellation (PlayerView's teleport timeline, docs/SPEC-teleport-starweaver.md §1). */
export interface SkyFrame {
  /** The stars risen from the ground to their places (0–1, one after another). */
  rise: number;
  /** The lines drawn (0–1, one after another). */
  lines: number;
  /** Collapsed to a point and risen (0 = the whole constellation, 1 = a point above the head). */
  shrink: number;
  /** Lift (body units, negative = up): the arrival comes down with the wizard. */
  lift: number;
  /** Extra turn (radians) on top of the steady one (the arrival unfolds with half a turn). */
  turn: number;
  /** The stars drifting up and apart at the end (0–1); the lines fade first. */
  scatter: number;
  /** Opacity of the stars and lines. */
  a: number;
  /** The star chart ring: grown (0–1) and its opacity. */
  ring: number;
  ringA: number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (t: number) => t * t * (3 - 2 * t);

export class Constellation {
  private readonly ring = new Graphics();
  private readonly backLines = new Graphics();
  private readonly frontLines = new Graphics();
  private readonly stars: Sprite[];

  constructor(
    readonly back: Container,
    readonly front: Container,
    star: Texture,
  ) {
    this.backLines.blendMode = this.frontLines.blendMode = 'add';
    back.addChild(this.ring, this.backLines);
    front.addChild(this.frontLines);
    this.stars = STARS.map(() => {
      const s = new Sprite(star);
      s.anchor.set(0.5);
      s.blendMode = 'add';
      return s;
    });
  }

  /** Draw one moment; `now` (ms) turns it. */
  set(f: SkyFrame, now: number): void {
    const th = (now / TURN_MS) * Math.PI * 2 + f.turn;
    const c = Math.cos(th);
    const s = Math.sin(th);
    this.drawRing(f, th);
    // the stars: turned, risen, collapsed, scattered — screen x, y, depth z
    const pts = STARS.map(([x, y, z], i) => {
      const xr = x * c + z * s;
      const zr = -x * s + z * c;
      const delay = (i / STARS.length) * 0.5;
      const r = smooth(clamp01((f.rise - delay) / 0.5));
      let px = xr;
      let py = y * r + zr * GROUND_S;
      const k = smooth(clamp01(f.shrink));
      px += (POINT[0] - px) * k;
      py += (POINT[1] - POINT_RISE * k - py) * k;
      const sc = f.scatter;
      px *= 1 + 0.35 * sc;
      py += f.lift - 18 * sc;
      return { x: px, y: py, z: zr * (1 - k), on: r };
    });
    const depth = (z: number) => DIM + (1 - DIM) * clamp01((z + DEPTH) / (2 * DEPTH));
    // the lines, each cut where it crosses z = 0 so the part behind goes behind the wizard
    this.backLines.clear();
    this.frontLines.clear();
    const lineA = f.a * clamp01(1 - 2 * f.scatter) * (1 - smooth(clamp01(f.shrink)));
    if (lineA > 0.01) {
      LINES.forEach(([i, j], n) => {
        const p = clamp01(f.lines * LINES.length - n);
        if (p <= 0) return;
        const a = pts[i]!;
        const b0 = pts[j]!;
        if (a.on < 0.99 || b0.on < 0.99) return;
        const b = { x: a.x + (b0.x - a.x) * p, y: a.y + (b0.y - a.y) * p, z: a.z + (b0.z - a.z) * p };
        const cut = a.z * b.z < 0 ? a.z / (a.z - b.z) : -1;
        const pieces = cut > 0 ? [[a, { x: a.x + (b.x - a.x) * cut, y: a.y + (b.y - a.y) * cut, z: 0 }], [{ x: a.x + (b.x - a.x) * cut, y: a.y + (b.y - a.y) * cut, z: 0 }, b]] : [[a, b]];
        for (const [u, v] of pieces) {
          const zm = (u!.z + v!.z) / 2;
          const g = zm < 0 ? this.backLines : this.frontLines;
          const w = LINE_FAR + (LINE_NEAR - LINE_FAR) * clamp01((zm + DEPTH) / (2 * DEPTH));
          const al = lineA * depth(zm);
          g.moveTo(u!.x, u!.y).lineTo(v!.x, v!.y).stroke({ width: w * 3, color: GOLD, alpha: al * GLOW_A, cap: 'round' });
          g.moveTo(u!.x, u!.y).lineTo(v!.x, v!.y).stroke({ width: w, color: 0xfff4d6, alpha: al, cap: 'round' });
        }
      });
    }
    // the stars, behind or in front of the wizard by their depth
    pts.forEach((p, i) => {
      const sp = this.stars[i]!;
      const layer = p.z < 0 ? this.back : this.front;
      if (sp.parent !== layer) layer.addChild(sp);
      const size = STAR_SIZE * (1 + p.z * PERSP) * (1 - 0.55 * smooth(clamp01(f.shrink)));
      sp.position.set(p.x, p.y);
      sp.scale.set(size / Math.max(sp.texture.width, sp.texture.height, 1));
      sp.alpha = f.a * p.on * depth(p.z) * (1 - f.scatter);
      sp.visible = sp.alpha > 0.01;
    });
  }

  /** Hide everything (the default ring and swirls are the painted ones). */
  hide(): void {
    this.ring.clear();
    this.backLines.clear();
    this.frontLines.clear();
    for (const s of this.stars) s.visible = false;
  }

  private drawRing(f: SkyFrame, th: number): void {
    const g = this.ring;
    g.clear();
    if (f.ringA <= 0.01) return;
    const R = RING_R * (0.35 + 0.65 * smooth(clamp01(f.ring)));
    const ry = GROUND_S;
    g.ellipse(0, 0, R, R * ry).stroke({ width: 3, color: GOLD, alpha: f.ringA * 0.25 });
    g.ellipse(0, 0, R, R * ry).stroke({ width: 0.9, color: 0xfff1c9, alpha: f.ringA * 0.9 });
    g.ellipse(0, 0, R * 0.86, R * 0.86 * ry).stroke({ width: 0.5, color: GOLD, alpha: f.ringA * 0.55 });
    for (let k = 0; k < TICKS; k++) {
      const a = th + (k / TICKS) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const r1 = R * (k % TICK_LONG === 0 ? 1.1 : 1.05);
      // a tick at the back of the ring is dimmer
      const al = f.ringA * (0.45 + 0.4 * (0.5 + 0.5 * sa));
      g.moveTo(R * ca, R * sa * ry).lineTo(r1 * ca, r1 * sa * ry).stroke({ width: 0.6, color: GOLD, alpha: al });
    }
    for (let k = 0; k < RING_DOTS; k++) {
      const a = th + (k / RING_DOTS) * Math.PI * 2 + Math.PI / RING_DOTS;
      g.circle(R * Math.cos(a), R * Math.sin(a) * ry, 1.1).fill({ color: 0xfff8e6, alpha: f.ringA * (0.55 + 0.45 * (0.5 + 0.5 * Math.sin(a))) });
    }
  }
}
