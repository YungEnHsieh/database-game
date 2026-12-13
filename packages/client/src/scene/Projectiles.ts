import { Container, Graphics } from 'pixi.js';
import { WEAPONS, type Island, type Shot } from '@typewizard/shared';
import { BOLT_ART, type PixLike } from './boltArt.js';
import { Bolt, boltElement, type Impact } from './bolt.js';
import { FrameLoop } from './frameLoop.js';
import { ISLAND_PX } from './IslandView.js';
import type { Particles } from './Particles.js';
import { px } from './art.js';
import { TrailFx } from './trailFx.js';
import type { SkinFxStyle } from './staffSkinFx.js';
import { ARCANE_FX } from './arcaneFx.js';
import { FIRE_FX } from './fireFx.js';
import { FROST_FX } from './frostFx.js';
import { STAR_FLY_R, STAR_GOLD, drawStar, starLanding, starLift } from './starFx.js';

/**
 * v2.39.1: how much bigger a staff's ultimate bolt is drawn than its normal one — its trail grows as much. The vine
 * staff's ultimate seeds are the normal seed; the thunder staff has no bolt (its afterglow takes the strike's own width).
 */
const ULT_BOLT_FX: Partial<Record<Shot['weapon'], { normal: { len: number }; ult: { len: number } }>> = { wand: ARCANE_FX, fire: FIRE_FX, frost: FROST_FX };
const boltSize = (s: Pick<Shot, 'weapon' | 'ult'>): number => {
  const fx = s.ult ? ULT_BOLT_FX[s.weapon] : undefined;
  return fx ? fx.ult.len / fx.normal.len : 1;
};

/** Height of the launch / impact point above the island centre. */
export const SHOT_Y = -18;
/**
 * v2.28.3: a bolt is turned along the arc's tangent taken no later than this progress, so at the end of the flight
 * (and while it waits there for the server's result) it keeps the way it flew in; the landing uses the same.
 */
export const END_DIR_T = 0.98;
/** v2.28.3: a painted bolt whose landing is a separate impact loop fades out over this long (ms) as the loop starts. */
const HANDOFF_MS = 100;
/** Point on the slight arc between two islands at progress t (0..1). */
/**
 * v2.28.3: point on a bolt's flight at progress t: the slight arc from (sx, sy) — the caster's staff tip, or the
 * island's launch point — to the impact point over island b, as high as arcPoint's for the same two islands.
 */
export function flightPoint(sx: number, sy: number, a: Island, b: Island, t: number, land?: { dx: number; dy: number }): { x: number; y: number } {
  // docs/SPEC-star-staff.md: a star is thrown on a high arc
  const lift = land ? starLift(Math.hypot(b.x + land.dx - sx, b.y + land.dy - sy)) : arcPoint(a, b, 0).lift;
  // docs/SPEC-star-staff.md: a star lands on the island's ground at its own spot (dy from the island's centre)
  const ex = b.x + (land?.dx ?? 0);
  const ey = land ? b.y + land.dy : b.y + SHOT_Y;
  return { x: sx + (ex - sx) * t, y: sy + (ey - sy) * t - lift * 4 * t * (1 - t) };
}

/**
 * docs/SPEC-star-staff.md: a homing star (the ultimate) is steered like a missile: it has its own place and velocity, and
 * every step takes the acceleration that would bring it onto its target exactly when the server lands it (constant-
 * acceleration intercept over the time left: a = 2 (T − p − v·τ) / τ², capped at HOMING_MAX_ACC). The target is its locked
 * enemy's island now, so after a teleport the star keeps its flight and bends towards the new place — no jump. It leaves the
 * clump at HOMING_SPEED in its own direction (mostly up, fanned out by its index), which gives the swing out and back.
 */
