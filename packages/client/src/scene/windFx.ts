import { CanvasSource, Container, Mesh, MeshGeometry, Sprite, Texture } from 'pixi.js';
import { WEAPONS, gustPower, type Island, type Shot } from '@typewizard/shared';
import { GROUND_S } from './feetRing.js';

/**
 * docs/SPEC-wind-staff.md (trial): the wind staff's gusts. A gust is drawn from its shot (`Shot.gust`) and the server clock:
 *  - the fan: a mesh per width (shared), coloured from one tiny gradient with the damage curve as its brightness (near
 *    bright, far faint), so the whole reach is visible at once (the opponent sees where to get out of);
 *  - the front: one soft arc across the fan at the server's front (speed × time since launch), its leading edge white, a teal
 *    haze trailing behind, the ends tapering off; fainter further out. Its textures are painted once per radius step
 *    (ARC_STEP apart, so its thickness stays about the same in world units) and the two nearest ones are scaled and crossfaded;
 *  - streaks: soft thin lines flying out with the front, fainter further out;
 *  - a little swirl at the caster as it blows;
 *  - while I type a name that would blow at an enemy, the same fan faintly from my island (`preview`).
 * Everything is drawn once and only moved, turned, scaled and faded (docs/SPEC-star-flow-gpu.md). Once its shot is resolved
 * docs/SPEC-wind-staff.md §2: the fan fades away over CONE_FADE_MS after the gust leaves; the front and streaks keep going to
 * the map's end whether or not it hit anyone (a hit resolves the shot, the picture goes on), then fade out over FADE_MS.
 */
const FADE_MS = 260;
/** The fan (the reach) fades out from FADE_IN_MS to this long after the gust leaves. */
const CONE_FADE_MS = 900;
const FADE_IN_MS = 120;
const SWIRL_MS = 260;
/** A pin's whirlwind fades out over its last this many ms. */
const PIN_FADE_MS = 300;
/**
 * The fan is a mesh (its shape from triangles, no big picture): CONE_ROWS rows out to CONE_LEN (world units: past the farthest
 * corner) × columns across, coloured from a tiny gradient (CONE_TEX_W along × CONE_TEX_H across: near bright / far faint,
 * pale in the middle / fuller at the sides). The renderer has no antialiasing, so each side gets a strip CONE_EDGE wide
 * outside it that fades from the side's colour to clear (the gradient's first / last row is clear) — a clean straight edge.
 */
const CONE_LEN = 1900;
const CONE_ROWS = 24;
const CONE_TEX_W = 64;
const CONE_TEX_H = 16;
const CONE_EDGE = 2.5;
/** Height of the gust above the island centre (the bolts' launch height). */
const GUST_Y = -18;
/** The fan: white near the caster, turning a light teal further out (so it reads on the sky's white clouds too). */
const WIND_NEAR = { r: 250, g: 255, b: 254 };
const WIND_FAR = { r: 150, g: 214, b: 204 };
/** The front's arc textures: radii ARC_R0 × ARC_STEP^n up to ARC_MAX, ARC_K world units a pixel; its band reaches ARC_LEAD
 *  ahead of the radius and ARC_TAIL behind (world units). */
const ARC_R0 = 40;
const ARC_STEP = 1.25;
const ARC_MAX = 2300;
const ARC_K = 2;
const ARC_LEAD = 6;
const ARC_TAIL = 60;

const textureOf = (c: HTMLCanvasElement) => new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear' }) });
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 0..1: how strong the wind staff's gust is `d` away (1 up to `near`, 0 at its least). */
function strength(d: number): number {
  const w = WEAPONS.wind;
  const m = w.gust?.minMul ?? 0;
  return m >= 1 ? 1 : (gustPower(w, d, false) / w.power - m) / (1 - m);
}

