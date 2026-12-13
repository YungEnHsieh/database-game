import { Container, Sprite } from 'pixi.js';
import { art } from '../assets/load.js';
import { SkyFx } from './SkyFx.js';

/** The picture is drawn a little larger than the screen so it can drift without showing an edge. */
const OVERSCAN = 1.06;
/** Drift amplitude as a fraction of the drawn size (must stay below (OVERSCAN - 1) / 2). */
const DRIFT_X = 0.022;
const DRIFT_Y = 0.014;

/**
 * Screen-space background (a painted floating-islands sky instead of the tiled pixel sea).
 * One sprite, "cover"-fitted to the window and drifting very slowly so the scene is never static,
 * with drifting clouds on top of it (SkyFx).
 * The class keeps its old name and API (`init` / `resize` / `update`) so GameScene is untouched.
 */
export class Ocean extends Container {
  private sky!: Sprite;
  private readonly fx = new SkyFx();
  private w = 1;
  private h = 1;

  /** Build the layer (call once the art is loaded). */
  init(): void {
    this.sky = new Sprite(art().background);
    this.sky.anchor.set(0.5);
    this.addChild(this.sky, this.fx);
    this.fx.init();
  }

  /** Screen size. (`_n`, the old pixel-sea tile scale, is unused.) */
  resize(w: number, h: number, _n?: number): void {
    if (!this.sky) return;
    this.w = w;
    this.h = h;
    const tex = this.sky.texture;
    const k = Math.max(w / tex.width, h / tex.height) * OVERSCAN;
    this.sky.scale.set(k);
    this.sky.position.set(w / 2, h / 2);
    this.fx.resize(w, h);
  }

  update(t: number): void {
    if (!this.sky) return;
    const sec = t / 1000;
    const dw = this.sky.width;
    const dh = this.sky.height;
    this.sky.position.set(this.w / 2 + Math.sin(sec * 0.07) * dw * DRIFT_X, this.h / 2 + Math.sin(sec * 0.05 + 1.3) * dh * DRIFT_Y);
    this.fx.update(t);
  }
}