const HOMING_SPEED = 620;
const HOMING_MAX_ACC = 16000;
const HOMING_STEP = 1000 / 120;
interface Homing {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Server time it has been stepped to. */
  at: number;
}
function homingStart(sx: number, sy: number, burst: { i: number }, at: number): Homing {
  const frac = (v: number) => v - Math.floor(v);
  const out = -Math.PI / 2 + (frac(burst.i * 0.618) - 0.5) * 2.4;
  return { x: sx, y: sy, vx: Math.cos(out) * HOMING_SPEED, vy: Math.sin(out) * HOMING_SPEED, at };
}
/** Steps `h` up to server time `now`, steering at (tx, ty) for a landing at `arriveAt`. */
function homingStep(h: Homing, tx: number, ty: number, arriveAt: number, now: number): void {
  while (h.at < now) {
    const dtMs = Math.min(HOMING_STEP, now - h.at);
    const tau = (arriveAt - h.at) / 1000;
    const dt = dtMs / 1000;
    if (tau <= dt) {
      // the last step (or past the landing, waiting for the server's result): onto the target
      const k = tau > 0 ? dt / tau : 1;
      h.x += (tx - h.x) * Math.min(1, k);
      h.y += (ty - h.y) * Math.min(1, k);
    } else {
      let ax = (2 * (tx - h.x - h.vx * tau)) / (tau * tau);
      let ay = (2 * (ty - h.y - h.vy * tau)) / (tau * tau);
      const a = Math.hypot(ax, ay);
      if (a > HOMING_MAX_ACC) {
        ax *= HOMING_MAX_ACC / a;
        ay *= HOMING_MAX_ACC / a;
      }
      h.vx += ax * dt;
      h.vy += ay * dt;
      h.x += h.vx * dt;
      h.y += h.vy * dt;
    }
    h.at += dtMs;
  }
}

export function arcPoint(a: Island, b: Island, t: number): { x: number; y: number; lift: number } {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const lift = Math.min(40, 20 + dist * 0.025);
  return { x: a.x + (b.x - a.x) * t, y: a.y + SHOT_Y + (b.y - a.y) * t - lift * 4 * t * (1 - t), lift };
}

const colourCache = new Map<string, number>();
const num = (c: string): number => {
  let n = colourCache.get(c);
  if (n === undefined) colourCache.set(c, (n = parseInt(c.slice(1), 16)));
  return n;
};

/**
 * Draws a bolt design with a `Graphics`: one design pixel = one island art pixel (`k` world units), laid out
 * in the bolt's own frame (head at the origin, flying towards +x). The graphic is then simply rotated to the
 * flight direction — no re-alignment on the way.
 */
class BoltPix implements PixLike {
  private g!: Graphics;
  private k = 1;

  begin(g: Graphics, k: number): void {
    this.g = g;
    this.k = k;
  }

  dot(x: number, y: number, c: string): void {
    const k = this.k;
    this.g.rect(Math.round(x) * k - k / 2, Math.round(y) * k - k / 2, k, k).fill(num(c));
  }

  rect(x: number, y: number, w: number, h: number, c: string): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.dot(x + i, y + j, c);
  }

  disc(cx: number, cy: number, r: number, c: string): void {
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j <= r * r + r * 0.6) this.dot(cx + i, cy + j, c);
  }

  ring(cx: number, cy: number, r: number, dashes: number, rot: number, c: string): void {
    for (let a = 0; a < Math.PI * 2; a += 0.12) {
      if (Math.floor(((a + rot) / (Math.PI * 2)) * dashes * 2) % 2 === 0) this.dot(cx + Math.cos(a) * r, cy + Math.sin(a) * r, c);
    }
  }
}

interface ShotView {
  g: Graphics;
  /** v2.23.4: the painted bolt (scene/bolt.ts) instead of the pixel bolt in `g`, when the staff has one. */
  ball: Bolt | null;
  /** ms carried over between trail particles. */
  emit: { ms: number };
  /** v2.28.3: progress reached so far (it never goes back when the estimated server clock is nudged). */
  t: number;
  /** v2.28.3: the shot's staff, for how it lands. */
  weapon: Shot['weapon'];
  ult: boolean;
  /** v2.28.3: where the bolt left (the caster's staff tip, else the island's launch point), world units. */
  ox: number;
  oy: number;
  /** v2.39.1: the shooter's trail cosmetic colour (null: none), and where the bolt was last drawn (world units). */
  color: number | null;
  lx: number;
  ly: number;
  /** docs/SPEC-star-staff.md: `g` holds the drawn star (kept, only moved and turned). */
  star?: boolean;
  /** docs/SPEC-star-staff.md: a homing star's own place and velocity, and the point it keeps to in its last ultCommitMs. */
  homing?: Homing;
  commit?: { x: number; y: number };
}

/** v2.28.3: a painted bolt handing over to its impact loop: it fades where it stopped. */
interface Handoff {
  ball: Bolt;
  age: number;
}

/** v2.23.4: a painted bolt landing — it swells and fades where it hit. */
interface Flare {
  ball: Bolt;
  ms: number;
  scale: number;
  age: number;
  /** The bolt's scale when it landed. */
  sx: number;
  sy: number;
}

/** v2.23.4: a one-shot landing loop (e.g. the wand's energy spreading out), played once where the bolt hit. */
interface Burst {
  loop: FrameLoop;
  key: string;
  ms: number;
  age: number;
}

