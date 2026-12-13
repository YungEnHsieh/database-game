/**
 * v2.38.2 the vine staff's textures (docs/SPEC-v2.39.1.md): the painted pictures (ChatGPT) cut by scripts/build-vine.py
 * into `sprites/vine.webp` (assets/vineSheet.ts, loaded with the other effect sheets by load.ts), plus a few glows drawn
 * here (additive light the painted pictures leave out on purpose).
 *
 * Every frame carries its own anchor (`defaultAnchor`): the seed's centre, a stage's / buried seed's base on the ground,
 * a leaf's stem end, a thorn's base, the middle of the wrap's ellipse, the top of the roots, the middle of the circle.
 *
 * When the sheet cannot be loaded, `drawVineFallback` paints simple shapes into the same frame rects (load.ts swaps
 * that canvas in instead), so every effect still shows.
 */
import { Texture, type TextureSource } from 'pixi.js';
import { glowTexture } from '../scene/fxKit.js';
import { art } from './load.js';
import { VINE_CIRCLE, VINE_FRAMES, VINE_REF, VINE_WRAP_RX, type VineLoop } from './vineSheet.js';

/** The vine staff's palette. */
export const VINE_COLORS = {
  /** The stem: dark, its lit side, the leaves. */
  stem: 0x2f6b2a,
  lit: 0x5f9e45,
  leaf: 0x7cc24e,
  thorn: 0xe2d2a6,
  /** The magic light and glow (additive). */
  glow: 0xb6f27a,
  light: 0xe6ffc4,
  /** Dirt thrown up by a landing seed / a cracking ground. */
  dirt: 0x7a5a3a,
  crack: 0x3b2a1a,
} as const;

/** The ring of light in `circleGlow` peaks this far from its centre (texture px). */
const GLOW_RING_R = 0.84 * 128;

export interface VineTextures {
  /** The magic seed (flying, and falling to the ground), anchored on its centre. */
  seed: Texture;
  /** The seed's top part, standing on the ground at the anchor (a seed half buried). */
  seedBuried: Texture;
  /** The 4 growth stages, small → tall, standing on the anchor; drawn at one scale (`stageRef` px = the tallest). */
  stages: Texture[];
  stageRef: number;
  /** Thorn sheet rows 1–2: the thorny coil round an empty middle, the half behind the wizard and the half in front. */
  wrapBack: Texture[];
  wrapFront: Texture[];
  /** The wrap ellipse's half-width (texture px). */
  wrapRx: number;
  /** Thorn sheet row 3: single thorns pointing up, small → large, anchored on the middle of the base. */
  thorns: Texture[];
  /** Leaves, the stem's end at the anchor (as particles they turn about their centre). */
  leaves: Texture[];
  /** Generated: pollen motes in the vine's green (seed trails). */
  pollen: Texture[];
  /** Generated: white light motes, tinted per side by whoever spawns them (additive). */
  motes: Texture[];
  /** Generated: a soft brown clod (dirt thrown up, normal blending). */
  dirt: Texture;
  /** Sheet B row 2: roots digging down from the anchor (the feet). */
  roots: Texture[];
  rootsRef: number;
  /** Sheet B row 3: a vine tuft withering and burning away, standing on the anchor. */
  wither: Texture[];
  witherRef: number;
  /** The root circle (single picture), anchored on the middle of its empty centre. */
  circle: Texture;
  /** Half-width of the circle's empty middle (texture px). */
  circleRx: number;
  /** The circle's painted flatness (ry / rx; 1 = round). */
  circleS: number;
  /** Generated: a round white ring of light for the circle (additive, tinted per side); its ring is `circleGlowR` texture px out. */
  circleGlow: Texture;
  circleGlowR: number;
  /** Generated: a soft white glow (additive, tinted per side). */
  glow: Texture;
}

const WHITE = 0xffffff;
const rgba = (hex: number, a: number): string => `rgba(${(hex >> 16) & 255},${(hex >> 8) & 255},${hex & 255},${a})`;
const css = (hex: number): string => `#${hex.toString(16).padStart(6, '0')}`;

