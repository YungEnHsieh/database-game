/**
 * v2.36.2 the thunder staff's textures. Stand-ins drawn with Canvas gradients (scene/fxKit.ts) are handed out at once;
 * the painted files are tried behind them and swapped in when they decode. A file that is missing or fails to load keeps
 * its stand-in, so both effects always play in full.
 *
 * Files (in `public/assets/sprites/`):
 * - lightning_burst.png — light burst on black, additive;
 * - lightning_spark.png — hit spark on black, additive;
 * - lightning_circle.png — the strike's magic circle on black, additive;
 * - storm_clouds.png — four storm clouds in a 2 × 2 grid on transparent, normal blending.
 */
import { Rectangle, Texture } from 'pixi.js';
import { circleTexture, cloudTexture, flareTexture, glowTexture, loadTexture } from '../scene/fxKit.js';
import { spriteUrl } from './load.js';

export const THUNDER_FILES = {
  burst: 'lightning_burst.png',
  spark: 'lightning_spark.png',
  circle: 'lightning_circle.png',
  clouds: 'storm_clouds.png',
} as const;

export interface ThunderTextures {
  /** Light burst (additive). */
  burst: Texture;
  /** Hit spark (additive). */
  spark: Texture;
  /** Strike circle (additive). */
  circle: Texture;
  /** Four storm clouds (normal blending). */
  clouds: Texture[];
  /** Always generated: a soft round glow (spark particles, cloud flashes, the staff tip). */
  glow: Texture;
  /** Always generated: a streak (fast sparks). */
  streak: Texture;
  /** v2.38 always generated (no file): the thunder eye, a squashed elliptic glow (#FFB300 → #FFE66D → #FFFDE7), additive. */
  eye: Texture;
  /** v2.38 always generated: a crumb of stone / dust rising off the ground (normal blending). */
  dust: Texture;
  /** v2.38 always generated: white with a clear middle (transparent up to 55 % of the radius), tinted to the dark veil's
   * colour, so the target stays lit inside a hole cut in the veil. */
  hole: Texture;
}

const CORE = 0xfffde7;
const MAIN = 0xffe66d;
const GLOW = 0xffb300;

let tex: ThunderTextures | null = null;

/** The thunder textures (stand-ins until the painted ones decode). The first call starts loading the files. */
export function thunderArt(): ThunderTextures {
  if (tex) return tex;
  tex = {
    burst: flareTexture(256, 12, CORE, MAIN),
    spark: flareTexture(96, 8, CORE, MAIN),
    circle: circleTexture(256, CORE, MAIN),
    clouds: [0, 1, 2, 3].map((k) => cloudTexture(256, 128, k + 1, 0x262a3a, 0x4a4f66)),
    glow: glowTexture(64, [
      [0, CORE, 1],
      [0.25, MAIN, 0.8],
      [0.6, GLOW, 0.25],
    ]),
    streak: glowTexture(32, [
      [0, CORE, 1],
      [0.4, MAIN, 0.6],
    ]),
    eye: eyeTexture(),
    dust: glowTexture(16, [
      [0, 0x8a7a66, 1],
      [0.55, 0x5e5246, 0.9],
    ]),
    hole: holeTexture(),
  };
  void loadPainted(tex);
  return tex;
}

async function loadPainted(t: ThunderTextures): Promise<void> {
  const [burst, spark, circle, clouds] = await Promise.all(Object.values(THUNDER_FILES).map((f) => loadTexture(spriteUrl(f))));
  if (burst) t.burst = burst;
  if (spark) t.spark = spark;
  if (circle) t.circle = circle;
  if (clouds) {
    const w = Math.floor(clouds.width / 2);
    const h = Math.floor(clouds.height / 2);
    t.clouds = [0, 1, 2, 3].map((k) => new Texture({ source: clouds.source, frame: new Rectangle((k % 2) * w, Math.floor(k / 2) * h, w, h) }));
  }
}

/** The thunder eye: an elliptic glow, gold outside, lightning yellow, a near-white core (drawn round, squashed by the canvas). */
function eyeTexture(): Texture {
  const w = 256;
  const h = 96;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.translate(w / 2, h / 2);
  g.scale(1, h / w);
  const r = w / 2;
  const grad = g.createRadialGradient(0, 0, 0, 0, 0, r);
  grad.addColorStop(0, 'rgba(255,253,231,1)');
  grad.addColorStop(0.18, 'rgba(255,253,231,0.95)');
  grad.addColorStop(0.42, 'rgba(255,230,109,0.85)');
  grad.addColorStop(0.75, 'rgba(255,179,0,0.35)');
  grad.addColorStop(1, 'rgba(255,179,0,0)');
  g.fillStyle = grad;
  g.fillRect(-r, -r, w, w);
  return Texture.from(c);
}

/** White ring, clear in the middle: alpha 0 up to 55 % of the radius, 1 at the edge (tinted to the veil colour). */
function holeTexture(): Texture {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0)');
  grad.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
  return Texture.from(c);
}