let coneTex: Texture | null = null;
/**
 * The fan's colours: x along (0 at the caster, 1 at CONE_LEN), y across (rows 1..H−2 from one side to the other; rows 0 and
 * H−1 clear, for the edge strips to fade into).
 */
function coneTexture(): Texture {
  if (coneTex) return coneTex;
  const c = document.createElement('canvas');
  c.width = CONE_TEX_W;
  c.height = CONE_TEX_H;
  const x2 = c.getContext('2d')!;
  const img = x2.createImageData(CONE_TEX_W, CONE_TEX_H);
  for (let y = 0; y < CONE_TEX_H; y++) {
    // docs/SPEC-wind-staff.md §2: paler in the middle, fuller towards the sides
    const across = Math.abs(((y - 1) / (CONE_TEX_H - 3)) * 2 - 1);
    const side = y === 0 || y === CONE_TEX_H - 1 ? 0 : 0.35 + 0.65 * across * across;
    for (let x = 0; x < CONE_TEX_W; x++) {
      const dw = (x / (CONE_TEX_W - 1)) * CONE_LEN;
      const k = strength(dw);
      const ends = smooth(0, 90, dw) * (1 - smooth(CONE_LEN * 0.85, CONE_LEN, dw));
      const mix = (n: number, f: number) => n + (f - n) * (1 - k);
      const i = (y * CONE_TEX_W + x) * 4;
      img.data[i] = Math.round(mix(WIND_NEAR.r, WIND_FAR.r));
      img.data[i + 1] = Math.round(mix(WIND_NEAR.g, WIND_FAR.g));
      img.data[i + 2] = Math.round(mix(WIND_NEAR.b, WIND_FAR.b));
      img.data[i + 3] = Math.round((0.16 + 0.4 * k) * side * ends * 255);
    }
  }
  x2.putImageData(img, 0, 0);
  return (coneTex = textureOf(c));
}

const coneGeoms = new Map<number, MeshGeometry>();
/**
 * The fan `deg` wide as a mesh, apex at (0, 0), pointing +x: a grid of rows out along it × columns across it (one per ~2.5°),
 * plus a strip CONE_EDGE wide outside each side (its inner edge the side's colour, its outer the clear row).
 */