/** A white ring of light (additive), round: whoever draws it squashes it onto the ground and tints it. */
function circleGlowTex(): Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, rgba(WHITE, 0.18));
  grad.addColorStop(0.5, rgba(WHITE, 0.05));
  grad.addColorStop(0.7, rgba(WHITE, 0.25));
  grad.addColorStop(0.84, rgba(WHITE, 0.95));
  grad.addColorStop(0.93, rgba(WHITE, 0.4));
  grad.addColorStop(1, rgba(WHITE, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  return Texture.from(c);
}

let tex: VineTextures | null = null;

/** The vine textures (call after `loadArt()`; the painted frames show once the sheet has loaded behind the lobby). */
export function vineArt(): VineTextures {
  if (tex) return tex;
  const v = art().vine;
  tex = {
    seed: v.seed[0]!,
    seedBuried: v.seed_buried[0]!,
    stages: v.stage,
    stageRef: Math.max(...VINE_FRAMES.stage.map((f) => f.h)),
    wrapBack: v.wrap_back,
    wrapFront: v.wrap_front,
    wrapRx: VINE_WRAP_RX,
    thorns: v.thorn,
    leaves: v.leaf,
    pollen: [0, 1, 2].map((k) =>
      glowTexture(16 + k * 4, [
        [0, 0xffffff, 1],
        [0.3, VINE_COLORS.light, 0.9],
        [0.7, VINE_COLORS.glow, 0.3],
      ]),
    ),
    motes: [0, 1, 2].map((k) =>
      glowTexture(16 + k * 4, [
        [0, WHITE, 1],
        [0.3, WHITE, 0.85],
        [0.7, WHITE, 0.25],
      ]),
    ),
    dirt: glowTexture(16, [
      [0, VINE_COLORS.dirt, 1],
      [0.55, VINE_COLORS.dirt, 0.95],
      [0.8, VINE_COLORS.crack, 0.4],
    ]),
    roots: v.roots,
    rootsRef: VINE_REF.roots,
    wither: v.wither,
    witherRef: VINE_REF.wither,
    circle: v.circle[0]!,
    circleRx: VINE_CIRCLE.holeRx,
    circleS: VINE_CIRCLE.s,
    circleGlow: circleGlowTex(),
    circleGlowR: GLOW_RING_R,
    glow: glowTexture(128, [
      [0, WHITE, 0.9],
      [0.35, WHITE, 0.45],
      [0.75, WHITE, 0.12],
    ]),
  };
  return tex;
}

// ---------------------------------------------------------------- the foe's colours

let foeTex: VineTextures | null = null;
/** Each painted texture and its foe-coloured twin (same frame and anchor, on the recoloured sheet). */
const foePairs: [Texture, Texture][] = [];
/** The sheet the foe sheet was last recoloured from (the placeholder, then the painted sheet or its stand-in). */
let foeFrom: TextureSource | null = null;

function twin(t: Texture): Texture {
  const f = new Texture({ source: t.source, frame: t.frame.clone(), defaultAnchor: t.defaultAnchor ? { x: t.defaultAnchor.x, y: t.defaultAnchor.y } : undefined });
  foePairs.push([t, f]);
  return f;
}

/** The sheet `src` recoloured by a 5×4 colour matrix (ColorMatrixFilter's layout, straight alpha, offsets in 0–1). */
function recolour(src: TextureSource, m: readonly number[]): TextureSource | null {
  const res = src.resource as CanvasImageSource | null;
  if (!res) return null;
  const c = document.createElement('canvas');
  c.width = src.pixelWidth;
  c.height = src.pixelHeight;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(res, 0, 0);
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3]!;
    if (!a) continue;
    const r = d[i]!;
    const gr = d[i + 1]!;
    const b = d[i + 2]!;
    d[i] = m[0]! * r + m[1]! * gr + m[2]! * b + m[3]! * a + m[4]! * 255;
    d[i + 1] = m[5]! * r + m[6]! * gr + m[7]! * b + m[8]! * a + m[9]! * 255;
    d[i + 2] = m[10]! * r + m[11]! * gr + m[12]! * b + m[13]! * a + m[14]! * 255;
  }
  g.putImageData(img, 0, 0);
  const out = Texture.from(c).source;
  out.scaleMode = src.scaleMode;
  return out;
}

