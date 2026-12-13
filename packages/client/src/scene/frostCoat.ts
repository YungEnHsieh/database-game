import { Sprite } from 'pixi.js';
import { art } from '../assets/load.js';
import type { Frost_CoatLoop } from '../assets/frostCoatArt.js';
import type { RigPart } from './wizardRigData.js';
import type { WizardRig } from './wizardRig.js';

/**
 * v2.30.3 frost on a wizard's clothes for frost stacks (it replaces the gems over the head): one stack = light frost,
 * two = heavy frost; the third stack freezes the wizard and the ice block takes over (scene/PlayerView). Loose pieces
 * from the owner's sheet (sprites/frost_coat.webp) laid on the rig's parts (`WizardRig.overlay`), so each moves, turns
 * and bends away with its part, and sits at a share of the part's box — another hat, cape or robe keeps the frost on
 * it. Light and heavy are one set: heavy only adds pieces. The eyes and the face stay clear (nothing on the head;
 * the brim's frost is at its two ends).
 *
 * By time: a light piece forms in LIGHT_IN_MS, the heavy ones spread in over HEAVY_IN_MS one after another (from the
 * light ones outwards — they are added, the light ones stay); going away, light pieces fade over LIGHT_OUT_MS, heavy
 * ones over HEAVY_OUT_MS with the crystals drifting off their part a little (a soft crack, no burst). Into a freeze
 * everything fades fast (FREEZE_OUT_MS) so the frost and the ice block do not pile up.
 */
const LIGHT_IN_MS = 200;
const HEAVY_IN_MS = 380;
/** Heavy pieces start one after another over this much of HEAVY_IN_MS. */
const HEAVY_STAGGER = 0.45;
const LIGHT_OUT_MS = 250;
const HEAVY_OUT_MS = 400;
const FREEZE_OUT_MS = 150;
/** How far (part-box widths) a crystal drifts off as heavy frost goes away. */
const GEM_DRIFT = 0.12;

/**
 * Where each piece goes: its part, kind and piece number, its anchor at (u, v) of the part's box (0–1), its width as a
 * share of the box's width, its turn, mirroring, opacity, and the level (1 light, 2 heavy) it belongs to.
 */
interface Place {
  part: RigPart;
  kind: Frost_CoatLoop;
  i: number;
  u: number;
  v: number;
  w: number;
  rot?: number;
  flip?: boolean;
  a?: number;
  level: 1 | 2;
}
const PLACES: readonly Place[] = [
  // light: the brim's front end, the robe's hem, the cape's lower edge and a patch on it
  { part: 'hat', kind: 'cap', i: 0, u: 0.86, v: 0.5, w: 0.34, rot: 0.18, level: 1 },
  { part: 'robe', kind: 'cap', i: 1, u: 0.74, v: 0.76, w: 0.5, rot: -0.08, level: 1 },
  { part: 'cape', kind: 'patch', i: 1, u: 0.3, v: 0.6, w: 0.36, a: 0.85, level: 1 },
  { part: 'cape', kind: 'cap', i: 2, u: 0.22, v: 0.78, w: 0.36, rot: 0.2, level: 1 },
  // heavy: the brim's back end, rime on the crown, more on the cape and the hem, four crystals
  { part: 'hat', kind: 'cap', i: 3, u: 0.27, v: 0.86, w: 0.32, rot: -0.38, flip: true, level: 2 },
  { part: 'hat', kind: 'patch', i: 4, u: 0.58, v: 0.3, w: 0.36, rot: -0.15, a: 0.6, level: 2 },
  { part: 'hat', kind: 'patch', i: 0, u: 0.42, v: 0.44, w: 0.24, rot: 0.2, a: 0.55, level: 2 },
  { part: 'cape', kind: 'cap', i: 5, u: 0.45, v: 0.86, w: 0.34, rot: -0.1, level: 2 },
  { part: 'cape', kind: 'patch', i: 2, u: 0.7, v: 0.6, w: 0.32, a: 0.7, level: 2 },
  { part: 'robe', kind: 'cap', i: 4, u: 0.42, v: 0.8, w: 0.34, rot: 0.06, flip: true, level: 2 },
  { part: 'hat', kind: 'gem', i: 0, u: 0.93, v: 0.56, w: 0.09, rot: 0.3, level: 2 },
  { part: 'hat', kind: 'gem', i: 3, u: 0.17, v: 0.9, w: 0.07, rot: -0.4, level: 2 },
  { part: 'robe', kind: 'gem', i: 2, u: 0.6, v: 0.84, w: 0.14, rot: -0.2, level: 2 },
  { part: 'cape', kind: 'gem', i: 4, u: 0.18, v: 0.56, w: 0.11, rot: 0.5, level: 2 },
];