/**
 * Projectiles in flight, drawn as pixel art (boltArt.ts) every frame into a pooled `Graphics`.
 * v2.39.1: a shooter's trail cosmetic draws its trail lightly over the bolt (trailFx.ts, `trails`, on top of every bolt).
 * v2.23.4: a staff whose shot has a painted element (bolt.ts: fire and the wand so far, normal and ultimate) flies the
 * shared bolt with its element's helper particles, and lands with a swell (fire) or a one-shot impact loop (the wand).
 * Bolts and impact loops are pooled per kind; their particles share the scene's pool.
 */
export class Projectiles extends Container {
  private readonly live = new Map<number, ShotView>();
  private readonly spare: Graphics[] = [];
  private readonly spareBalls = new Map<string, Bolt[]>();
  private readonly spareBursts = new Map<string, FrameLoop[]>();
  private flares: Flare[] = [];
  private bursts: Burst[] = [];
  private handoffs: Handoff[] = [];
  private readonly pix = new BoltPix();
  private readonly tmp = { x: 0, y: 0 };
  /** v2.28.3: the latest flight direction near the end per (from > to), so the landing turns the way the bolt flew. */
  private readonly endDirs = new Map<string, number>();

  /** v2.28.3: the direction a bolt from island `from` to `to` last flew in at its end (undefined if none seen). */
  endDir(from: number, to: number): number | undefined {
    return this.endDirs.get(`${from}>${to}`);
  }

  /** v2.39.1: the shop's bolt trails, over the bolts (kept on top in `update`). */
  readonly trails = new TrailFx();

  constructor(private readonly particles: Particles) {
    super();
    this.addChild(this.trails);
  }

  private take(s: Shot): ShotView {
    let g = this.spare.pop();
    if (!g) {
      g = new Graphics();
      this.addChild(g);
    }
    g.visible = true;
    return { g, ball: null, emit: { ms: 0 }, t: 0, weapon: s.weapon, ult: s.ult, ox: 0, oy: 0, color: null, lx: 0, ly: 0 };
  }

  /**
   * A shot is over. v2.28.3: a painted bolt that got (nearly) there and lands with a separate impact loop fades out
   * over HANDOFF_MS instead of blinking off, overlapping the loop's start; one that lands with a swell is replaced
   * there by the swelling bolt itself (same spot, same turn), so it simply goes.
   */
  private release(v: ShotView, handoff = false): void {
    v.g.clear();
    v.g.visible = false;
    v.g.scale.set(1);
    v.g.rotation = 0;
    this.spare.push(v.g);
    if (!v.ball) return;
    const el = boltElement(v.weapon, v.ult);
    if (handoff && v.t > 0.85 && el && 'impact' in el.land) this.handoffs.push({ ball: v.ball, age: 0 });
    else this.dropBall(v.ball);
  }

  /** A pooled painted bolt for this staff and shot (null = the staff still draws pixel bolts). */
  private takeBall(weapon: Shot['weapon'], ult: boolean): Bolt | null {
    const el = boltElement(weapon, ult);
    if (!el) return null;
    const kind = ult ? `${weapon}-ult` : weapon;
    let b = this.spareBalls.get(kind)?.pop();
    if (!b) {
      b = new Bolt(kind, el);
      this.addChild(b);
    }
    b.visible = true;
    b.alpha = 1;
    return b;
  }

  private dropBall(b: Bolt): void {
    b.visible = false;
    let list = this.spareBalls.get(b.kind);
    if (!list) this.spareBalls.set(b.kind, (list = []));
    list.push(b);
  }

  private startBurst(key: string, im: Impact, x: number, y: number): void {
    let loop = this.spareBursts.get(key)?.pop();
    if (!loop) {
      loop = new FrameLoop(im.frames(), im.ref, im.len);
      this.addChild(loop);
    }
    loop.visible = true;
    loop.alpha = 1;
    loop.scale.set(im.len / im.ref); // a pooled loop: the size as tuned now (/demo)
    loop.position.set(x, y + (im.offsetY ?? 0));
    loop.show(0);
    this.bursts.push({ loop, key, ms: im.frameMs, age: 0 });
  }