/**
 * v2.39.1: the foe's vine textures — the painted ones recoloured once by colour matrix `m` (vineFx.ts VINE_FX.foe) into
 * a second sheet, instead of a filter on every foe vine, coil and circle (each filter is an extra render pass a frame,
 * which made many vines slow). Until the painted sheet is in, they show the placeholder like the others; call every frame
 * (cheap): it recolours again whenever the sheet's source changed (it loaded, or fell back on the stand-in).
 */
export function foeVineArt(m: readonly number[]): VineTextures {
  const t = vineArt();
  foeTex ??= {
    ...t,
    seedBuried: twin(t.seedBuried),
    stages: t.stages.map(twin),
    wrapBack: t.wrapBack.map(twin),
    wrapFront: t.wrapFront.map(twin),
    thorns: t.thorns.map(twin),
    roots: t.roots.map(twin),
    circle: twin(t.circle),
  };
  const src = t.stages[0]!.source;
  if (src !== foeFrom && src.resource) {
    foeFrom = src;
    const out = recolour(src, m);
    if (out)
      for (const [, f] of foePairs) {
        f.source = out;
        f.update();
      }
  }
  return foeTex;
}

type Rect = { x: number; y: number; w: number; h: number; ax: number; ay: number };

/**
 * The stand-in sheet when `vine.webp` cannot be loaded: simple shapes in the vine's palette painted into each frame's
 * rect (same size and anchor), so the frames cut from the placeholder show something.
 */
