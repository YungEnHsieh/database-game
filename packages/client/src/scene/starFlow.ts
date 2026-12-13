/**
 * docs/SPEC-star-flow.md: a flowing starry sky drawn on an outfit's fabric (the starweaver's cape and the inside of its hat). The stars
 * are made here, not painted: three seamless tiles (fine stars with a faint nebula glow; larger, sparser four-point stars; a
 * twinkling layer), each drifting at its own speed (the near layer faster: depth), cut to the part's star mask (built with the outfit,
 * scripts/build-outfit.py `STAR_FLOW`). The caller lays the result over the part, added (light), at its own opacity, bent with it.
 */

import { CanvasSource, Container, RenderTexture, Sprite, Texture, TilingSprite, type Renderer } from 'pixi.js';

/** A part's starry sky: how strongly it shows (added light, 0–1) and how it drifts (figure px per second). */
export interface StarFlow {
  opacity: number;
  vx: number;
  vy: number;
}

/** Tile size (figure px: the outfit art's own pixels). */
const TILE = 96;
/** docs/SPEC-star-flow.md §4: how large the stars are drawn (1 = as first made; the owner asked for bigger white dots). */
const STAR_SIZE = 1.6;
/** The far layer drifts this share of the near one's speed; the twinkle layer this share, and pulses over TWINKLE_MS. */
const FAR = 0.55;
const TWINKLE = 0.3;
const TWINKLE_MS = 1700;

/** A small deterministic random sequence (the same sky every time). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Draw a dot (soft) or a four-point star on a tile, and again across its edges so the tile repeats without a seam. */
function stamp(g: CanvasRenderingContext2D, x: number, y: number, draw: (g: CanvasRenderingContext2D, x: number, y: number) => void): void {
  for (const dx of [-TILE, 0, TILE]) for (const dy of [-TILE, 0, TILE]) draw(g, x + dx, y + dy);
}

function dot(r: number, color: string) {
  return (g: CanvasRenderingContext2D, x: number, y: number) => {
    const grad = g.createRadialGradient(x, y, 0, x, y, r * 2.2);
    grad.addColorStop(0, color);
    grad.addColorStop(0.45, color.replace(/[\d.]+\)$/, '0.35)'));
    grad.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
    g.fillStyle = grad;
    g.fillRect(x - r * 2.2, y - r * 2.2, r * 4.4, r * 4.4);
  };
}

function sparkle(size: number, color: string) {
  return (g: CanvasRenderingContext2D, x: number, y: number) => {
    g.fillStyle = color;
    g.beginPath();
    const w = size * 0.22;
    g.moveTo(x, y - size);
    g.lineTo(x + w, y - w);
    g.lineTo(x + size, y);
    g.lineTo(x + w, y + w);
    g.lineTo(x, y + size);
    g.lineTo(x - w, y + w);
    g.lineTo(x - size, y);
    g.lineTo(x - w, y - w);
    g.closePath();
    g.fill();
    dot(size * 0.35, color)(g, x, y);
  };
}

const STAR_COLORS = ['rgba(255,255,255,1)', 'rgba(255,240,200,1)', 'rgba(210,225,255,1)', 'rgba(235,215,255,1)'];

function makeTile(kind: 'near' | 'far' | 'twinkle'): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = TILE;
  c.height = TILE;
  const g = c.getContext('2d')!;
  const r = rng(kind === 'near' ? 7 : kind === 'far' ? 19 : 31);
  if (kind === 'near') {
    // a faint nebula glow, then many fine stars
    for (let i = 0; i < 4; i++) {
      const x = r() * TILE;
      const y = r() * TILE;
      const rad = 18 + r() * 22;
      stamp(g, x, y, (gg, xx, yy) => {
        const grad = gg.createRadialGradient(xx, yy, 0, xx, yy, rad);
        grad.addColorStop(0, `rgba(200,170,255,${0.1 + r() * 0.06})`);
        grad.addColorStop(1, 'rgba(200,170,255,0)');
        gg.fillStyle = grad;
        gg.fillRect(xx - rad, yy - rad, rad * 2, rad * 2);
      });
    }
    for (let i = 0; i < 46; i++) {
      const color = STAR_COLORS[Math.floor(r() * STAR_COLORS.length)]!.replace(',1)', `,${(0.45 + r() * 0.55).toFixed(2)})`);
      stamp(g, r() * TILE, r() * TILE, dot((0.35 + r() * 0.45) * STAR_SIZE, color));
    }
  } else if (kind === 'far') {
    for (let i = 0; i < 7; i++) {
      const color = STAR_COLORS[Math.floor(r() * STAR_COLORS.length)]!;
      stamp(g, r() * TILE, r() * TILE, sparkle((1.6 + r() * 1.6) * STAR_SIZE, color));
    }
  } else {
    for (let i = 0; i < 14; i++) {
      const color = STAR_COLORS[Math.floor(r() * STAR_COLORS.length)]!;
      stamp(g, r() * TILE, r() * TILE, r() < 0.3 ? sparkle((1.4 + r()) * STAR_SIZE, color) : dot((0.6 + r() * 0.5) * STAR_SIZE, color));
    }
  }
  return c;
}