  /**
   * v2.23.4: a shot lands at `(x, y)` flying at `dir`: a painted bolt swells and fades there or plays its one-shot
   * impact loop, and throws out a few of its element's pieces (no flash). Returns false when `weapon` has no painted
   * shot (the caller draws its pixel burst).
   */
  flare(weapon: Shot['weapon'], x: number, y: number, dir: number, ult: boolean, now: number): boolean {
    const el = boltElement(weapon, ult);
    if (!el) return false;
    if ('impact' in el.land) this.startBurst(ult ? `${weapon}-ult` : weapon, el.land.impact(), x, y);
    else {
      const ball = this.takeBall(weapon, ult)!;
      ball.place(x, y, dir);
      ball.animate(now);
      const { ms, scale } = el.land.flare();
      this.flares.push({ ball, ms, scale, age: 0, sx: ball.scale.x, sy: ball.scale.y });
    }
    el.burst(this.particles, x, y, dir);
    return true;
  }

  private updateLandings(dt: number, now: number): void {
    this.flares = this.flares.filter((f) => {
      f.age += dt;
      const u = f.age / f.ms;
      if (u >= 1) {
        this.dropBall(f.ball);
        return false;
      }
      // Swells fast then slows (ease-out) while fading out over the second half.
      const grow = 1 + (f.scale - 1) * (1 - (1 - u) * (1 - u));
      f.ball.scale.set(f.sx * grow, f.sy * grow);
      f.ball.animate(now);
      f.ball.alpha = u < 0.25 ? 1 : 1 - (u - 0.25) / 0.75;
      return true;
    });
    this.handoffs = this.handoffs.filter((h) => {
      h.age += dt;
      const u = h.age / HANDOFF_MS;
      if (u >= 1) {
        this.dropBall(h.ball);
        return false;
      }
      h.ball.alpha = 1 - u;
      h.ball.animate(now);
      return true;
    });
    this.bursts = this.bursts.filter((b) => {
      b.age += dt;
      const i = Math.floor(b.age / b.ms);
      if (i >= b.loop.count) {
        b.loop.visible = false;
        let list = this.spareBursts.get(b.key);
        if (!list) this.spareBursts.set(b.key, (list = []));
        list.push(b.loop);
        return false;
      }
      b.loop.show(i);
      // The last frame fades out rather than blinking off.
      b.loop.alpha = i < b.loop.count - 1 ? 1 : 1 - (b.age - i * b.ms) / b.ms;
      return true;
    });
  }

