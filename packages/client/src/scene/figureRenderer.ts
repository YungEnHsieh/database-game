/**
 * docs/SPEC-pacing-blend-figures.md §3: the wizards on the page (lobby, /wizard, rooms, the match intro, the shop) are the match's
 * `WizardRig`, drawn by one WebGL renderer of their own with `multiView`: it draws on its own canvas and copies the result into each
 * figure's ordinary <canvas> (GlRenderTargetAdaptor.postrender). Not the match stage's renderer: multiView would add a full copy of
 * the stage to every frame, and in the lobby the stage is stopped. Made the first time a figure is drawn.
 */

import { Container, autoDetectRenderer, getCanvasTexture, hasCachedCanvasTexture, type Renderer, type TextureSource, type WebGLRenderer } from 'pixi.js';
import type { WeaponId } from '@typewizard/shared';
import { RIG_K, WizardRig, type RigInput } from './wizardRig.js';
import type { Outfit } from './outfits/index.js';

let made: Promise<Renderer> | null = null;

/** The figures' renderer: transparent, no MSAA (the parts' edges are their pictures' own alpha). */
export function figureRenderer(): Promise<Renderer> {
  return (made ??= autoDetectRenderer({ preference: 'webgl', multiView: true, backgroundAlpha: 0, antialias: false, width: 1, height: 1 }).then((r) => {
    // without WebGL Pixi falls back to its canvas renderer, which cannot draw meshes (the bent parts): no figures then
    if (!('gl' in r)) throw new Error('figures need WebGL');
    sampleSharp(r);
    return r;
  }));
}

/**
 * Small figures (rooms, the match intro, the shop) were softer than the old canvas pictures: the match samples its textures through
 * mip levels (trilinear), which blurs a wizard drawn at a fifth of its painted size. On this renderer only, textures are sampled
 * from their full-size picture (bilinear, as a 2D canvas draws), and the canvas is drawn at twice its device size
 * (figureResolution) so the browser's 2:1 downscale averages each 2×2 — sharp without the shimmer of plain bilinear. Each renderer
 * has its own WebGL context and texture objects, so the match's stage keeps its own sampling (its trilinear mip levels).
 * `updateStyle` is where Pixi sets a texture's filters (on upload and on a style change).
 */
function sampleSharp(r: Renderer): void {
  const gl = (r as WebGLRenderer).gl;
  const sys = (r as WebGLRenderer).texture as unknown as { updateStyle(source: TextureSource, firstCreation: boolean): void };
  const update = sys.updateStyle.bind(sys);
  sys.updateStyle = (source, firstCreation) => {
    update(source, firstCreation);
    // updateStyle leaves the source's texture bound
    if (source.mipLevelCount > 1 && source.viewDimension === '2d') gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  };
}

/**
 * Canvas px per art px for a figure `scale` css px per art px: the screen's (DPR up to 2), doubled while any of the wizard's pictures
 * would be drawn smaller than painted (see sampleSharp) — the staff is painted at 2 px per figure px (STAFF.res), so below 2 canvas
 * px per figure px. Only the lobby's figure on a DPR 2 screen is large enough to skip it.
 */
export function figureResolution(scale: number): number {
  const k = scale * Math.min(window.devicePixelRatio || 1, 2);
  return k * RIG_K < 2 ? 2 * k : k;
}

/** docs/SPEC-shop-fx-preview.md: an effect a page wizard plays (a shop item id; null: the default). */
export interface FxShow {
  kind: 'teleport' | 'shield';
  id: string | null;
}

/**
 * docs/SPEC-shop-fx-preview.md §1: an effect played round a figure (scene/fxPreview.ts FxPlayer, imported only when one is asked
 * for). `view` goes in the picture's root (figure px, the origin at the feet) scaled `figureScale`, `feetY` (its units) above the
 * feet; it holds the wizard while it plays (`hold` / `release`) and poses it each frame (`step`).
 */
export interface FigureFx {
  readonly show: FxShow;
  readonly view: Container;
  readonly figureScale: number;
  readonly feetY: number;
  hold(rig: WizardRig): void;
  release(): WizardRig | null;
  step(now: number, input: RigInput): void;
  busy(now: number): boolean;
  destroy(): void;
}

/** One wizard drawn into one DOM canvas (the caller sizes the canvas in device px before the first draw). */
export class FigurePicture {
  readonly rig: WizardRig;
  private readonly root = new Container();
  private fxNow: FigureFx | null = null;

  constructor(
    private readonly renderer: Renderer,
    private readonly canvas: HTMLCanvasElement,
    weapon: WeaponId,
    outfit: Outfit,
  ) {
    this.rig = new WizardRig(weapon, outfit, renderer);
    this.root.addChild(this.rig);
  }

  /** The effect played round the wizard (null: none). */
  get fx(): FigureFx | null {
    return this.fxNow;
  }

  /** docs/SPEC-shop-fx-preview.md: play `fx` round the wizard (null: stop); the one played before is destroyed. */
  setFx(fx: FigureFx | null): void {
    if (fx === this.fxNow) return;
    this.fxNow?.destroy();
    this.fxNow = fx;
    this.root.removeChildren();
    if (fx) {
      fx.view.scale.set(fx.figureScale);
      fx.view.position.set(0, -fx.feetY * fx.figureScale);
      fx.hold(this.rig);
      this.root.addChild(fx.view);
    } else this.root.addChild(this.rig);
  }

  /**
   * Pose the wizard for `input` and draw it: figure px × `k` device px, its feet (the rig's origin) at (x, y) device px. With an
   * effect, `now` (ms) is its clock.
   */
  draw(input: RigInput, k: number, x: number, y: number, now = performance.now()): void {
    this.root.scale.set(k);
    this.root.position.set(x, y);
    if (this.fxNow) this.fxNow.step(now, input);
    else this.rig.update(input);
    // the renderer lays its picture over what the canvas holds (drawImage), so the last frame is cleared first
    this.canvas.getContext('2d')!.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.renderer.render({ container: this.root, target: this.canvas, clear: true, clearColor: [0, 0, 0, 0] });
  }

  /** Drop the wizard (its skies' render textures) and the renderer's hold on the canvas; what was drawn stays on it. */
  destroy(): void {
    // the effect gives the wizard back first, so it goes with the root
    this.setFx(null);
    this.root.destroy({ children: true });
    if (hasCachedCanvasTexture(this.canvas)) getCanvasTexture(this.canvas).destroy(true);
  }
}