export function drawVineFallback(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d')!;
  const C = VINE_COLORS;
  const each = (name: VineLoop, draw: (r: Rect, k: number, n: number) => void) => {
    const frames = VINE_FRAMES[name] as readonly Rect[];
    frames.forEach((r, k) => {
      g.save();
      g.beginPath();
      g.rect(r.x, r.y, r.w, r.h);
      g.clip();
      draw(r, k, frames.length);
      g.restore();
    });
  };
  const stem = (pts: [number, number][], w: number, color: number = C.stem) => {
    g.strokeStyle = css(color);
    g.lineWidth = w;
    g.lineCap = 'round';
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  };
  const tri = (x: number, y: number, a: number, len: number, w: number) => {
    g.fillStyle = css(C.thorn);
    g.beginPath();
    g.moveTo(x + Math.cos(a + Math.PI / 2) * w, y + Math.sin(a + Math.PI / 2) * w);
    g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.lineTo(x - Math.cos(a + Math.PI / 2) * w, y - Math.sin(a + Math.PI / 2) * w);
    g.fill();
  };
  const leaf = (x: number, y: number, len: number, a: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.fillStyle = css(C.leaf);
    g.beginPath();
    g.ellipse(len / 2, 0, len / 2, len / 5, 0, 0, Math.PI * 2);
    g.fill();
    stem([[0, 0], [len * 0.9, 0]], Math.max(1, len / 18), C.lit);
    g.restore();
  };
  const seed = (cx: number, cy: number, rx: number, ry: number) => {
    g.fillStyle = '#8a6a45';
    g.beginPath();
    g.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
    stem([[cx - rx * 0.3, cy], [cx, cy - ry * 0.4], [cx + rx * 0.3, cy]], Math.max(2, rx / 6), C.glow);
  };
  each('seed', (r) => seed(r.x + r.w / 2, r.y + r.h / 2, r.w * 0.42, r.h * 0.45));
  each('seed_buried', (r) => seed(r.x + r.w / 2, r.y + r.h * 0.85, r.w * 0.42, r.h * 0.75));
  each('stage', (r, k) => {
    const bx = r.x + r.w * r.ax;
    const by = r.y + r.h * r.ay;
    const h = r.h * 0.95;
    const w = Math.max(3, r.w * 0.09);
    for (const s of k ? [-1, 1, 0] : [0]) {
      const pts: [number, number][] = [];
      for (let t = 0; t <= 1.001; t += 0.1) pts.push([bx + s * r.w * 0.18 * t + Math.sin(t * 5 + s) * r.w * 0.08, by - h * t * (s ? 0.7 : 1)]);
      stem(pts, w * (s ? 0.7 : 1));
      for (let t = 0.3; t < 0.95; t += 0.22) {
        const [x, y] = pts[Math.round(t * 10)]!;
        tri(x, y, -Math.PI / 2 + (t * 10 % 2 ? 1 : -1) * 1.1, w * 1.4, w * 0.4);
        if (k) leaf(x, y, r.w * 0.22, (t * 10 % 2 ? -0.5 : Math.PI + 0.5));
      }
    }
    g.fillStyle = css(C.dirt);
    g.beginPath();
    g.ellipse(bx, by - 3, r.w * 0.3, 4, 0, 0, Math.PI * 2);
    g.fill();
  });
  // The coil: the back and front halves of a thorny ellipse round the anchor, thicker frame by frame (it grows).
  for (const half of ['wrap_back', 'wrap_front'] as const) {
    each(half, (r, k, n) => {
      const cx = r.x + r.w * r.ax;
      const cy = r.y + r.h * r.ay;
      const rx = r.w * 0.42;
      const ry = rx * 0.38;
      const back = half === 'wrap_back';
      g.strokeStyle = css(C.stem);
      g.lineWidth = 4 + (k / n) * 8;
      for (let ring = 0; ring < 1 + Math.floor((k / n) * 3); ring++) {
        g.beginPath();
        g.ellipse(cx, cy - ring * r.h * 0.12, rx, ry, 0, back ? Math.PI : 0, back ? Math.PI * 2 : Math.PI);
        g.stroke();
      }
      for (let t = 0; t < 6; t++) {
        const a = (back ? Math.PI : 0) + ((t + 0.5) / 6) * Math.PI;
        tri(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, -Math.PI / 2 + Math.cos(a) * 0.8, 10, 3);
      }
    });
  }
  each('thorn', (r) => tri(r.x + r.w * r.ax, r.y + r.h * r.ay, -Math.PI / 2, r.h * 0.95, r.w * 0.3));
  each('leaf', (r) => leaf(r.x + r.w * r.ax, r.y + r.h * r.ay, r.w * 0.95, Math.atan2(r.h * (0.5 - r.ay), r.w)));
  each('roots', (r, k, n) => {
    const x0 = r.x + r.w * r.ax;
    const y0 = r.y + r.h * r.ay;
    const len = r.h * ((k + 1) / n);
    for (const s of [-1, -0.4, 0.4, 1]) stem([[x0, y0], [x0 + s * r.w * 0.15, y0 + len * 0.5], [x0 + s * r.w * 0.35, y0 + len]], Math.max(2, r.w * 0.03), 0x8a6a45);
  });
  each('wither', (r, k, n) => {
    const bx = r.x + r.w * r.ax;
    const by = r.y + r.h * r.ay;
    const h = r.h * 0.9 * (1 - k / n);
    stem([[bx, by], [bx + r.w * 0.1, by - h * 0.5], [bx - r.w * 0.05, by - h]], Math.max(3, r.w * 0.08), k > 1 ? 0x4a3a2a : 0x8a7a45);
  });
  each('circle', (r) => {
    const cx = r.x + r.w * r.ax;
    const cy = r.y + r.h * r.ay;
    g.strokeStyle = css(C.stem);
    g.lineWidth = r.h * 0.12;
    g.beginPath();
    g.ellipse(cx, cy, r.w * 0.42, r.h * 0.38, 0, 0, Math.PI * 2);
    g.stroke();
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      leaf(cx + Math.cos(a) * r.w * 0.42, cy + Math.sin(a) * r.h * 0.38, r.h * 0.18, a + 0.6);
    }
  });
  return c;
}