let tiles: { near: HTMLCanvasElement; far: HTMLCanvasElement; twinkle: HTMLCanvasElement } | null = null;
const skyTiles = () => (tiles ??= { near: makeTile('near'), far: makeTile('far'), twinkle: makeTile('twinkle') });

/** The three layers back to front: which tile, its share of the drift's speed, its opacity at time `t` (ms). */
const LAYERS = [
  { tile: 'near', speed: 1, alpha: () => 1 },
  { tile: 'far', speed: FAR, alpha: () => 0.9 },
  { tile: 'twinkle', speed: TWINKLE, alpha: (t: number) => 0.15 + 0.85 * (0.5 + 0.5 * Math.sin((t / TWINKLE_MS) * Math.PI * 2)) },
] as const;

/**
 * docs/SPEC-star-flow-gpu.md: the sky put together by the GPU. Painting it on a canvas and uploading that as a texture stalled the
 * page (three uploads every 66 ms, about 21 ms together on the owner's machine). Here the tiles and the mask are uploaded once; each
 * frame the three layers (tiling sprites, shifted) and the mask's inverse (erasing what is outside it) are drawn into a render
 * texture, which the caller lays on the part's mesh. docs/SPEC-pacing-blend-figures.md §3: the page's wizards (scene/figureRenderer.ts)
 * draw theirs with their own renderer.
 */
let stage: Renderer | null = null;
/** The renderer the skies are drawn with by default (the match's stage, once it has one). */
export function setStarRenderer(r: Renderer | null): void {
  stage = r;
}

const canvasTexture = (c: HTMLCanvasElement) => new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear' }) });
let tileTextures: Record<(typeof LAYERS)[number]['tile'], Texture> | null = null;
/** Per mask: opaque where the mask is clear (drawn with the `erase` blend it leaves only what is inside the mask). */
const erasers = new WeakMap<HTMLCanvasElement, Texture>();

function eraserOf(mask: HTMLCanvasElement): Texture {
  let e = erasers.get(mask);
  if (!e) {
    const c = document.createElement('canvas');
    c.width = mask.width;
    c.height = mask.height;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(mask, 0, 0);
    erasers.set(mask, (e = canvasTexture(c)));
  }
  return e;
}

/** The renderer set by setStarRenderer (null before the match's stage has one). */
export const starRenderer = (): Renderer | null => stage;

/** The sky's three layers, back to front, as tiling sprites filling `w` × `h` (tiles uploaded once for the page). */
export function skyLayers(w: number, h: number): TilingSprite[] {
  const t = skyTiles();
  tileTextures ??= { near: canvasTexture(t.near), far: canvasTexture(t.far), twinkle: canvasTexture(t.twinkle) };
  return LAYERS.map((l) => new TilingSprite({ texture: tileTextures![l.tile], width: w, height: h }));
}

/** Shift and light the layers of skyLayers for time `t` (ms): each layer drifts at its share of the flow's speed, the twinkle layer pulses. */
export function placeSky(layers: readonly TilingSprite[], t: number, f: StarFlow): void {
  const s = t / 1000;
  LAYERS.forEach((l, i) => {
    const sp = layers[i]!;
    sp.tilePosition.set((((f.vx * l.speed * s) % TILE) + TILE) % TILE, (((f.vy * l.speed * s) % TILE) + TILE) % TILE);
    sp.alpha = l.alpha(t);
  });
}

/** One part's flowing sky as a texture (the mask's size). */
export class StarSky {
  readonly texture: RenderTexture;
  private readonly root = new Container();
  private readonly layers: TilingSprite[];
  private t = NaN;

  constructor(mask: HTMLCanvasElement) {
    this.texture = RenderTexture.create({ width: mask.width, height: mask.height, resolution: 1, scaleMode: 'linear', autoGenerateMipmaps: true });
    this.layers = skyLayers(mask.width, mask.height);
    const eraser = new Sprite(eraserOf(mask));
    eraser.blendMode = 'erase';
    this.root.addChild(...this.layers, eraser);
  }

  /**
   * Draw the sky for time `t` (ms); once per `t`. docs/SPEC-pacing-blend-figures.md §3: with `renderer`, the one that draws the wizard
   * it is on (a render texture is only usable by the renderer that drew it); by default the match's stage.
   */
  update(t: number, f: StarFlow, renderer: Renderer | null = stage): void {
    if (!renderer || t === this.t) return;
    this.t = t;
    placeSky(this.layers, t, f);
    renderer.render({ container: this.root, target: this.texture, clear: true, clearColor: [0, 0, 0, 0] });
    this.texture.source.updateMipmaps();
  }

  destroy(): void {
    this.root.destroy({ children: true });
    this.texture.destroy(true);
  }
}