interface Piece {
  p: Place;
  s: Sprite;
  /** Its spot (figure px in the part's box), size, which way a crystal drifts off, and its delay in among the heavy ones. */
  x: number;
  y: number;
  k: number;
  dx: number;
  dy: number;
  delay: number;
  /** 0 = gone … 1 = fully formed; ms into its current change. */
  shown: number;
  on: boolean;
  t: number;
  from: number;
  /** It is going away because of a freeze (fast, no drift). */
  quick: boolean;
}

export class FrostCoat {
  private readonly pieces: Piece[] = [];
  private level = 0;

  constructor(rig: WizardRig) {
    const tex = art().frostCoat;
    const heavy = PLACES.filter((p) => p.level === 2).length;
    let h = 0;
    for (const p of PLACES) {
      const { layer, w, h: bh } = rig.overlay(p.part);
      const t = tex[p.kind][p.i]!;
      const s = new Sprite(t);
      s.anchor.copyFrom(t.defaultAnchor ?? { x: 0.5, y: 0.5 });
      s.visible = false;
      layer.addChild(s);
      const x = p.u * w;
      const y = p.v * bh;
      const d = Math.hypot(x - w / 2, y - bh / 2) || 1;
      this.pieces.push({
        p,
        s,
        x,
        y,
        k: (p.w * w) / t.width,
        dx: ((x - w / 2) / d) * GEM_DRIFT * w,
        dy: ((y - bh / 2) / d) * GEM_DRIFT * w,
        delay: p.level === 2 ? (h++ / Math.max(1, heavy - 1)) * HEAVY_STAGGER : 0,
        shown: 0,
        on: false,
        t: 0,
        from: 0,
        quick: false,
      });
    }
  }

  /**
   * How frosted the wizard looks now, 0–1: half from the light pieces, half from the heavy ones (so about 0.5 at one
   * stack and 1 at two, easing as they form and fade). PlayerView turns the wizard bluer and paler by it.
   */
  get amount(): number {
    const share = (level: number) => {
      let n = 0;
      let sum = 0;
      for (const q of this.pieces) {
        if (q.p.level !== level) continue;
        n++;
        sum += q.shown;
      }
      return n ? sum / n : 0;
    };
    return 0.5 * share(1) + 0.5 * share(2);
  }

  /** Gone at once (death, respawn). */
  clear(): void {
    this.level = 0;
    for (const q of this.pieces) {
      q.on = false;
      q.shown = 0;
      q.s.visible = false;
    }
  }

  /** One frame: `level` 0 (none), 1 (light), 2 (heavy); `freezing` makes everything leave fast. */
  update(dt: number, level: number, freezing: boolean): void {
    if (level !== this.level) {
      this.level = level;
      for (const q of this.pieces) {
        const on = q.p.level <= level;
        if (on === q.on) continue;
        q.on = on;
        q.t = 0;
        q.from = q.shown;
        q.quick = freezing;
      }
    }
    for (const q of this.pieces) {
      q.t += dt;
      const heavy = q.p.level === 2;
      if (q.on) {
        const dur = heavy ? HEAVY_IN_MS : LIGHT_IN_MS;
        const u = clamp01((q.t / dur - q.delay) / (1 - (heavy ? HEAVY_STAGGER : 0)));
        q.shown = q.from + (1 - q.from) * u;
      } else {
        const dur = q.quick ? FREEZE_OUT_MS : heavy ? HEAVY_OUT_MS : LIGHT_OUT_MS;
        q.shown = q.from * (1 - clamp01(q.t / dur));
      }
      const v = q.shown;
      q.s.visible = v > 0.001;
      if (!q.s.visible) continue;
      // Forming: it grows into place; going: it fades where it is (a crystal drifts off a little).
      const e = smooth(v);
      const grow = q.on ? 0.6 + 0.4 * e : 1;
      const off = !q.on && !q.quick && q.p.kind === 'gem' ? 1 - v : 0;
      q.s.position.set(q.x + q.dx * off, q.y + q.dy * off);
      q.s.rotation = q.p.rot ?? 0;
      q.s.scale.set(q.k * grow * (q.p.flip ? -1 : 1), q.k * grow);
      q.s.alpha = (q.p.a ?? 1) * e;
    }
  }
}

function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}
