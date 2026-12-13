import { CORE_RES } from './starCore.js';

/**
 * docs/SPEC-amethyst-staff.md: a staff skin's floating orb whose inner facets slowly turn — drawn every frame on a small canvas from the
 * painted orb (the starry staff's gem is a solid bipyramid instead, starCore.ts). The orb itself stays as painted: its outline, rim and
 * light. The painting is split once into its light (a soft blur of it) and its facets (the painting minus that blur); each frame the
 * facets are turned about the orb's middle and laid back onto the still light, fading to the painting as it is towards the rim, so
 * only the violet facet layer inside turns. The canvas is RES × the orb's size (texture px), the orb in its middle. Same signature as
 * `paintCore`.
 */

/** How fast the facets turn against the core's beat (corePose spin: a turn per CORE_SPIN_MS 3.6 s → about 8 s a turn), clockwise. */
const TURN = 0.45;
/** docs/SPEC-star-flow-gpu.md: the orb is drawn as cached pictures, not every frame — a whole turn of the facets (ORB_PERIOD of the
 *  core's `spin`) is cut into ORB_FRAMES pictures (wizardRig.ts gemTexture), each painted and uploaded once. */
export const ORB_FRAMES = 72;
export const ORB_PERIOD = (Math.PI * 2) / TURN;
/** The blur that is the orb's light (its spread, a share of the canvas width). */
const LIGHT_BLUR = 0.09;
/** The turning facets reach this far out (share of the radius), fading to the still painting over RIM_FADE. */
const INNER = 0.93;
const RIM_FADE = 0.12;

interface Orb {
  w: number;
  h: number;
  /** The painting at canvas size (RGBA), its light (RGB) and its facets (RGB, signed). */
  px: Uint8ClampedArray;
  light: Float32Array;
  facets: Float32Array;
  /** How much of the turned facets each pixel takes (0 outside INNER, 1 well inside). */
  inner: Float32Array;
  img: ImageData;
}

const orbs = new WeakMap<object, Orb>();

/** Three box blurs of radius `r` in each direction (≈ a gaussian), in place, on `n` interleaved channels. */
function blur(data: Float32Array, w: number, h: number, n: number, r: number): void {
  const tmp = new Float32Array(data.length);
  const pass = (src: Float32Array, dst: Float32Array, len: number, lines: number, stride: number, step: number) => {
    const k = 1 / (2 * r + 1);
    for (let l = 0; l < lines; l++) {
      for (let c = 0; c < n; c++) {
        const at = (i: number) => src[l * stride + Math.min(len - 1, Math.max(0, i)) * step + c]!;
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += at(i);
        for (let i = 0; i < len; i++) {
          dst[l * stride + i * step + c] = sum * k;
          sum += at(i + r + 1) - at(i - r);
        }
      }
    }
  };
  for (let p = 0; p < 3; p++) {
    pass(data, tmp, w, h, w * n, n);
    pass(tmp, data, h, w, n, w * n);
  }
}

function prepare(gem: HTMLCanvasElement | HTMLImageElement, w: number, h: number): Orb {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(gem, 0, 0, w, h);
  const img = g.getImageData(0, 0, w, h);
  const px = new Uint8ClampedArray(img.data);
  const n = w * h;
  // the light: a blur of the painting, premultiplied so the transparent outside does not darken the rim
  const pm = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const a = px[i * 4 + 3]! / 255;
    pm[i * 4] = px[i * 4]! * a;
    pm[i * 4 + 1] = px[i * 4 + 1]! * a;
    pm[i * 4 + 2] = px[i * 4 + 2]! * a;
    pm[i * 4 + 3] = a;
  }
  const sigma = w * LIGHT_BLUR;
  blur(pm, w, h, 4, Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2)));
  const light = new Float32Array(n * 3);
  const facets = new Float32Array(n * 3);
  const inner = new Float32Array(n);
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) / 2;
  for (let i = 0; i < n; i++) {
    const a = Math.max(pm[i * 4 + 3]!, 1e-3);
    for (let k = 0; k < 3; k++) {
      light[i * 3 + k] = pm[i * 4 + k]! / a;
      facets[i * 3 + k] = px[i * 4 + k]! - light[i * 3 + k]!;
    }
    const x = (i % w) + 0.5 - cx;
    const y = Math.floor(i / w) + 0.5 - cy;
    inner[i] = Math.min(1, Math.max(0, (INNER - Math.hypot(x, y) / r) / RIM_FADE));
  }
  return { w, h, px, light, facets, inner, img };
}

/** The orb with its facets turned for `spin` (corePose's spin), drawn on `out` (resized to RES × the orb). */
export function paintOrb(gem: HTMLCanvasElement | HTMLImageElement, spin: number, out: HTMLCanvasElement): void {
  const w = gem.width * CORE_RES;
  const h = gem.height * CORE_RES;
  if (out.width !== w || out.height !== h) {
    out.width = w;
    out.height = h;
  }
  let o = orbs.get(gem);
  if (!o || o.w !== w || o.h !== h) {
    o = prepare(gem, w, h);
    orbs.set(gem, o);
  }
  const { px, light, facets, inner, img } = o;
  const d = img.data;
  const cx = w / 2;
  const cy = h / 2;
  const a = spin * TURN;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const q = i * 4;
      d[q + 3] = px[q + 3]!;
      const t = inner[i]!;
      if (t <= 0 || px[q + 3]! === 0) {
        d[q] = px[q]!;
        d[q + 1] = px[q + 1]!;
        d[q + 2] = px[q + 2]!;
        continue;
      }
      // where this pixel's facets come from, turned back about the middle (bilinear)
      const u = x + 0.5 - cx;
      const v = y + 0.5 - cy;
      const sx = Math.min(w - 1.001, Math.max(0, u * cos + v * sin + cx - 0.5));
      const sy = Math.min(h - 1.001, Math.max(0, -u * sin + v * cos + cy - 0.5));
      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      const j00 = (y0 * w + x0) * 3;
      const j10 = j00 + 3;
      const j01 = j00 + w * 3;
      const j11 = j01 + 3;
      for (let k = 0; k < 3; k++) {
        const top = facets[j00 + k]! + (facets[j10 + k]! - facets[j00 + k]!) * fx;
        const bot = facets[j01 + k]! + (facets[j11 + k]! - facets[j01 + k]!) * fx;
        const turned = top + (bot - top) * fy;
        d[q + k] = light[i * 3 + k]! + turned * t + facets[i * 3 + k]! * (1 - t);
      }
    }
  }
  out.getContext('2d')!.putImageData(img, 0, 0);
}
