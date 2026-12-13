import { Container, RenderTexture, Sprite, type Renderer, type Texture } from 'pixi.js';
import { starRenderer } from './starFlow.js';

/** docs/SPEC-pacing-blend-figures.md §2: a weight this close to 0 or 1 shows the one frame (it moves a pixel by under half a level). */
const BLEND_EPS = 1 / 512;

/**
 * v2.23.4: one painted loop (assets/fireArt.ts, assets/arcaneArt.ts). The frames differ in size, so each carries its
 * own anchor (a bolt's head, the ground fire's base, an impact's centre) and the whole loop shares one scale:
 * switching frames never moves the picture's centre or changes its size. `len` world units stand for the loop's
 * reference width `ref` (texture px, its median frame width).
 *
 * docs/SPEC-pacing-blend-figures.md §2: `blend(pos)` also shows a moment between two frames (the teleport's pictures).
 * docs/SPEC-shop-fx-preview.md §1: `renderer` draws that moment (a render texture is only usable by the renderer that drew it): the
 * page's figures give theirs; by default the match's stage.
 */
export class FrameLoop extends Sprite {
  private shown = -1;
  /** blend(): the two frames drawn added into `mix` (made the first time a moment between two frames is shown). */
  private mix: { rt: RenderTexture; root: Container; a: Sprite; b: Sprite } | null = null;
  /** blend(): what `mix` holds (frame, weight of the next, the frames' source) — drawn again only when it changes. */
  private mixed = { i: -1, f: -1, src: null as unknown };

  constructor(
    private readonly frames: readonly Texture[],
    ref: number,
    len: number,
    private readonly renderer: Renderer | null = null,
  ) {
    super(frames[0]!);
    this.scale.set(len / ref);
    this.show(0);
  }

  get count(): number {
    return this.frames.length;
  }

  /** Show frame `i` (wraps). */
  show(i: number): void {
    const n = ((i % this.frames.length) + this.frames.length) % this.frames.length;
    if (n === this.shown) return;
    this.shown = n;
    const t = this.frames[n]!;
    this.texture = t;
    // cut() in assets/load.ts gives every frame its anchor.
    this.anchor.copyFrom(t.defaultAnchor ?? { x: 0.5, y: 0.5 });
  }

  /**
   * docs/SPEC-pacing-blend-figures.md §2: show the moment `pos` (a fractional frame position, clamped to 0 – count − 1): frame
   * floor(pos) and the next, weighted 1 − f and f (f its fraction), each placed by its own anchor as show() places it. The two are
   * drawn added (premultiplied, the weight on the alpha) into this loop's own render texture cleared to transparent, so the
   * picture is the per-pixel linear mix of the two (two see-through frames laid normally one over the other would be fainter or
   * denser than either). A whole position (or no renderer yet) is show() itself.
   */
  blend(pos: number): void {
    const last = this.frames.length - 1;
    const p = Math.max(0, Math.min(last, pos));
    let i = Math.floor(p);
    let f = p - i;
    if (f > 1 - BLEND_EPS) {
      i++;
      f = 0;
    }
    const stage = this.renderer ?? starRenderer();
    if (f < BLEND_EPS || i >= last || !stage) {
      this.show(Math.round(p));
      return;
    }
    const ta = this.frames[i]!;
    const tb = this.frames[i + 1]!;
    const m = (this.mix ??= this.makeMix());
    // The box holding both frames, in texture px with the anchor point at the origin.
    const aa = ta.defaultAnchor ?? { x: 0.5, y: 0.5 };
    const ab = tb.defaultAnchor ?? { x: 0.5, y: 0.5 };
    const left = Math.min(-aa.x * ta.frame.width, -ab.x * tb.frame.width);
    const top = Math.min(-aa.y * ta.frame.height, -ab.y * tb.frame.height);
    const w = Math.ceil(Math.max((1 - aa.x) * ta.frame.width, (1 - ab.x) * tb.frame.width) - left);
    const h = Math.ceil(Math.max((1 - aa.y) * ta.frame.height, (1 - ab.y) * tb.frame.height) - top);
    if (m.rt.width !== w || m.rt.height !== h) {
      m.rt.resize(w, h);
      this.mixed.i = -1;
    }
    // The frames' sheet arrives after the placeholder (assets/load.ts): draw again when it does.
    if (this.mixed.i !== i || this.mixed.f !== f || this.mixed.src !== ta.source) {
      this.mixed = { i, f, src: ta.source };
      m.a.texture = ta;
      m.b.texture = tb;
      m.a.position.set(-aa.x * ta.frame.width - left, -aa.y * ta.frame.height - top);
      m.b.position.set(-ab.x * tb.frame.width - left, -ab.y * tb.frame.height - top);
      m.a.alpha = 1 - f;
      m.b.alpha = f;
      m.rt.source.scaleMode = ta.source.scaleMode;
      stage.render({ container: m.root, target: m.rt, clear: true, clearColor: [0, 0, 0, 0] });
    }
    this.shown = -1;
    if (this.texture !== m.rt) this.texture = m.rt;
    this.anchor.set(-left / w, -top / h);
  }

  private makeMix() {
    const rt = RenderTexture.create({ width: 1, height: 1, resolution: 1, scaleMode: 'linear' });
    const a = new Sprite();
    const b = new Sprite();
    a.blendMode = 'add';
    b.blendMode = 'add';
    const root = new Container();
    root.addChild(a, b);
    return { rt, root, a, b };
  }

  override destroy(options?: Parameters<Sprite['destroy']>[0]): void {
    const m = this.mix;
    this.mix = null;
    // Destroying the loop never takes its render texture for a frame (a frame of the sheet is what show() left).
    if (m && this.texture === m.rt) this.texture = this.frames[0]!;
    super.destroy(options);
    if (m) {
      m.root.destroy({ children: true });
      m.rt.destroy(true);
    }
  }
}