  update(
    shots: readonly Shot[],
    island: (id: number) => Island | undefined,
    now: number,
    dt: number,
    trailOf: (s: Shot) => number | { color: number; style?: SkinFxStyle } | null = () => null,
    originOf?: (s: Shot, out: { x: number; y: number }) => { x: number; y: number } | null,
    /** docs/SPEC-star-staff.md: the island a locked-on shot (`markPid`) falls on now (its target's), else undefined. */
    aimOf?: (s: Shot) => Island | undefined,
  ): void {
    this.updateLandings(dt, now);
    this.trails.update(dt);
    // v2.39.1: the trails lie over the bolts (lightly: they come in from clear at the bolt's head), so they stay on top
    // as new pooled bolts are added.
    if (this.children[this.children.length - 1] !== this.trails) this.addChild(this.trails);
    const seen = new Set<number>();
    for (const s of shots) {
      const a = island(s.from);
      const b = island(s.to);
      if (!a || !b) continue;
      seen.add(s.id);
      // docs/SPEC-star-staff.md: a star still waiting in its cluster is drawn by StarFx; it flies from where it waited
      if (s.burst && now < s.launchAt) continue;
      let v = this.live.get(s.id);
      if (!v) {
        v = this.take(s);
        // docs/SPEC-starry-staff.md: a staff skin's trail brings its own style
        const tl = trailOf(s);
        v.color = tl === null ? null : typeof tl === 'number' ? tl : tl.color;
        if (tl !== null && typeof tl === 'object' && tl.style) this.trails.setStyle(s.id, tl.style);
        this.live.set(s.id, v);
        // Where it leaves: the caster's staff tip, taken once (the staff keeps swinging after).
        const o = originOf?.(s, this.tmp) ?? arcPoint(a, b, 0);
        v.ox = o.x;
        v.oy = o.y;
      }
      // v2.27 / v2.28.3: progress only goes forward, and the turn is the tangent no later than END_DIR_T — at the very
      // end the look-ahead point used to coincide with the bolt, the angle fell to 0 and the bolt shook while it waited.
      const t = (v.t = Math.max(v.t, Math.min(1, Math.max(0, (now - s.launchAt) / Math.max(1, s.arriveAt - s.launchAt)))));
      // v2.28.3: the whole flight is one arc from the staff tip to the impact point (the server's timing).
      const land = s.burst ? starLanding(s.burst) : undefined;
      // docs/SPEC-star-staff.md: the ultimate's stars home in on their target
      let p: { x: number; y: number };
      if (s.burst && s.markPid) {
        v.homing ??= homingStart(v.ox, v.oy, s.burst, Math.max(s.launchAt, now - 1000));
        // its last ultCommitMs it keeps to the place its target stood then (the server judges that island): a teleport
        // after that leaves it to crash into the ground there
        const commitMs = WEAPONS[s.weapon].burst?.ultCommitMs ?? 0;
        if (!v.commit) {
          const tg = aimOf?.(s) ?? b;
          if (now >= s.arriveAt - commitMs) v.commit = { x: tg.x, y: tg.y + SHOT_Y };
          else homingStep(v.homing, tg.x, tg.y + SHOT_Y, s.arriveAt, now);
        }
        if (v.commit) homingStep(v.homing, v.commit.x, v.commit.y, s.arriveAt, now);
        p = v.homing;
      } else p = flightPoint(v.ox, v.oy, a, b, t, land);
      const te = Math.min(t, END_DIR_T);
      const p0 = flightPoint(v.ox, v.oy, a, b, te, land);
      const q = flightPoint(v.ox, v.oy, a, b, te + 0.02, land);
      const dir = Math.atan2(q.y - p0.y, q.x - p0.x);
      this.endDirs.set(`${s.from}>${s.to}`, dir);
      // v2.36.2: thunder has no bolt in flight — its chain and storm are drawn by scene/thunderFx.ts when it lands.
      if (s.weapon === 'thunder') continue;
      // docs/SPEC-wind-staff.md: nor the wind staff — its gust is drawn by scene/windFx.ts
      if (s.gust) continue;
      // v2.39.1: the shooter's trail cosmetic, behind the bolt.
      if (v.color !== null) this.trails.follow(s.id, p.x, p.y, v.color, boltSize(s), s.ult);
      v.lx = p.x;
      v.ly = p.y;
      // docs/SPEC-star-staff.md: a smooth star (drawn once, then turned) trailing gold twinkles
      if (s.weapon === 'star') {
        if (!v.star) {
          drawStar(v.g.clear(), s.ult ? STAR_FLY_R * 1.25 : STAR_FLY_R, s.ult);
          v.star = true;
        }
        v.g.position.set(p.x, p.y);
        v.g.rotation = now / 120;
        v.g.scale.set(1);
        v.emit.ms += dt;
        while (v.emit.ms >= 28) {
          v.emit.ms -= 28;
          this.particles.spawn({ x: p.x + (Math.random() - 0.5) * 6, y: p.y + (Math.random() - 0.5) * 6, color: Math.random() < 0.5 ? STAR_GOLD : 0xffffff, shape: Math.random() < 0.6 ? 'twinkle' : 'star', size: 6 + Math.random() * 5, life: 300, endScale: 0.1, alpha: 0.85 });
        }
        continue;
      }
      v.ball ??= this.takeBall(s.weapon, s.ult);
      if (v.ball) {
        v.ball.place(p.x, p.y, dir);
        v.ball.animate(now);
        boltElement(s.weapon, s.ult)!.trail(this.particles, p.x, p.y, dir, v.emit, dt);
        continue;
      }
      const k = px(ISLAND_PX);
      v.g.position.set(p.x, p.y);
      v.g.rotation = dir;
      v.g.clear();
      this.pix.begin(v.g, k);
      BOLT_ART[s.weapon](this.pix, now - s.launchAt, s.ult, 0, 0);
    }
    for (const [id, v] of this.live) {
      if (seen.has(id)) continue;
      // v2.39.1: a trail that got there leaves its ring where the bolt landed.
      this.trails.end(id, v.color !== null && v.t > 0.85 ? { x: v.lx, y: v.ly, color: v.color, ult: v.ult, size: boltSize(v) } : null);
      this.release(v, true);
      this.live.delete(id);
    }
  }

  clearAll(): void {
    for (const v of this.live.values()) this.release(v);
    this.trails.clearAll();
    this.live.clear();
    for (const f of this.flares) this.dropBall(f.ball);
    this.flares = [];
    for (const h of this.handoffs) this.dropBall(h.ball);
    this.handoffs = [];
    for (const b of this.bursts) b.loop.visible = false;
    for (const b of this.bursts) {
      let list = this.spareBursts.get(b.key);
      if (!list) this.spareBursts.set(b.key, (list = []));
      list.push(b.loop);
    }
    this.bursts = [];
  }
}
