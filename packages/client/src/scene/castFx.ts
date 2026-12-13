import { Container, Sprite } from 'pixi.js';
import type { WeaponId } from '@typewizard/shared';
import { art } from '../assets/load.js';
import { CAST_REF } from '../assets/castArt.js';
import { FrameLoop } from './frameLoop.js';
import { crescentTexture, starTexture, type SkinFxStyle } from './staffSkinFx.js';

/**
 * v2.28.3 spell-cast effect at the staff tip (sprites/cast.webp, the owner's purple sheet), drawn over the figure
 * (`front`). Since v2.30.3 the charge is scene/chargeFx.ts's, so this shows only the release: the ring breaking up,
 * the magic arc following the swing, the release star and a few shards scattering out.
 *
 * The motion is shared by every staff; only the pictures differ per staff (CAST_ART). v2.28.3 paints the wand's (the
 * purple sheet); the fire and frost staffs have none yet, so they cast with the motion alone (the muzzle flash).
 *
 * Sizes are body units. Every picture is placed on the tip (the caller passes it, in this layer's parent's units), so
 * the effect follows the staff through the raise and the swing, and turns with the wizard.
 */

/** Staffs with painted cast effects. */
const CAST_ART: Partial<Record<WeaponId, true>> = { wand: true };
export const hasCastArt = (w: WeaponId): boolean => CAST_ART[w] === true;

/** Widths (body units) of each loop's canvas at the tip. */
const RING_W = 22;
const ARC_W = 30;
const STAR_W = 20;
const SHARD_W = 22;
/**
 * docs/SPEC-starry-staff.md §4 the starry cast: a crescent moon (MOON_W body units) sweeps with the swing in place of the painted arc,
 * and SCATTER_N little stars (SCATTER_STAR) fly out to SCATTER_R in place of the shards; the painted ring and release star stay.
 */
const MOON_W = 30;
const MOON_SWEEP = 1.1;
const MOON_COLOR = 0xd9c4ff;
const SCATTER_N = 8;
const SCATTER_R = 26;
const SCATTER_STAR = 5;
const SCATTER_COLOR = 0xf2e8ff;

/** One moment of the effect: per picture a frame position (nearest frame shows) and an opacity. */
export interface CastFrame {
  ring: number;
  ringA: number;
  arc: number;
  arcA: number;
  star: number;
  starA: number;
  /** Scattering shards after the release. */
  scatter: number;
  scatterA: number;
}

export const CAST_OFF: CastFrame = { ring: 0, ringA: 0, arc: 0, arcA: 0, star: 0, starA: 0, scatter: 4, scatterA: 0 };

export class CastFx {
  readonly front = new Container();
  private readonly ring: FrameLoop;
  private readonly arc: FrameLoop;
  private readonly star: FrameLoop;
  private readonly scatter: FrameLoop;
  /** docs/SPEC-starry-staff.md: the skin's cast style (null: the staff's own pictures). */
  private style: SkinFxStyle | null = null;
  private readonly moon = new Sprite(crescentTexture());
  private readonly stars: Sprite[] = [];

  /** docs/SPEC-starry-staff.md: the staff skin's cast style. */
  setStyle(style: SkinFxStyle | null): void {
    this.style = style;
  }

  constructor() {
    const t = art().cast;
    this.ring = new FrameLoop(t.ring, CAST_REF.ring, RING_W);
    this.arc = new FrameLoop(t.arc, CAST_REF.arc, ARC_W);
    this.star = new FrameLoop(t.star, CAST_REF.star, STAR_W);
    this.scatter = new FrameLoop(t.shard, CAST_REF.shard, SHARD_W);
    this.front.addChild(this.ring, this.arc, this.star, this.scatter);
    this.moon.anchor.set(0.5);
    this.moon.blendMode = 'add';
    this.moon.tint = MOON_COLOR;
    this.front.addChild(this.moon);
    for (let i = 0; i < SCATTER_N; i++) {
      const st = new Sprite(starTexture());
      st.anchor.set(0.5);
      st.blendMode = 'add';
      st.tint = SCATTER_COLOR;
      this.front.addChild(st);
      this.stars.push(st);
    }
    this.hide();
  }

  hide(): void {
    this.front.visible = false;
  }

  /**
   * Show one moment at the tip (x, y), the wizard facing `facing` (±1); `turn` is the staff's lean from upright
   * (radians, in the wizard's own frame) — the arc follows it.
   */
  set(f: CastFrame, x: number, y: number, facing: number, turn: number): void {
    const any = f.ringA > 0.01 || f.arcA > 0.01 || f.starA > 0.01 || f.scatterA > 0.01;
    this.front.visible = any;
    if (!any) return;
    const show = (l: FrameLoop, i: number, a: number) => {
      l.visible = a > 0.01;
      if (!l.visible) return;
      l.show(Math.round(Math.max(0, Math.min(l.count - 1, i))));
      l.alpha = a;
    };
    show(this.ring, f.ring, f.ringA);
    show(this.arc, f.arc, f.arcA);
    show(this.star, f.star, f.starA);
    show(this.scatter, f.scatter, f.scatterA);
    for (const l of [this.ring, this.star, this.scatter]) {
      l.position.set(x, y);
      l.scale.x = Math.abs(l.scale.x) * facing;
    }
    // The arc sweeps round the tip, turned with the staff.
    this.arc.position.set(x, y);
    this.arc.scale.x = Math.abs(this.arc.scale.x) * facing;
    this.arc.rotation = facing * turn;
    // docs/SPEC-starry-staff.md: the starry cast — a crescent instead of the arc, little stars instead of the shards
    const starry = this.style === 'stars';
    this.moon.visible = starry && f.arcA > 0.01;
    for (const st of this.stars) st.visible = false;
    if (!starry) return;
    this.arc.visible = false;
    this.scatter.visible = false;
    // the arc's frames 3 → 5 are the swing: the crescent sweeps round the tip over them, growing a little
    const sw = Math.max(0, Math.min(1, (f.arc - 3) / 2));
    const ref = MOON_W / 128;
    if (this.moon.visible) {
      this.moon.position.set(x, y);
      this.moon.scale.set(ref * (0.85 + 0.3 * sw) * facing, ref * (0.85 + 0.3 * sw));
      this.moon.rotation = facing * (turn - 0.6 + MOON_SWEEP * sw);
      this.moon.alpha = f.arcA;
    }
    // the shards' frames 4 → 5.5: the stars fly out from the tip and fade
    const sc = Math.max(0, Math.min(1, (f.scatter - 4) / 1.5));
    if (f.scatterA > 0.01) {
      for (let i = 0; i < SCATTER_N; i++) {
        const st = this.stars[i]!;
        const a = (i / SCATTER_N) * Math.PI * 2 + 0.3;
        const r = SCATTER_R * (1 - (1 - sc) * (1 - sc)) * (0.7 + 0.3 * ((i * 7) % 3) / 2);
        st.visible = true;
        st.position.set(x + Math.cos(a) * r, y + Math.sin(a) * r);
        st.rotation = sc * 2 + i;
        st.scale.set((SCATTER_STAR * (1 - 0.5 * sc)) / 64);
        st.alpha = f.scatterA;
      }
    }
  }
}
