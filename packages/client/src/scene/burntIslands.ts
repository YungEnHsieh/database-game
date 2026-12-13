import { Texture } from 'pixi.js';
import { art } from '../assets/load.js';

type Rgb = readonly [number, number, number];
/** Colour stops by luminance (ascending); colours between stops are interpolated so the painted art stays smooth. */
type Ramp = readonly (readonly [number, Rgb])[];

function ramp(stops: Ramp, lum: number): [number, number, number] {
  const first = stops[0]!;
  if (lum <= first[0]) return [first[1][0], first[1][1], first[1][2]];
  for (let i = 1; i < stops.length; i++) {
    const [l1, c1] = stops[i]!;
    if (lum <= l1) {
      const [l0, c0] = stops[i - 1]!;
      const t = (lum - l0) / (l1 - l0);
      return [c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t];
    }
  }
  const last = stops[stops.length - 1]![1];
  return [last[0], last[1], last[2]];
}

/** Burning: charred umber in the shade, scorched tan-brown, dull sand where the grass was lit. */
const BURNT: Ramp = [
  [60, [70, 46, 40]],
  [100, [100, 62, 50]],
  [140, [150, 104, 72]],
  [175, [190, 150, 98]],
  [215, [222, 190, 130]],
];

/** v2.23.6 frozen grass: pale ice blue by brightness (the owner's palette: #568DCC deep → #83D8EB → #BCEEF5 → #E3F8FC). */
const FROST_GRASS: Ramp = [
  [40, [86, 141, 204]],
  [80, [98, 185, 228]],
  [110, [131, 216, 235]],
  [140, [188, 238, 245]],
  [175, [227, 248, 252]],
];
/** v2.23.6 how far rock, sand and cliff move towards a cooler cast (0 = untouched). */
const COOL = 0.55;

/** Copy of island variant `v`'s frame on a canvas (same size), ready for pixel work. */
function frameCanvas(v: number): { c: HTMLCanvasElement; g: CanvasRenderingContext2D; data: ImageData } {
  const src = art().stills[`island_${v}` as 'island_0'];
  const { x, y, width, height } = src.frame;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d')!;
  g.drawImage(src.source.resource as CanvasImageSource, x, y, width, height, 0, 0, width, height);
  return { c, g, data: g.getImageData(0, 0, width, height) };
}

function toTexture(c: HTMLCanvasElement): Texture {
  const t = Texture.from(c);
  t.source.scaleMode = 'linear'; // painted art, like the island sheet itself
  return t;
}

/** The island art with every green (grass, bushes) recoloured to burning colours: embers, orange, deep red. */
const cache = new Map<number, Texture>();

/** Island variant `v` as it looks while burning (same size and frame as the normal one). */
export function burntIsland(v: number): Texture {
  const hit = cache.get(v);
  if (hit) return hit;
  const { c, g, data } = frameCanvas(v);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i]!;
    const gr = px[i + 1]!;
    const b = px[i + 2]!;
    if (px[i + 3]! === 0 || !(gr > r + 25 && gr > b + 25)) continue;
    const [nr, ng, nb] = ramp(BURNT, r * 0.3 + gr * 0.59 + b * 0.11);
    px[i] = nr;
    px[i + 1] = ng;
    px[i + 2] = nb;
  }
  g.putImageData(data, 0, 0);
  const t = toTexture(c);
  cache.set(v, t);
  return t;
}

const frozenCache = new Map<number, Texture>();

/**
 * Island variant `v` frozen over. v2.23.6: only the greens (grass, bushes, leaves) go through the pale ice ramp
 * (FROST_GRASS); sand, rock and cliff keep their own colours and light and dark, only cooled a little (COOL);
 * white foam and glints stay. The island never turns one flat blue.
 */
export function frozenIsland(v: number): Texture {
  const hit = frozenCache.get(v);
  if (hit) return hit;
  const { c, g, data } = frameCanvas(v);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i]!;
    const gr = px[i + 1]!;
    const b = px[i + 2]!;
    if (px[i + 3]! === 0 || (gr > 225 && b > 240)) continue; // transparent, or white foam / glints
    // Plants: the yellow-green grass (green a little over red, well over blue) and the teal bushes and trees.
    if ((gr >= r + 4 && gr > b + 30) || (gr > r + 25 && gr > b - 10)) {
      const [nr, ng, nb] = ramp(FROST_GRASS, r * 0.3 + gr * 0.59 + b * 0.11);
      px[i] = nr;
      px[i + 1] = ng;
      px[i + 2] = nb;
    } else {
      // Rock, sand, cliff: a cool cast over the same light and dark.
      px[i] = r + (r * 0.84 - r) * COOL;
      px[i + 1] = gr + (gr * 0.95 - gr) * COOL;
      px[i + 2] = b + (Math.min(255, b * 1.14 + 14) - b) * COOL;
    }
  }
  g.putImageData(data, 0, 0);
  const t = toTexture(c);
  frozenCache.set(v, t);
  return t;
}
