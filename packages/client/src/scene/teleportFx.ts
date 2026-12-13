import { Container, Sprite, type Renderer } from 'pixi.js';
import { loadSkinFx } from '../assets/load.js';
import { Constellation, type SkyFrame } from './constellation.js';
import { teleportArtOf, type TeleportArt } from './fxSkins.js';
import { FrameLoop } from './frameLoop.js';
import { GROUND_S } from './feetRing.js';

/**
 * v2.28.3 teleport effect (sprites/teleport.webp, the owner's purple sheet): a ground ring under the feet, a swirl
 * behind the wizard, a swirl in front round the waist and feet, and a few dots / stars. Two layers so the wizard
 * sits between them: `back` (ring, back swirl) goes under the figure, `front` (front swirl, pieces) over it.
 * All painted frames, played by hand (no particles spawned). Sizes are body units, the anchor is the feet.
 *
 * Each picture's frames run forming (0–1) → full (2) → fading (3–4). `set()` takes, per picture, a position 0–4 and an
 * opacity. docs/SPEC-pacing-blend-figures.md §2: a fraction shows the moment between two frames (FrameLoop.blend), and 0–4
 * spans whatever frames the art has (5 today; more painted frames play finer with the same timeline).
 */

/** Width (body units) of the ground ring's canvas (the widths and places of the swirls are each art's, scene/fxSkins.ts). */
const RING_W = 74;
/** Pieces: how many, and their spots round the body (body units, relative to the feet). */
const PIECE_SPOTS: readonly [number, number][] = [
  [-26, -32],
  [27, -42],
  [-18, -56],
  [23, -14],
];
const PIECE_SIZE = 8;
/**
 * v2.38.1: the painted ring's ellipse is about 0.26 as tall as wide (measured on the full frame); stretched upright to
 * the island plane's GROUND_S like every other ring on the ground (the glints above it stretch with it).
 */
const RING_PAINTED_S = 0.26;
/** The swirls are shown at this share of their opacity (a see-through veil round the wizard). */
const SWIRL_A = 0.6;

export interface FxFrame {
  /** Ring: frame position (0–4) and opacity. */
  ring: number;
  ringA: number;
  /** Both swirls: frame position and opacity. */
  swirl: number;
  swirlA: number;
  /** Pieces: spread (0 = at the body's middle, 1 = at their spots) and opacity. */
  spread: number;
  piecesA: number;
  /** docs/SPEC-teleport-starweaver.md: the front loop's own frame position and opacity (art with `sweep`; else it follows the swirl). */
  sweep?: number;
  sweepA?: number;
  /** docs/SPEC-teleport-starweaver.md: the constellation (art with one). */
  sky?: Omit<SkyFrame, 'ring' | 'ringA'>;
}

export class TeleportFx {
  readonly back = new Container();
  readonly front = new Container();
  private ring: FrameLoop | null = null;
  private backSwirl!: FrameLoop;
  private frontSwirl!: FrameLoop;
  private pieces: Sprite[] = [];
  private sky: Constellation | null = null;
  /** docs/SPEC-fx-slots.md: the art drawn (the worn teleport effect's). */
  private look: TeleportArt | null = null;

  /** docs/SPEC-shop-fx-preview.md §1: `renderer` draws the blended frames (the page's figures give theirs; by default the match's stage). */
  constructor(
    look: TeleportArt = teleportArtOf(null),
    private readonly renderer: Renderer | null = null,
  ) {
    this.dress(look);
    this.hide();
  }

  /** docs/SPEC-fx-slots.md: draw with `look` (a teleport effect's art); the same art again changes nothing. */
  dress(look: TeleportArt): void {
    if (look === this.look) return;
    this.look = look;
    if (look.sheet) void loadSkinFx(look.sheet);
    this.back.removeChildren().forEach((c) => c.destroy());
    this.front.removeChildren().forEach((c) => c.destroy());
    const t = look.frames();
    this.ring = null;
    if (t.ring && look.ref.ring) {
      this.ring = new FrameLoop(t.ring, look.ref.ring, RING_W, this.renderer);
      this.ring.scale.y *= GROUND_S / RING_PAINTED_S;
      this.back.addChild(this.ring);
    }
    this.backSwirl = new FrameLoop(t.back, look.ref.back, look.backW, this.renderer);
    this.backSwirl.y = look.backY;
    this.frontSwirl = new FrameLoop(t.front, look.ref.front, look.frontW, this.renderer);
    this.frontSwirl.y = look.frontY;
    this.back.addChild(this.backSwirl);
    // docs/SPEC-teleport-starweaver.md: the star chart ring under the swirl, the constellation round the wizard
    this.sky = look.constellation ? new Constellation(this.back, this.front, look.constellation()) : null;
    if (this.sky) this.back.setChildIndex(this.backSwirl, this.back.children.length - 1);
    this.front.addChild(this.frontSwirl);
    // Two dots and two stars (the sheet's loose pieces), small.
    this.pieces = look.pieces().map((tex) => {
      const s = new Sprite(tex);
      s.anchor.set(0.5);
      s.scale.set(PIECE_SIZE / Math.max(tex.frame.width, tex.frame.height));
      this.front.addChild(s);
      return s;
    });
  }

  /** Off (both layers hidden). */
  hide(): void {
    this.back.visible = false;
    this.front.visible = false;
  }

  /** Place both layers (body units: an offset from the feet, e.g. the old island after the jump) and face a side. */
  place(x: number, y: number, facing: number): void {
    this.back.position.set(x, y);
    this.front.position.set(x, y);
    this.back.scale.x = facing;
    this.front.scale.x = facing;
  }

  /** Show one moment of the effect (`now`, ms: the constellation's turn). */
  set(f: FxFrame, now = performance.now()): void {
    this.back.visible = true;
    this.front.visible = true;
    if (this.ring) {
      this.ring.alpha = f.ringA;
      this.ring.visible = f.ringA > 0.01;
      if (this.ring.visible) at(this.ring, f.ring);
    }
    const own = !!this.look?.sweep && f.sweep !== undefined;
    this.backSwirl.alpha = f.swirlA * SWIRL_A;
    this.frontSwirl.alpha = own ? (f.sweepA ?? 1) : f.swirlA * SWIRL_A;
    this.backSwirl.visible = this.backSwirl.alpha > 0.01;
    this.frontSwirl.visible = this.frontSwirl.alpha > 0.01;
    if (this.backSwirl.visible) at(this.backSwirl, f.swirl);
    if (this.frontSwirl.visible) at(this.frontSwirl, own ? f.sweep! : f.swirl);
    this.pieces.forEach((p, i) => {
      const [sx, sy] = PIECE_SPOTS[i]!;
      p.position.set(sx * f.spread, -30 + (sy + 30) * f.spread);
      p.alpha = f.piecesA;
      p.visible = f.piecesA > 0.01;
    });
    if (this.sky) {
      if (f.sky) this.sky.set({ ...f.sky, ring: f.ring / 2, ringA: f.ringA }, now);
      else this.sky.hide();
    }
  }
}

/** docs/SPEC-pacing-blend-figures.md §2: show a picture at timeline position `v` (0–4 spans all its frames, blended in between). */
function at(loop: FrameLoop, v: number): void {
  loop.blend((Math.max(0, Math.min(4, v)) * (loop.count - 1)) / 4);
}