function coneGeometry(deg: number): MeshGeometry {
  let geo = coneGeoms.get(deg);
  if (geo) return geo;
  const half = (deg * Math.PI) / 360;
  const cols = Math.max(4, Math.ceil(deg / 2.5));
  const H = CONE_TEX_H;
  // texel centres: the first and last inside rows, and the clear rows
  const vIn = (t: number) => (1.5 + t * (H - 3)) / H;
  const vOut0 = 0.5 / H;
  const vOut1 = (H - 0.5) / H;
  const uOf = (d: number) => (0.5 + (d / CONE_LEN) * (CONE_TEX_W - 1)) / CONE_TEX_W;
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  // the grid: (rows + 1) × (cols + 1), then two outer edge columns (the strips)
  const W = cols + 3;
  for (let r = 0; r <= CONE_ROWS; r++) {
    const d = (r / CONE_ROWS) * CONE_LEN;
    const u = uOf(d);
    // the strip's outer point: the side's point pushed CONE_EDGE out, square to the side
    const sx = (sgn: number) => {
      const a = sgn * half;
      const nx = -Math.sin(a) * sgn;
      const ny = Math.cos(a) * sgn;
      return [Math.cos(a) * d + nx * CONE_EDGE, Math.sin(a) * d + ny * CONE_EDGE];
    };
    const [lx, ly] = sx(-1);
    pos.push(lx!, ly!);
    uvs.push(u, vOut0);
    for (let c = 0; c <= cols; c++) {
      const t = c / cols;
      const a = -half + t * 2 * half;
      pos.push(Math.cos(a) * d, Math.sin(a) * d);
      uvs.push(u, vIn(t));
    }
    const [rx, ry] = sx(1);
    pos.push(rx!, ry!);
    uvs.push(u, vOut1);
  }
  for (let r = 0; r < CONE_ROWS; r++) {
    for (let c = 0; c < W - 1; c++) {
      const a = r * W + c;
      const b = a + W;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  geo = new MeshGeometry({ positions: new Float32Array(pos), uvs: new Float32Array(uvs), indices: new Uint32Array(idx) });
  coneGeoms.set(deg, geo);
  return geo;
}

/** A fan `deg` wide (a mesh sharing its geometry and colours with every other fan that wide). */
const coneMesh = (deg: number): Mesh => new Mesh({ geometry: coneGeometry(deg), texture: coneTexture() });

/** The front's radius steps. */
const ARC_RADII: number[] = [];
for (let r = ARC_R0; r < ARC_MAX * ARC_STEP; r *= ARC_STEP) ARC_RADII.push(r);

const arcs = new Map<string, { tex: Texture; ax: number; ay: number }>();
/**
 * The front at radius `R` of a fan `deg` wide: an arc band (apex at the anchor, pointing +x), its leading edge white, a teal
 * haze trailing ARC_TAIL behind, both ends tapering off over the outer quarter of the half-angle.
 */
function arcTexture(deg: number, R: number): { tex: Texture; ax: number; ay: number } {
  const key = `${deg}:${R}`;
  let t = arcs.get(key);
  if (t) return t;
  const half = (deg * Math.PI) / 360;
  const r0 = Math.max(1, R - ARC_TAIL);
  const r1 = R + ARC_LEAD;
  const x0 = r0 * Math.cos(half) - 4;
  const w = Math.ceil((r1 - x0) / ARC_K) + 4;
  const h = Math.ceil((2 * r1 * Math.sin(half)) / ARC_K) + 8;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d')!;
  // world units, apex at (−x0, h/2 px)
  x.setTransform(1 / ARC_K, 0, 0, 1 / ARC_K, -x0 / ARC_K + 1, h / 2);
  const g = x.createRadialGradient(0, 0, r0, 0, 0, r1);
  const at = (r: number) => (r - r0) / (r1 - r0);
  g.addColorStop(0, 'rgba(150,214,204,0)');
  g.addColorStop(at(R - ARC_TAIL * 0.6), 'rgba(160,220,210,0.35)');
  g.addColorStop(at(R - 14), 'rgba(225,248,243,0.8)');
  g.addColorStop(at(R - 2), 'rgba(255,255,255,0.95)');
  g.addColorStop(at(R), 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.beginPath();
  x.arc(0, 0, r1, -half, half);
  x.arc(0, 0, r0, half, -half, true);
  x.closePath();
  x.fill();
  // taper both ends: keep the middle, fade the outer quarter of each side
  x.globalCompositeOperation = 'destination-in';
  const cg = x.createConicGradient(-half, 0, 0);
  // the fan is 2·half of the turn's 2π: the share f of the conic gradient, from −half (stop 0) to +half (stop f)
  const f = half / Math.PI;
  cg.addColorStop(0, 'rgba(0,0,0,0)');
  cg.addColorStop(f * 0.25, 'rgba(0,0,0,1)');
  cg.addColorStop(f * 0.75, 'rgba(0,0,0,1)');
  cg.addColorStop(f, 'rgba(0,0,0,0)');
  cg.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = cg;
  x.fillRect(x0 - 10, -r1 - 10, r1 - x0 + 20, 2 * r1 + 20);
  t = { tex: textureOf(c), ax: (-x0 / ARC_K + 1) / w, ay: 0.5 };
  arcs.set(key, t);
  return t;
}

let streakTex: Texture | null = null;
/** A thin line, its head at the right end (x 92), fading out towards its tail (96 × 10 px). */
function streakTexture(): Texture {
  if (streakTex) return streakTex;
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 10;
  const x = c.getContext('2d')!;
  const g = x.createLinearGradient(0, 0, 96, 0);
  g.addColorStop(0, 'rgba(232,250,246,0)');
  g.addColorStop(0.6, 'rgba(240,252,250,0.45)');
  g.addColorStop(0.9, 'rgba(255,255,255,0.8)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.strokeStyle = g;
  x.lineCap = 'round';
  x.lineWidth = 1.8;
  // a soft, light teal haze under the line (soft rather than a hard outline)
  x.shadowColor = 'rgba(110,190,178,0.5)';
  x.shadowBlur = 5;
  x.beginPath();
  x.moveTo(2, 5);
  x.quadraticCurveTo(48, 3.5, 92, 5);
  x.stroke();
  return (streakTex = textureOf(c));
}

let swirlTex: Texture | null = null;
/** An open ring of wind (two arcs), 96 px. */
function swirlTexture(): Texture {
  if (swirlTex) return swirlTex;
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const x = c.getContext('2d')!;
  x.lineCap = 'round';
  x.shadowColor = 'rgba(60,150,138,0.85)';
  x.shadowBlur = 4;
  for (const [a0, r, w] of [
    [0, 36, 4],
    [Math.PI, 30, 3],
    [Math.PI / 2, 22, 2.5],
  ] as const) {
    x.strokeStyle = 'rgba(245,253,251,0.95)';
    x.lineWidth = w;
    x.beginPath();
    x.arc(48, 48, r, a0, a0 + Math.PI * 1.15);
    x.stroke();
  }
  return (swirlTex = textureOf(c));
}

interface Streak {
  s: Sprite;
  off: number;
  sp: number;
  wob: number;
  delay: number;
}

interface Gust {
  ox: number;
  oy: number;
  dir: number;
  half: number;
  speed: number;
  launchAt: number;
  endAt: number;
  reach: number;
  ult: boolean;
  deg: number;
  cone: Mesh;
  /** The front: the two arc sprites crossfaded between radius steps. */
  arcs: [Sprite, Sprite];
  streaks: Streak[];
  swirl: Sprite;
  root: Container;
}

export class WindFx extends Container {
  private readonly gusts = new Map<number, Gust>();
  /** The fan shown faintly while I type a name it would blow at (under the gusts). */
  /** docs/SPEC-wind-staff.md §2: a pinned player's whirlwind at their feet (two rings lying on the ground, turning). */
  private readonly pins = new Map<string, Sprite[]>();
  private ghost: Mesh | null = null;
  private ghostDeg = 0;
  private ghostA = 0;

  /**
   * docs/SPEC-wind-staff.md §2: while I type an enemy's island with the wind staff, the fan it would blow (`deg` wide; the
   * ultimate's when typed in CAPS with rage full) shows faintly from my island, stronger the more of the name is typed (`k`
   * 0..1). null: nothing typed at an enemy (it fades out).
   */
  preview(aim: { from: { x: number; y: number }; to: { x: number; y: number }; deg: number; k: number } | null, dt: number): void {
    const target = aim ? 0.6 + 0.4 * aim.k : 0;
    // ease towards it (fades in and out over ~0.1 s)
    this.ghostA += (target - this.ghostA) * Math.min(1, dt / 90);
    if (aim && (!this.ghost || this.ghostDeg !== aim.deg)) {
      this.ghost?.destroy();
      this.ghost = coneMesh(aim.deg);
      this.ghostDeg = aim.deg;
      this.addChildAt(this.ghost, 0);
    }
    const gh = this.ghost;
    if (!gh) return;
    if (aim) {
      gh.position.set(aim.from.x, aim.from.y);
      gh.rotation = Math.atan2(aim.to.y - aim.from.y, aim.to.x - aim.from.x);
    }
    gh.alpha = this.ghostA;
    gh.visible = this.ghostA > 0.01;
  }

  private start(s: Shot, o: { x: number; y: number }, to: { x: number; y: number }): Gust {
    const g = s.gust!;
    const root = new Container();
    this.addChild(root);
    const ox = o.x;
    const oy = o.y;
    const dir = Math.atan2(to.y - o.y, to.x - o.x);
    const half = (g.deg * Math.PI) / 360;
    const cone = coneMesh(g.deg);
    cone.position.set(ox, oy);
    cone.rotation = dir;
    cone.alpha = 0;
    root.addChild(cone);
    // the front: every radius step's texture now (one upload each, at the first gust of this width)
    for (const R of ARC_RADII) arcTexture(g.deg, R);
    const arc = () => {
      const a = new Sprite(arcTexture(g.deg, ARC_RADII[0]!).tex);
      a.position.set(ox, oy);
      a.rotation = dir;
      a.visible = false;
      root.addChild(a);
      return a;
    };
    const arcs: [Sprite, Sprite] = [arc(), arc()];
    const streaks = Array.from({ length: s.ult ? 16 : 10 }, () => {
      const st = new Sprite(streakTexture());
      st.anchor.set(0.96, 0.6);
      st.blendMode = 'normal';
      st.visible = false;
      root.addChild(st);
      return { s: st, off: (Math.random() * 2 - 1) * 0.9, sp: 0.82 + Math.random() * 0.2, wob: Math.random() * Math.PI * 2, delay: Math.random() * 90 };
    });
    const swirl = new Sprite(swirlTexture());
    swirl.anchor.set(0.5);
    swirl.position.set(ox, oy);
    swirl.blendMode = 'normal';
    root.addChild(swirl);
    return {
      ox,
      oy,
      dir,
      half,
      speed: g.speed,
      launchAt: s.launchAt,
      endAt: g.endAt,
      reach: (g.speed * (g.endAt - s.launchAt)) / 1000,
      ult: s.ult,
      deg: g.deg,
      cone,
      arcs,
      streaks,
      swirl,
      root,
    };
  }

  /**
   * `ends(s)`: where a gust is drawn from and towards (taken once, as it starts) — the caster's wizard and the wizard on the
   * typed island, as the aim line is, so the fan sits centred on them (the server judges from island centres; the two are
   * the same few units apart on every island). Null: the islands' centres.
   */
  update(
    shots: readonly Shot[],
    island: (id: number) => Island | undefined,
    now: number,
    ends?: (s: Shot) => { from: { x: number; y: number }; to: { x: number; y: number } } | null,
  ): void {
    for (const s of shots) {
      if (!s.gust) continue;
      if (this.gusts.has(s.id)) continue;
      const e = ends?.(s);
      if (e) {
        this.gusts.set(s.id, this.start(s, e.from, e.to));
        continue;
      }
      const a = island(s.from);
      const b = island(s.to);
      if (a && b) this.gusts.set(s.id, this.start(s, { x: a.x, y: a.y + GUST_Y }, { x: b.x, y: b.y + GUST_Y }));
    }
    for (const [id, g] of this.gusts) {
      const t = now - g.launchAt;
      const out = now - g.endAt;
      const fade = Math.min(1, Math.max(0, t / FADE_IN_MS)) * (out > 0 ? Math.max(0, 1 - out / FADE_MS) : 1);
      if (fade <= 0 && t > 0) {
        g.root.destroy({ children: true });
        this.gusts.delete(id);
        continue;
      }
      const r = Math.min(g.reach, Math.max(0, (g.speed * t) / 1000));
      const boost = g.ult ? 1.35 : 1;
      g.cone.alpha = Math.min(1, fade * boost) * (1 - smooth(FADE_IN_MS, CONE_FADE_MS, t));
      // the front: the radius steps just under and over r, each scaled to r, crossfaded by where r lies between them
      const k = strength(r);
      const n = Math.max(0, Math.min(ARC_RADII.length - 2, Math.floor(Math.log(Math.max(r, ARC_R0) / ARC_R0) / Math.log(ARC_STEP))));
      const lo = ARC_RADII[n]!;
      const hi = ARC_RADII[n + 1]!;
      const u = Math.min(1, Math.max(0, Math.log(Math.max(r, lo) / lo) / Math.log(hi / lo)));
      // docs/SPEC-wind-staff.md §2: plain to see all the way out (it fades only a little with distance)
      const a = fade * (0.8 + 0.2 * k) * smooth(10, 50, r);
      for (const [sp, R, w] of [
        [g.arcs[0], lo, 1 - u],
        [g.arcs[1], hi, u],
      ] as const) {
        const tx = arcTexture(g.deg, R);
        if (sp.texture !== tx.tex) sp.texture = tx.tex;
        sp.anchor.set(tx.ax, tx.ay);
        sp.scale.set((ARC_K * r) / R);
        sp.alpha = a * w;
        sp.visible = sp.alpha > 0.01;
      }
      // streaks: they ride with the front, thinner and fainter further out
      for (const st of g.streaks) {
        const ts = t - st.delay;
        const d = Math.min(g.reach, (g.speed * st.sp * Math.max(0, ts)) / 1000);
        st.s.visible = ts > 0 && d > 30 && d < g.reach;
        if (!st.s.visible) continue;
        const a = g.dir + st.off * g.half;
        const w = Math.sin(st.wob + d * 0.012) * 4;
        st.s.position.set(g.ox + Math.cos(a) * d - Math.sin(a) * w, g.oy + Math.sin(a) * d + Math.cos(a) * w);
        st.s.rotation = a + Math.cos(st.wob + d * 0.012) * 0.06;
        const ks = strength(d);
        st.s.scale.set((0.8 + 0.5 * ks) * boost, 0.8 + 0.3 * ks);
        // fade in as it leaves, fainter further out
        st.s.alpha = fade * (0.15 + 0.4 * ks) * smooth(30, 120, d);
      }
      // the swirl at the caster
      const sw = t / SWIRL_MS;
      g.swirl.visible = sw < 1;
      if (sw < 1) {
        g.swirl.scale.set((0.35 + 0.75 * sw) * boost);
        g.swirl.rotation = -t / 70;
        g.swirl.alpha = (1 - sw) * 0.8;
      }
    }
  }

  /**
   * docs/SPEC-wind-staff.md §2: the players pinned by the ultimate now (`feet`: where they stand, world units; `left`: ms of
   * the pin still to go): a whirlwind turns round their feet, flat on the ground, fading out its last PIN_FADE_MS.
   */
  pinned(list: readonly { pid: string; x: number; y: number; left: number }[], now: number): void {
    const live = new Set<string>();
    for (const p of list) {
      live.add(p.pid);
      let rings = this.pins.get(p.pid);
      if (!rings) {
        rings = [0, 1].map(() => {
          const r = new Sprite(swirlTexture());
          r.anchor.set(0.5);
          this.addChild(r);
          return r;
        });
        this.pins.set(p.pid, rings);
      }
      const a = Math.min(1, p.left / PIN_FADE_MS);
      rings.forEach((r, k) => {
        const size = (k === 0 ? 1.15 : 0.8) + Math.sin(now / 160 + k) * 0.05;
        r.position.set(p.x, p.y + 2);
        r.rotation = (k === 0 ? 1 : -1.4) * (now / 220);
        r.scale.set(size, size * GROUND_S);
        r.alpha = 0.9 * a;
      });
    }
    for (const [pid, rings] of this.pins) {
      if (live.has(pid)) continue;
      for (const r of rings) r.destroy();
      this.pins.delete(pid);
    }
  }

  clearAll(): void {
    for (const rings of this.pins.values()) for (const r of rings) r.destroy();
    this.pins.clear();
    for (const g of this.gusts.values()) g.root.destroy({ children: true });
    this.gusts.clear();
    this.ghostA = 0;
    if (this.ghost) this.ghost.visible = false;
  }
}
